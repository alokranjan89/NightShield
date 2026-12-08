import multer from "multer";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export const MAX_EVIDENCE_BYTES = Number(process.env.SOS_EVIDENCE_MAX_BYTES) || 25 * 1024 * 1024;
export const MAX_EVIDENCE_PER_SOS = Number(process.env.SOS_EVIDENCE_MAX_FILES) || 12;

const allowedMimeTypes = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "video/mp4",
  "video/webm",
]);

const upload = multer({
  storage: multer.diskStorage({
    destination: os.tmpdir(),
    filename: (_req, _file, callback) => callback(null, `nightshield-${crypto.randomUUID()}.upload`),
  }),
  limits: {
    fileSize: MAX_EVIDENCE_BYTES,
    files: 1,
    fields: 4,
    parts: 5,
    fieldSize: 1024,
  },
  fileFilter: (_req, file, callback) => {
    file.mimetype = file.mimetype.split(";")[0].trim().toLowerCase();
    if (!allowedMimeTypes.has(file.mimetype)) {
      return callback(new Error("Unsupported file type. Upload JPEG, PNG, WebP, MP4, or WebM."));
    }
    return callback(null, true);
  },
});

export async function validateEvidenceFile(file, mediaType) {
  const { open } = await import("node:fs/promises");
  const handle = await open(file.path, "r");
  try {
    const header = Buffer.alloc(12);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    const bytes = header.subarray(0, bytesRead);
    const valid = file.mimetype === "image/jpeg"
      ? bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
      : file.mimetype === "image/png"
      ? bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      : file.mimetype === "image/webp"
      ? bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP"
      : file.mimetype === "video/webm"
      ? bytes.length >= 4 && bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
      : file.mimetype === "video/mp4"
      ? bytes.length >= 12 && bytes.toString("ascii", 4, 8) === "ftyp"
      : false;

    if (!valid || (mediaType === "photo") !== file.mimetype.startsWith("image/")) {
      throw new Error("File content does not match a supported evidence type.");
    }
  } finally {
    await handle.close();
  }
}

export function handleEvidenceUploadError(error, _req, res, next) {
  if (!error) return next();
  if (error instanceof multer.MulterError) {
    const message = error.code === "LIMIT_FILE_SIZE"
      ? `File is too large. Maximum size is ${Math.round(MAX_EVIDENCE_BYTES / 1024 / 1024)} MB.`
      : "Malformed upload or too many files.";
    return res.status(400).json({ message });
  }
  if (error.message?.startsWith("Unsupported file type.")) {
    return res.status(415).json({ message: error.message });
  }
  return res.status(400).json({ message: "Invalid upload request." });
}

export default upload;
