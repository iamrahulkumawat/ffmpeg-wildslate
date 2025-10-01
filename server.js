import express from "express"
import cors from "cors"
import helmet from "helmet"
import path from "path"
import compression from "compression"
import rateLimit from "express-rate-limit"
import dotenv from "dotenv"
import { fileURLToPath } from "url"
import { WebSocketServer } from "ws"
import { createServer } from "http"
import fs from "fs-extra"
import multer from "multer"
import { supabaseClient } from "./config/supabase.js"
import { processVideo } from "./services/videoProcessor.js"
import { generateUniqueFilename, isValidVideoFile } from "./utils/helpers.js"

// Load environment variables
dotenv.config()

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const app = express()
const PORT = process.env.PORT || 3001

// Create HTTP server
const server = createServer(app)

// Security middleware - Modified for React Native
app.use(
  helmet({
    crossOriginEmbedderPolicy: false,
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:", "https:"],
        mediaSrc: ["'self'", "blob:", "https:"],
        connectSrc: ["'self'", "ws:", "wss:", "https:", "http:"],
      },
    },
  }),
)

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // limit each IP to 100 requests per windowMs
  message: "Too many requests from this IP, please try again later.",
})

app.use(limiter)

// Upload rate limiting (more restrictive)
const uploadLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 10, // limit each IP to 10 uploads per hour
  message: "Too many upload attempts, please try again later.",
})

// Middleware - Enhanced CORS for React Native
app.use(compression())

app.use(
  cors({
    origin: [
      "http://localhost:5173",
      "http://192.168.1.3:5173",
      "http://192.168.1.3:3000",
      "http://localhost:3000",
      // React Native Metro bundler
      "http://localhost:8081",
      "http://192.168.1.3:8081",
      // Allow all local network IPs for React Native development
      /^http:\/\/192\.168\.\d+\.\d+:\d+$/,
      /^http:\/\/10\.\d+\.\d+\.\d+:\d+$/,
      /^http:\/\/172\.(1[6-9]|2\d|3[01])\.\d+\.\d+:\d+$/,
    ],
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With", "Accept", "Origin"],
  }),
)

// Handle preflight requests for React Native
app.options("*", (req, res) => {
  res.header("Access-Control-Allow-Origin", req.headers.origin)
  res.header("Access-Control-Allow-Methods", "GET,PUT,POST,DELETE,OPTIONS")
  res.header(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, Content-Length, X-Requested-With, Accept, Origin",
  )
  res.header("Access-Control-Allow-Credentials", "true")
  res.sendStatus(200)
})

app.use(express.json({ limit: "50mb" }))
app.use(express.urlencoded({ extended: true, limit: "50mb" }))

// Create necessary directories
const uploadsDir = path.join(__dirname, "uploads")
const videosDir = path.join(__dirname, "videos")
await fs.ensureDir(uploadsDir)
await fs.ensureDir(videosDir)

