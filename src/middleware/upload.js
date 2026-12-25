import fs from 'node:fs';
import multer from 'multer';
import { env } from '../config/env.js';

export const uploadSingleImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.maxImageSizeMb * 1024 * 1024 }
}).single('image');

/**
 * Resolves an image payload from:
 * 1) multipart/form-data file ("image")
 * 2) JSON "imagePath" (local file path)
 * 3) JSON "imageBase64" (raw base64 or data URI)
 */
export function resolveImageInput(req) {
  if (req.file) {
    return {
      name: req.file.originalname || 'upload.png',
      mimeType: req.file.mimetype || 'image/png',
      buffer: req.file.buffer
    };
  }

  const { imagePath, imageBase64, imageFilename, imageMimeType } = req.body ?? {};

  if (typeof imagePath === 'string' && imagePath.trim().length > 0) {
    const resolvedPath = imagePath.trim();
    if (!fs.existsSync(resolvedPath)) {
      const err = new Error(`imagePath does not exist: ${resolvedPath}`);
      err.statusCode = 400;
      throw err;
    }
    return resolvedPath;
  }

  if (typeof imageBase64 === 'string' && imageBase64.trim().length > 0) {
    const trimmed = imageBase64.trim();
    const dataUriMatch = trimmed.match(/^data:([^;]+);base64,(.+)$/s);
    const mimeType = dataUriMatch ? dataUriMatch[1] : imageMimeType || 'image/png';
    const rawBase64 = dataUriMatch ? dataUriMatch[2] : trimmed;
    const ext = mimeType.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'png';
    return {
      name: imageFilename || `upload.${ext}`,
      mimeType,
      buffer: Buffer.from(rawBase64, 'base64')
    };
  }

  return null;
}
