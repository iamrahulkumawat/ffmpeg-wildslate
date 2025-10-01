import express from "express"
import multer from "multer"
import path from "path"
import fs from "fs-extra"
import { fileURLToPath } from "url"
import { supabaseClient } from "../config/supabase.js"
import { processVideo } from "../services/videoProcessor.js"
import { generateUniqueFilename, isValidVideoFile } from "../utils/helpers.js"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const router = express.Router()

// Configure multer for React Native compatibility
const storage = multer.diskStorage({
  destination: async (req, file, cb) => {
    const uploadDir = path.join(__dirname, "../uploads", Date.now().toString())
    await fs.ensureDir(uploadDir)
    cb(null, uploadDir)
  },
  filename: (req, file, cb) => {
    // Handle React Native file names
    const originalName = file.originalname || `file_${Date.now()}`
    const uniqueName = generateUniqueFilename(originalName)
    cb(null, uniqueName)
  },
})

const upload = multer({
  storage,
  limits: {
    fileSize: 50 * 1024 * 1024 * 1024, // 50GB
    fieldSize: 50 * 1024 * 1024, // 50MB for field data
  },
  fileFilter: (req, file, cb) => {
    console.log("File filter - file:", {
      fieldname: file.fieldname,
      originalname: file.originalname,
      mimetype: file.mimetype,
      size: file.size,
    })
    // Accept all file types, validate later
    cb(null, true)
  },
})

// Enhanced file upload endpoint for React Native
router.post("/files", (req, res) => {
  console.log("Upload endpoint hit")
  console.log("Request headers:", req.headers)
  console.log("Request body keys:", Object.keys(req.body))

  // Use multer middleware
  upload.array("files", 10)(req, res, async (err) => {
    if (err) {
      console.error("Multer error:", err)
      return res.status(400).json({
        success: false,
        error: "File upload error",
        message: err.message,
        code: err.code,
      })
    }

    try {
      console.log("After multer - req.body:", req.body)
      console.log("After multer - req.files:", req.files)

      const { userId } = req.body

      if (!userId) {
        return res.status(400).json({
          success: false,
          error: "User ID is required",
        })
      }

      if (!req.files || req.files.length === 0) {
        return res.status(400).json({
          success: false,
          error: "No files uploaded",
          debug: {
            files: req.files,
            body: req.body,
            headers: req.headers,
          },
        })
      }

      const uploadedFiles = []
      const errors = []

      for (const file of req.files) {
        try {
          console.log("Processing file:", {
            originalname: file.originalname,
            filename: file.filename,
            mimetype: file.mimetype,
            size: file.size,
            path: file.path,
          })

          // Generate unique file path for Supabase
          const fileExtension = path.extname(file.originalname || file.filename)
          const fileName = `${userId}/${Date.now()}_${Math.random().toString(36).substring(2)}${fileExtension}`

          // Read file buffer
          const fileBuffer = await fs.readFile(file.path)

          // Determine content type
          let contentType = file.mimetype
          if (!contentType) {
            // Fallback content type detection for React Native
            if (fileExtension.match(/\.(jpg|jpeg|png|gif|webp)$/i)) {
              contentType = `image/${fileExtension.substring(1).toLowerCase()}`
            } else if (fileExtension.match(/\.(mp4|mov|avi|mkv|webm)$/i)) {
              contentType = `video/${fileExtension.substring(1).toLowerCase()}`
            } else {
              contentType = "application/octet-stream"
            }
          }

          console.log("Uploading to Supabase:", {
            fileName,
            contentType,
            size: fileBuffer.length,
          })

          // Upload to Supabase
          const { data: uploadData, error: uploadError } = await supabaseClient.storage
            .from("nbucket")
            .upload(fileName, fileBuffer, {
              contentType,
              cacheControl: "3600",
              upsert: false,
            })

          if (uploadError) {
            throw new Error(`Supabase upload failed: ${uploadError.message}`)
          }

          // Get public URL
          const { data: urlData } = supabaseClient.storage.from("nbucket").getPublicUrl(fileName)

          const fileRecord = {
            id: `file_${Date.now()}_${Math.random().toString(36).substring(2)}`,
            originalName: file.originalname || file.filename,
            fileName: fileName,
            size: file.size,
            mimeType: contentType,
            storagePath: fileName,
            publicUrl: urlData.publicUrl,
            localPath: file.path,
            uploadedAt: new Date().toISOString(),
            userId: userId,
          }

          uploadedFiles.push(fileRecord)

          // If it's a video file, start processing
          if (isValidVideoFile(file.originalname || file.filename)) {
            // Start video processing in background
            processVideo(fileRecord, userId).catch((error) => {
              console.error(`Video processing failed for ${fileRecord.id}:`, error)
            })
          }

          console.log(`✅ File uploaded successfully: ${fileName}`)
        } catch (fileError) {
          console.error(`Error processing file ${file.originalname}:`, fileError)
          errors.push({
            fileName: file.originalname || file.filename,
            error: fileError.message,
          })
        }
      }

      // Clean up temporary files
      for (const file of req.files) {
        try {
          await fs.remove(file.path)
        } catch (cleanupError) {
          console.error("Cleanup error:", cleanupError)
        }
      }

      if (uploadedFiles.length === 0) {
        return res.status(400).json({
          success: false,
          error: "No files were successfully uploaded",
          errors,
        })
      }

      res.json({
        success: true,
        files: uploadedFiles,
        errors: errors.length > 0 ? errors : undefined,
        message: `Successfully uploaded ${uploadedFiles.length} file(s)`,
      })
    } catch (error) {
      console.error("Upload error:", error)

      // Clean up any temporary files on error
      if (req.files) {
        for (const file of req.files) {
          try {
            await fs.remove(file.path)
          } catch (cleanupError) {
            console.error("Cleanup error:", cleanupError)
          }
        }
      }

      res.status(500).json({
        success: false,
        error: "Upload failed",
        message: error.message,
      })
    }
  })
})

