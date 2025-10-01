import path from "path"
import crypto from "crypto"

export function generateUniqueFilename(originalName) {
  const timestamp = Date.now()
  const randomString = crypto.randomBytes(8).toString("hex")
  const extension = path.extname(originalName)
  const baseName = path.basename(originalName, extension)

  return `${baseName}_${timestamp}_${randomString}${extension}`
}

export function isValidVideoFile(filename) {
  const videoExtensions = [".mp4", ".mov", ".avi", ".mkv", ".webm", ".flv", ".wmv"]
  const extension = path.extname(filename).toLowerCase()
  return videoExtensions.includes(extension)
}

export function formatFileSize(bytes) {
  if (bytes === 0) return "0 Bytes"

  const k = 1024
  const sizes = ["Bytes", "KB", "MB", "GB", "TB"]
  const i = Math.floor(Math.log(bytes) / Math.log(k))

  return Number.parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i]
}

export function generateUUID() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0
    const v = c === "x" ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}

export function sanitizeUnicode(str) {
  if (!str) return str

  // Remove or replace problematic Unicode characters
  return str
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, "") // Remove control characters
    .replace(/[\u2000-\u206F]/g, " ") // Replace various spaces with regular space
    .replace(/[\uFFF0-\uFFFF]/g, "") // Remove specials
    .trim()
}