// Configure multer for React Native compatibility
const storage = multer.diskStorage({
  destination: async (req, file, cb) => {
    const uploadDir = path.join(__dirname, "uploads", Date.now().toString())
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

// Static files - serve processed videos
app.use(
  "/videos",
  express.static(videosDir, {
    setHeaders: (res, filePath) => {
      if (filePath.endsWith(".m3u8")) {
        res.setHeader("Content-Type", "application/x-mpegURL")
        res.setHeader("Access-Control-Allow-Origin", "*")
      } else if (filePath.endsWith(".ts")) {
        res.setHeader("Content-Type", "video/mp2t")
        res.setHeader("Access-Control-Allow-Origin", "*")
      }
    },
  }),
)

// Health check
app.get("/health", (req, res) => {
  res.json({
    status: "OK",
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    memory: process.memoryUsage(),
    platform: "mobile-web-hybrid",
    ip: "192.168.1.3",
    port: PORT,
    endpoints: {
      health: "/health",
      uploadTest: "/api/upload/test",
      uploadFiles: "/api/upload/files",
      uploadBase64: "/api/upload/base64",
    },
    cors: {
      enabled: true,
      origins: "multiple",
    },
    multer: {
      configured: true,
      maxFileSize: "50GB",
    },
  })
})

// Apply upload rate limiting to upload routes
app.use("/api/upload", uploadLimiter)

// Test endpoint to verify the route is working
app.get("/api/upload/test", (req, res) => {
  res.json({
    success: true,
    message: "Upload route is working",
    timestamp: new Date().toISOString(),
  })
})

// Test POST endpoint for debugging
app.post("/api/upload/test", (req, res) => {
  console.log("Test POST endpoint hit")
  console.log("Headers:", req.headers)
  console.log("Body:", req.body)

  res.json({
    success: true,
    message: "Test POST endpoint is working",
    timestamp: new Date().toISOString(),
    receivedHeaders: req.headers,
    receivedBody: req.body,
  })
})

// Enhanced file upload endpoint for React Native
app.post("/api/upload/files", (req, res) => {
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

// Base64 upload endpoint for React Native fallback
app.post("/api/upload/base64", async (req, res) => {
  console.log("Base64 upload endpoint hit")
  console.log("Request headers:", req.headers)

  try {
    const { userId, fileName, fileType, fileSize, base64Data } = req.body

    if (!userId || !fileName || !base64Data) {
      return res.status(400).json({
        success: false,
        error: "Missing required fields",
        required: ["userId", "fileName", "base64Data"],
      })
    }

    console.log("Base64 upload details:", {
      userId,
      fileName,
      fileType,
      fileSize,
      base64Length: base64Data.length,
    })

    // Extract the actual base64 data (remove data:mime;base64, prefix)
    const base64Match = base64Data.match(/^data:([^;]+);base64,(.+)$/)
    if (!base64Match) {
      throw new Error("Invalid base64 data format")
    }

    const mimeType = base64Match[1] || fileType || "application/octet-stream"
    const actualBase64 = base64Match[2]

    // Convert base64 to buffer
    const fileBuffer = Buffer.from(actualBase64, "base64")
    console.log("Converted to buffer, size:", fileBuffer.length)

    // Generate unique file path for Supabase
    const fileExtension = path.extname(fileName)
    const supabaseFileName = `${userId}/${Date.now()}_${Math.random().toString(36).substring(2)}${fileExtension}`

    console.log("Uploading to Supabase:", {
      fileName: supabaseFileName,
      contentType: mimeType,
      size: fileBuffer.length,
    })

    // Upload to Supabase
    const { data: uploadData, error: uploadError } = await supabaseClient.storage
      .from("nbucket")
      .upload(supabaseFileName, fileBuffer, {
        contentType: mimeType,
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
      size: fileBuffer.length,
      mimeType: mimeType,
      storagePath: supabaseFileName,
      publicUrl: urlData.publicUrl,
      uploadedAt: new Date().toISOString(),
      userId: userId,
      uploadMethod: "base64",
    }

    // If it's a video file, start processing
    if (isValidVideoFile(fileName)) {
      processVideo(fileRecord, userId).catch((error) => {
        console.error(`Video processing failed for ${fileRecord.id}:`, error)
      })
    }

    console.log(`✅ Base64 file uploaded successfully: ${supabaseFileName}`)

    res.json({
      success: true,
      file: fileRecord,
      message: "Base64 upload successful",
    })
  } catch (error) {
    console.error("Base64 upload error:", error)
    res.status(500).json({
      success: false,
      error: "Base64 upload failed",
      message: error.message,
    })
  }
})

// Large file upload endpoint for React Native (chunked upload)
app.post("/api/upload/large-file", upload.single("file"), async (req, res) => {
  try {
    const { userId, chunkIndex, totalChunks, fileName, fileSize } = req.body

    if (!userId || !req.file) {
      return res.status(400).json({
        success: false,
        error: "Missing required fields",
      })
    }

    const chunkDir = path.join(__dirname, "uploads/chunks", userId, fileName)
    await fs.ensureDir(chunkDir)

    const chunkPath = path.join(chunkDir, `chunk_${chunkIndex}`)
    await fs.move(req.file.path, chunkPath)

    // Check if all chunks are uploaded
    const uploadedChunks = await fs.readdir(chunkDir)

    if (uploadedChunks.length === Number.parseInt(totalChunks)) {
      // Combine chunks
      const finalFilePath = path.join(__dirname, "uploads", `${userId}_${fileName}`)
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
app.get("/api/upload/progress/:fileId", async (req, res) => {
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

// Error handling middleware
app.use((err, req, res, next) => {
  console.error("Error:", err)

  if (err.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({
      error: "File too large",
      message: "File size exceeds the maximum limit of 50GB",
    })
  }

  if (err.code === "LIMIT_UNEXPECTED_FILE") {
    return res.status(400).json({
      error: "Invalid file",
      message: "Unexpected file field",
    })
  }

  res.status(500).json({
    error: "Internal server error",
    message: process.env.NODE_ENV === "development" ? err.message : "Something went wrong",
  })
})

// 404 handler
app.use("*", (req, res) => {
  res.status(404).json({
    error: "Not found",
    message: "The requested resource was not found",
    path: req.originalUrl,
  })
})

// Setup WebSocket server with React Native support
const wss = new WebSocketServer({
  server,
  verifyClient: (info) => {
    // Allow connections from React Native and web
    const origin = info.origin
    if (!origin) return true // React Native doesn't always send origin

    const allowedOrigins = [
      "http://localhost:5173",
      "http://192.168.1.3:5173",
      "http://localhost:3000",
      "http://192.168.1.3:3000",
      "http://localhost:8081",
      "http://192.168.1.3:8081",
    ]

    return (
      allowedOrigins.includes(origin) ||
      /^http:\/\/192\.168\.\d+\.\d+:\d+$/.test(origin) ||
      /^http:\/\/10\.\d+\.\d+\.\d+:\d+$/.test(origin)
    )
  },
})

// Basic WebSocket setup
wss.on("connection", (ws, req) => {
  const clientId = `client_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`
  console.log(`WebSocket client connected: ${clientId}`)

  ws.on("message", (message) => {
    try {
      const data = JSON.parse(message)
      console.log("WebSocket message received:", data)

      // Echo back for testing
      ws.send(
        JSON.stringify({
          type: "echo",
          data: data,
          timestamp: new Date().toISOString(),
        }),
      )
    } catch (error) {
      console.error("WebSocket message parse error:", error)
    }
  })

  ws.on("close", () => {
    console.log(`WebSocket client disconnected: ${clientId}`)
  })

  ws.on("error", (error) => {
    console.error(`WebSocket error for client ${clientId}:`, error)
  })

  // Send welcome message
  ws.send(
    JSON.stringify({
      type: "connected",
      clientId,
      timestamp: new Date().toISOString(),
    }),
  )
})

// Start server
server.listen(PORT, "0.0.0.0", () => {
  console.log(`🚀 Server running on http://192.168.1.3:${PORT}`)
  console.log(`☁️ Health check: http://192.168.1.3:${PORT}/health`)
  console.log(`🌐 Web URL: http://192.168.1.3:${PORT}`)
  console.log(`📱 React Native compatible`)
  console.log(`📡 WebSocket server ready for real-time updates`)
  console.log(`📁 Upload endpoint: http://192.168.1.3:${PORT}/api/upload/files`)
  console.log(`📄 Base64 upload: http://192.168.1.3:${PORT}/api/upload/base64`)
  console.log(`🧪 Test endpoint: http://192.168.1.3:${PORT}/api/upload/test`)
})

// Graceful shutdown
process.on("SIGTERM", () => {
  console.log("SIGTERM received, shutting down gracefully")
  server.close(() => {
    console.log("Server closed")
    process.exit(0)
  })
})

process.on("SIGINT", () => {
  console.log("SIGINT received, shutting down gracefully")
  server.close(() => {
    console.log("Server closed")
    process.exit(0)
  })
})

export default app
