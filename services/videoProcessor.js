import ffmpeg from 'fluent-ffmpeg';
import { join } from 'path';
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs-extra';
import { broadcastProgress } from './websocket.js';
import { supabaseClient } from '../config/supabase.js';

const __filename = fileURLToPath(import.meta.url);
const dirname = path.dirname;
const __dirname = dirname(__filename);

// Helper function to get public URL from Supabase
function getSupabasePublicUrl(path) {
  const { data } = supabaseClient.storage
    .from('nbucket')
    .getPublicUrl(path);
  return data.publicUrl;
}

// Fixed upload function with proper content types and headers
async function uploadToSupabase(localFilePath, supabasePath, contentType = 'application/octet-stream') {
  try {
    const fileBuffer = await fs.readFile(localFilePath);
    
    const { data, error } = await supabaseClient.storage
      .from('nbucket')
      .upload(supabasePath, fileBuffer, {
        contentType,
        cacheControl: '3600',
        upsert: true
      });

    if (error) {
      throw new Error(`Supabase upload failed: ${error.message}`);
    }

    return data;
  } catch (error) {
    console.error('Error uploading to Supabase:', error);
    throw error;
  }
}

// Function to upload directory recursively to Supabase with proper content types
async function uploadDirectoryToSupabase(localDir, supabasePrefix, videoId) {
  try {
    const files = await fs.readdir(localDir, { withFileTypes: true });
    
    for (const file of files) {
      const localPath = join(localDir, file.name);
      
      if (file.isDirectory()) {
        // Handle quality subdirectories (like "1080p", "720p")
        const subFiles = await fs.readdir(localPath, { withFileTypes: true });
        
        for (const subFile of subFiles) {
          if (subFile.isFile()) {
            const subLocalPath = join(localPath, subFile.name);
            const supabasePath = `${supabasePrefix}/${videoId}/${file.name}/${subFile.name}`;
            
            let contentType = 'application/octet-stream';
            if (subFile.name.endsWith('.ts')) {
              contentType = 'video/mp2t';
            } else if (subFile.name.endsWith('.m3u8')) {
              contentType = 'application/vnd.apple.mpegurl'; // Proper HLS content type
            }
            
            await uploadToSupabase(subLocalPath, supabasePath, contentType);
            console.log(`✅ Uploaded segment: ${supabasePath}`);
          }
        }
      } else {
        // Handle root level files (manifest, status, etc.)
        const supabasePath = `${supabasePrefix}/${videoId}/${file.name}`;
        
        // Determine content type based on file extension
        let contentType = 'application/octet-stream';
        if (file.name.endsWith('.m3u8')) {
          contentType = 'application/vnd.apple.mpegurl'; // Proper HLS content type
        } else if (file.name.endsWith('.ts')) {
          contentType = 'video/mp2t';
        } else if (file.name.endsWith('.json')) {
          contentType = 'application/json';
        }
        
        await uploadToSupabase(localPath, supabasePath, contentType);
        console.log(`✅ Uploaded: ${supabasePath}`);
      }
    }
  } catch (error) {
    console.error('Error uploading directory to Supabase:', error);
    throw error;
  }
}

async function validateInputFile(filePath) {
  try {
    const exists = await fs.pathExists(filePath);
    if (!exists) {
      throw new Error(`Input file does not exist: ${filePath}`);
    }
    
    const stats = await fs.stat(filePath);
    if (!stats.isFile()) {
      throw new Error(`Input path is not a file: ${filePath}`);
    }
    
    return true;
  } catch (error) {
    throw new Error(`File validation failed: ${error.message}`);
  }
}

// Define quality presets
const QUALITY_PRESETS = {
  '1080p': {
    name: '1080p',
    width: 1920,
    height: 1080,
    bitrate: '5000k',
    audioBitrate: '192k'
  },
  '720p': {
    name: '720p',
    width: 1280,
    height: 720,
    bitrate: '3000k',
    audioBitrate: '128k'
  },
  '480p': {
    name: '480p',
    width: 854,
    height: 480,
    bitrate: '1500k',
    audioBitrate: '128k'
  },
  '360p': {
    name: '360p',
    width: 640,
    height: 360,
    bitrate: '800k',
    audioBitrate: '96k'
  }
};