// Test endpoint to verify the route is working
router.get("/test", (req, res) => {
  res.json({
    success: true,
    message: "Upload route is working",
    timestamp: new Date().toISOString(),
  })
})

// Large file upload endpoint for React Native (chunked upload)
router.post("/large-file", upload.single("file"), async (req, res) => {
  try {
    const { userId, chunkIndex, totalChunks, fileName, fileSize } = req.body

    if (!userId || !req.file) {
      return res.status(400).json({
        success: false,
        error: "Missing required fields",
      })
    }

    const chunkDir = path.join(__dirname, "../uploads/chunks", userId, fileName)
    await fs.ensureDir(chunkDir)

    const chunkPath = path.join(chunkDir, `chunk_${chunkIndex}`)
    await fs.move(req.file.path, chunkPath)

    // Check if all chunks are uploaded
    const uploadedChunks = await fs.readdir(chunkDir)

    if (uploadedChunks.length === Number.parseInt(totalChunks)) {
      // Combine chunks
      const finalFilePath = path.join(__dirname, "../uploads", `${userId}_${fileName}`)
      const writeStream = fs.createWriteStream(finalFilePath)

      for (let i = 0; i < Number.parseInt(totalChunks); i++) {
        const chunkPath = path.join(chunkDir, `chunk_${i}`)
        const chunkBuffer = await fs.readFile(chunkPath)
        writeStream.write(chunkBuffer)
      }

      writeStream.end()

      // Clean up chunks
      await fs.remove(chunkDir)

      // Upload combined file to Supabase
      const fileBuffer = await fs.readFile(finalFilePath)
      const supabaseFileName = `${userId}/${Date.now()}_${fileName}`

      const { data: uploadData, error: uploadError } = await supabaseClient.storage
        .from("nbucket")
        .upload(supabaseFileName, fileBuffer, {
          contentType: req.file.mimetype || "application/octet-stream",
          cacheControl: "3600",
          upsert: false,
        })

      if (uploadError) {
        throw new Error(`Supabase upload failed: ${uploadError.message}`)
      }

      // Get public URL
      const { data: urlData } = supabaseClient.storage.from("nbucket").getPublicUrl(supabaseFileName)

      const fileRecord = {
        id: `file_${Date.now()}_${Math.random().toString(36).substring(2)}`,
        originalName: fileName,
        fileName: supabaseFileName,
        size: Number.parseInt(fileSize),
        mimeType: req.file.mimetype || "application/octet-stream",
        storagePath: supabaseFileName,
        publicUrl: urlData.publicUrl,
        localPath: finalFilePath,
        uploadedAt: new Date().toISOString(),
        userId: userId,
      }

      // Start video processing if it's a video
      if (isValidVideoFile(fileName)) {
        processVideo(fileRecord, userId).catch((error) => {
          console.error(`Video processing failed for ${fileRecord.id}:`, error)
        })
      }

      // Clean up local file
      await fs.remove(finalFilePath)

      res.json({
        success: true,
        file: fileRecord,
        message: "Large file uploaded successfully",
      })
    } else {
      res.json({
        success: true,
        message: `Chunk ${Number.parseInt(chunkIndex) + 1}/${totalChunks} uploaded`,
        chunksReceived: uploadedChunks.length,
        totalChunks: Number.parseInt(totalChunks),
      })
    }
  } catch (error) {
    console.error("Large file upload error:", error)
    res.status(500).json({
      success: false,
      error: "Large file upload failed",
      message: error.message,
    })
  }
})

// Get upload progress endpoint
router.get("/progress/:fileId", async (req, res) => {
  try {
    const { fileId } = req.params

    // This would typically check a database or cache for progress
    // For now, return a basic response
    res.json({
      success: true,
      fileId,
      progress: 100,
      status: "completed",
    })
  } catch (error) {
    console.error("Progress check error:", error)
    res.status(500).json({
      success: false,
      error: "Failed to check progress",
    })
  }
})

export default router
