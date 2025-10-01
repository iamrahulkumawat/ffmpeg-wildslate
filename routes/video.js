import express from 'express';
import { join } from 'path';
import { fileURLToPath } from 'url';
import { dirname } from 'path';
import fs from 'fs-extra';
import { supabaseClient } from '../config/supabase.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const router = express.Router();

// Helper function to get public URL from Supabase
function getSupabasePublicUrl(path) {
  const { data } = supabaseClient.storage
    .from('nbucket')
    .getPublicUrl(path);
  return data.publicUrl;
}

// Get video processing status
router.get('/status/:videoId', async (req, res) => {
  try {
    const { videoId } = req.params;
    
    // Check if video exists in Supabase storage instead of local directory
    const manifestPath = `processed-videos/${videoId}/master.m3u8`;
    
    // Try to get the manifest from Supabase
    const { data: manifestData, error: manifestError } = await supabaseClient.storage
      .from('nbucket')
      .download(manifestPath);

    if (!manifestError && manifestData) {
      // Get available qualities from manifest
      const manifest = await manifestData.text();
      const qualities = [];
      
      // Parse manifest to extract quality information
      const lines = manifest.split('\n');
      let currentQuality = null;
      
      for (const line of lines) {
        if (line.startsWith('#EXT-X-STREAM-INF:')) {
          const resolution = line.match(/RESOLUTION=(\d+x\d+)/);
          const bandwidth = line.match(/BANDWIDTH=(\d+)/);
          
          if (resolution && bandwidth) {
            currentQuality = {
              resolution: resolution[1],
              bandwidth: parseInt(bandwidth[1]),
              width: parseInt(resolution[1].split('x')[0]),
              height: parseInt(resolution[1].split('x')[1])
            };
          }
        } else if (line.endsWith('.m3u8') && currentQuality) {
          qualities.push({
            ...currentQuality,
            playlist: line
          });
          currentQuality = null;
        }
      }
      
      res.json({
        videoId,
        status: 'completed',
        processed: true,
        manifestUrl: getSupabasePublicUrl(manifestPath),
        qualities: qualities.sort((a, b) => b.height - a.height),
        duration: null,
        totalSize: null
      });
    } else {
      // Check processing status from Supabase storage
      const statusPath = `processed-videos/${videoId}/status.json`;
      const { data: statusData, error: statusError } = await supabaseClient.storage
        .from('nbucket')
        .download(statusPath);
      
      if (!statusError && statusData) {
        const status = JSON.parse(await statusData.text());
        res.json(status);
      } else {
        res.json({
          videoId,
          status: 'not_found',
          processed: false
        });
      }
    }
  } catch (error) {
    console.error('Video status error:', error);
    res.status(500).json({ error: 'Failed to get video status' });
  }
});

// Modify the manifest endpoint
router.get('/manifest/:videoId', async (req, res) => {
  try {
    const { videoId } = req.params;
    const manifestPath = `processed-videos/${videoId}/master.m3u8`;
    
    const { data: manifestData, error } = await supabaseClient.storage
      .from('nbucket')
      .download(manifestPath);
    
    if (!error && manifestData) {
      const manifest = await manifestData.text();
      res.setHeader('Content-Type', 'application/x-mpegURL');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.send(manifest);
    } else {
      res.status(404).json({ error: 'Video manifest not found' });
    }
  } catch (error) {
    console.error('Manifest error:', error);
    res.status(500).json({ error: 'Failed to get video manifest' });
  }
});

// Modify the playlist endpoint
router.get('/playlist/:videoId/:quality', async (req, res) => {
  try {
    const { videoId, quality } = req.params;
    const playlistPath = `processed-videos/${videoId}/${quality}/${quality}.m3u8`;
    
    const { data: playlistData, error } = await supabaseClient.storage
      .from('nbucket')
      .download(playlistPath);
    
    if (!error && playlistData) {
      let playlist = await playlistData.text();
      
      // Replace segment URLs with Supabase public URLs
      playlist = playlist.replace(
        /^([^#\n][^\n]*\.ts)$/gm, 
        (match, segmentName) => getSupabasePublicUrl(`processed-videos/${videoId}/${quality}/${segmentName}`)
      );
      
      res.setHeader('Content-Type', 'application/x-mpegURL');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.send(playlist);
    } else {
      res.status(404).json({ error: 'Video playlist not found' });
    }
  } catch (error) {
    console.error('Playlist error:', error);
    res.status(500).json({ error: 'Failed to get video playlist' });
  }
});

// Modify the segment endpoint
router.get('/segment/:videoId/:quality/:segment', async (req, res) => {
  try {
    const { videoId, quality, segment } = req.params;
    const segmentPath = `processed-videos/${videoId}/${quality}/${segment}`;
    
    const { data: segmentData, error } = await supabaseClient.storage
      .from('nbucket')
      .download(segmentPath);
    
    if (!error && segmentData) {
      res.setHeader('Content-Type', 'video/mp2t');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'public, max-age=31536000'); // Cache for 1 year
      
      // Convert blob to buffer and send
      const buffer = await segmentData.arrayBuffer();
      res.send(Buffer.from(buffer));
    } else {
      res.status(404).json({ error: 'Video segment not found' });
    }
  } catch (error) {
    console.error('Segment error:', error);
    res.status(500).json({ error: 'Failed to get video segment' });
  }
});

// Modify the delete endpoint
router.delete('/:videoId', async (req, res) => {
  try {
    const { videoId } = req.params;
    const { userId } = req.body;
    
    if (!userId) {
      return res.status(400).json({ error: 'User ID is required' });
    }

    // List all files in the video directory in Supabase
    const { data: files, error: listError } = await supabaseClient.storage
      .from('nbucket')
      .list(`processed-videos/${videoId}`, {
        limit: 1000,
        sortBy: { column: 'name', order: 'asc' }
      });

    if (listError) {
      console.error('Error listing video files:', listError);
      return res.status(500).json({ error: 'Failed to list video files' });
    }

    if (files && files.length > 0) {
      // Delete all files in the video directory
      const filesToDelete = files.map(file => `processed-videos/${videoId}/${file.name}`);
      
      // Also check for quality subdirectories
      for (const file of files) {
        if (file.name.includes('/')) {
          const { data: subFiles, error: subListError } = await supabaseClient.storage
            .from('nbucket')
            .list(`processed-videos/${videoId}/${file.name}`, {
              limit: 1000
            });
          
          if (!subListError && subFiles) {
            subFiles.forEach(subFile => {
              filesToDelete.push(`processed-videos/${videoId}/${file.name}/${subFile.name}`);
            });
          }
        }
      }

      const { error: deleteError } = await supabaseClient.storage
        .from('nbucket')
        .remove(filesToDelete);

      if (deleteError) {
        console.error('Error deleting video files:', deleteError);
        return res.status(500).json({ error: 'Failed to delete video files' });
      }
      
      res.json({ success: true, message: 'Video deleted successfully' });
    } else {
      res.status(404).json({ error: 'Video not found' });
    }
  } catch (error) {
    console.error('Delete video error:', error);
    res.status(500).json({ error: 'Failed to delete video' });
  }
});

export default router;