// Get video metadata
async function getVideoMetadata(inputPath) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(inputPath)) {
      reject(new Error(`File not found: ${inputPath}`));
      return;
    }

    ffmpeg.ffprobe(inputPath, (err, metadata) => {
      if (err) {
        console.error(`ffprobe error for ${inputPath}:`, err);
        reject(new Error(`Failed to probe video file: ${err.message}`));
      } else {
        resolve(metadata);
      }
    });
  });
}

// Determine appropriate quality levels based on input video
function getQualityLevels(inputWidth, inputHeight) {
  const levels = [];
  
  Object.values(QUALITY_PRESETS).forEach(preset => {
    if (preset.height <= inputHeight && preset.width <= inputWidth) {
      levels.push(preset);
    }
  });
  
  // Always include at least 360p
  if (levels.length === 0) {
    levels.push(QUALITY_PRESETS['360p']);
  }
  
  return levels.sort((a, b) => b.height - a.height);
}

// Process single quality variant with improved settings
async function processQualityVariant(inputPath, outputDir, quality, videoId) {
  return new Promise((resolve, reject) => {
    const qualityDir = join(outputDir, quality.name);
    fs.ensureDirSync(qualityDir);
    
    const outputPath = join(qualityDir, `${quality.name}.m3u8`);
    
    const command = ffmpeg(inputPath)
      .videoCodec('libx264')
      .audioCodec('aac')
      .size(`${quality.width}x${quality.height}`)
      .videoBitrate(quality.bitrate)
      .audioBitrate(quality.audioBitrate)
      .format('hls')
      .outputOptions([
        '-hls_time', '10',
        '-hls_list_size', '0',
        '-hls_segment_filename', join(qualityDir, `${quality.name}_%03d.ts`),
        '-hls_flags', 'independent_segments',
        '-f', 'hls'
      ])
      .output(outputPath);
    
    command.on('start', (commandLine) => {
      console.log(`Started processing ${quality.name} for video ${videoId}`);
      console.log(`Command: ${commandLine}`);
    });
    
    command.on('progress', (progress) => {
      broadcastProgress(videoId, {
        type: 'processing',
        quality: quality.name,
        progress: Math.round(progress.percent || 0),
        message: `Processing ${quality.name}: ${Math.round(progress.percent || 0)}%`
      });
    });
    
    command.on('end', () => {
      console.log(`Finished processing ${quality.name} for video ${videoId}`);
      resolve(outputPath);
    });
    
    command.on('error', (err) => {
      console.error(`Error processing ${quality.name} for video ${videoId}:`, err);
      reject(err);
    });
    
    command.run();
  });
}

// Create master playlist with proper formatting
async function createMasterPlaylist(outputDir, qualityLevels) {
  const masterPlaylistPath = join(outputDir, 'master.m3u8');
  
  let masterContent = '#EXTM3U\n';
  masterContent += '#EXT-X-VERSION:3\n\n';
  
  for (const quality of qualityLevels) {
    const bandwidth = parseInt(quality.bitrate.replace('k', '')) * 1000;
    masterContent += `#EXT-X-STREAM-INF:BANDWIDTH=${bandwidth},RESOLUTION=${quality.width}x${quality.height}\n`;
    masterContent += `${quality.name}/${quality.name}.m3u8\n`;
  }
  
  await fs.writeFile(masterPlaylistPath, masterContent, 'utf8');
  console.log('Master playlist created:', masterContent);
  return masterPlaylistPath;
}

// Update processing status
async function updateProcessingStatus(videoId, status) {
  const statusData = JSON.stringify({
    videoId,
    ...status,
    updatedAt: new Date().toISOString()
  }, null, 2);
  
  // Upload status to Supabase
  const statusPath = `processed-videos/${videoId}/status.json`;
  const { error } = await supabaseClient.storage
    .from('nbucket')
    .upload(statusPath, statusData, {
      contentType: 'application/json',
      cacheControl: '3600',
      upsert: true
    });
    
  if (error) {
    console.error('Failed to upload status to Supabase:', error);
  }
}

