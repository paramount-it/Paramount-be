import multer from 'multer';
import { env } from '../../config/env.js';

/** Files stay in memory (size capped) and are streamed to Cloudinary after magic-byte checks. */
export const uploadSingle = (field = 'file') =>
  multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: env.UPLOAD_MAX_MB * 1024 * 1024, files: 1, fields: 10, fieldSize: 10 * 1024 },
  }).single(field);