// Main video processing function
export async function processVideo(fileRecord, userId) {
  const videoId = fileRecord.id;
  const outputDir = join(__dirname, '../videos', videoId);
  
  try {
    console.log(`Starting video processing for ${videoId}`);
    
    // Ensure output directory exists
    await fs.ensureDir(outputDir);
    
    // Update status
    await updateProcessingStatus(videoId, {
      status: 'processing',
      progress: 0,
      message: 'Analyzing video...'
    });
    
    // Get video metadata
    const metadata = await getVideoMetadata(fileRecord.localPath);
    const videoStream = metadata.streams.find(s => s.codec_type === 'video');
    
    if (!videoStream) {
      throw new Error('No video stream found');
    }
    
    const inputWidth = videoStream.width;
    const inputHeight = videoStream.height;
    const duration = parseFloat(metadata.format.duration);
    
    console.log(`Video metadata: ${inputWidth}x${inputHeight}, duration: ${duration}s`);
    
    // Determine quality levels
    const qualityLevels = getQualityLevels(inputWidth, inputHeight);
    console.log(`Will process ${qualityLevels.length} quality levels:`, qualityLevels.map(q => q.name));
    
    // Update status
    await updateProcessingStatus(videoId, {
      status: 'processing',
      progress: 10,
      message: `Processing ${qualityLevels.length} quality variants...`,
      qualities: qualityLevels.map(q => q.name),
      duration,
      originalResolution: `${inputWidth}x${inputHeight}`
    });
    
    // Process each quality variant
    const processedQualities = [];
    for (let i = 0; i < qualityLevels.length; i++) {
      const quality = qualityLevels[i];
      const baseProgress = 10 + (i * 70 / qualityLevels.length);
      
      broadcastProgress(videoId, {
        type: 'processing',
        progress: Math.round(baseProgress),
        message: `Processing ${quality.name}...`,
        currentQuality: quality.name,
        totalQualities: qualityLevels.length,
        completedQualities: i
      });
      
      try {
        const playlistPath = await processQualityVariant(
          fileRecord.localPath,
          outputDir,
          quality,
          videoId
        );
        
        processedQualities.push({
          ...quality,
          playlistPath,
          processed: true
        });
        
        console.log(`Successfully processed ${quality.name} for video ${videoId}`);
      } catch (error) {
        console.error(`Failed to process ${quality.name} for video ${videoId}:`, error);
        processedQualities.push({
          ...quality,
          processed: false,
          error: error.message
        });
      }
    }
    
    // Create master playlist
    const successfulQualities = processedQualities.filter(q => q.processed);
    if (successfulQualities.length === 0) {
      throw new Error('No quality variants were successfully processed');
    }
    
    broadcastProgress(videoId, {
      type: 'processing',
      progress: 90,
      message: 'Creating master playlist...'
    });
    
    const masterPlaylistPath = await createMasterPlaylist(outputDir, successfulQualities);
    
    // Upload to Supabase before calculating final status
    broadcastProgress(videoId, {
      type: 'processing',
      progress: 95,
      message: 'Uploading processed files to cloud storage...'
    });

    await uploadDirectoryToSupabase(outputDir, 'processed-videos', videoId);
    console.log(`✅ Successfully uploaded all processed files for video ${videoId} to Supabase`);
    
    // Calculate total size
    const calculateDirSize = async (dir) => {
      const files = await fs.readdir(dir, { withFileTypes: true });
      let totalSize = 0;
      
      for (const file of files) {
        const filePath = join(dir, file.name);
        if (file.isDirectory()) {
          totalSize += await calculateDirSize(filePath);
        } else {
          const stats = await fs.stat(filePath);
          totalSize += stats.size;
        }
      }
      
      return totalSize;
    };
    
    const totalSize = await calculateDirSize(outputDir);
    
    // Final status update - Use the helper function to get proper URLs
    const manifestPath = `processed-videos/${videoId}/master.m3u8`;
    const finalStatus = {
      status: 'completed',
      progress: 100,
      message: 'Video processing completed successfully',
      processed: true,
      manifestUrl: getSupabasePublicUrl(manifestPath),
      qualities: successfulQualities.map(q => ({
        name: q.name,
        width: q.width,
        height: q.height,
        bitrate: q.bitrate,
        playlistUrl: getSupabasePublicUrl(`processed-videos/${videoId}/${q.name}/${q.name}.m3u8`)
      })),
      duration,
      originalResolution: `${inputWidth}x${inputHeight}`,
      totalSize,
      processedAt: new Date().toISOString()
    };
    
    await updateProcessingStatus(videoId, finalStatus);
    
    broadcastProgress(videoId, {
      type: 'completed',
      progress: 100,
      message: 'Video processing completed successfully',
      ...finalStatus
    });
    
    console.log(`Video processing completed for ${videoId}`);
    
    // Clean up local files after successful upload
    await fs.remove(outputDir);
    console.log(`🧹 Cleaned up local processed files for video ${videoId}`);
    
    // Clean up original file AND any upload directories
    if (fileRecord.localPath && await fs.pathExists(fileRecord.localPath)) {
      await fs.remove(fileRecord.localPath);
      console.log(`Cleaned up original file: ${fileRecord.localPath}`);
      
      // Also clean up the entire upload directory if it exists
      const uploadDir = path.dirname(fileRecord.localPath);
      if (uploadDir.includes('/uploads/') && await fs.pathExists(uploadDir)) {
        await fs.remove(uploadDir);
        console.log(`Cleaned up upload directory: ${uploadDir}`);
      }
    }
    
    return finalStatus;
    
  } catch (error) {
    console.error(`Video processing failed for ${videoId}:`, error);
    
    // Clean up local file on error
    if (fileRecord.localPath && await fs.pathExists(fileRecord.localPath)) {
      try {
        await fs.remove(fileRecord.localPath);
        console.log(`Cleaned up local file after error: ${fileRecord.localPath}`);
      } catch (cleanupError) {
        console.error('Failed to cleanup local file:', cleanupError);
      }
    }
    
    const errorStatus = {
      status: 'failed',
      progress: 0,
      message: `Processing failed: ${error.message}`,
      processed: false,
      error: error.message,
      failedAt: new Date().toISOString()
    };

    await updateProcessingStatus(videoId, errorStatus);
    
    broadcastProgress(videoId, {
      type: 'error',
      progress: 0,
      message: `Processing failed: ${error.message}`,
      error: error.message
    });
    
    throw error;
  }
}

export async function cleanupOldVideos(daysOld = 30) {
  const cutoffDate = new Date(Date.now() - (daysOld * 24 * 60 * 60 * 1000));
  
  try {
    // List all processed videos in Supabase
    const { data: videoFolders, error } = await supabaseClient.storage
      .from('nbucket')
      .list('processed-videos', {
        limit: 1000,
        sortBy: { column: 'created_at', order: 'asc' }
      });
      
    if (error) {
      console.error('Error listing videos for cleanup:', error);
      return;
    }
    
    for (const folder of videoFolders) {
      if (new Date(folder.created_at) < cutoffDate) {
        console.log(`Cleaning up old video: ${folder.name}`);
        
        // List all files in the video folder
        const { data: files, error: listError } = await supabaseClient.storage
          .from('nbucket')
          .list(`processed-videos/${folder.name}`, {
            limit: 1000
          });
          
        if (!listError && files) {
          // Get all files including subdirectories
          const filesToDelete = [];
          
          for (const file of files) {
            if (file.name.includes('/') || file.metadata?.size) {
              // It's a file or subfolder
              filesToDelete.push(`processed-videos/${folder.name}/${file.name}`);
              
              // If it's a directory, list its contents too
              if (!file.name.includes('.')) {
                const { data: subFiles } = await supabaseClient.storage
                  .from('nbucket')
                  .list(`processed-videos/${folder.name}/${file.name}`);
                  
                if (subFiles) {
                  subFiles.forEach(subFile => {
                    filesToDelete.push(`processed-videos/${folder.name}/${file.name}/${subFile.name}`);
                  });
                }
              }
            } else {
              filesToDelete.push(`processed-videos/${folder.name}/${file.name}`);
            }
          }
          
          if (filesToDelete.length > 0) {
            const { error: deleteError } = await supabaseClient.storage
              .from('nbucket')
              .remove(filesToDelete);
              
            if (deleteError) {
              console.error(`Error deleting video ${folder.name}:`, deleteError);
            } else {
              console.log(`Successfully cleaned up video: ${folder.name}`);
            }
          }
        }
      }
    }
  } catch (error) {
    console.error('Cleanup error:', error);
  }
}