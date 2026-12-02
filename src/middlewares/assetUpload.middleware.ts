import multer from 'multer';

import { env } from '../config/env.js';

/**
 * Uploads are held in memory and streamed to the storage provider.
 * Nothing is written to the server's disk.
 *
 * Memory use is bounded by MAX_FILE_SIZE_MB * MAX_FILES_PER_REQUEST per request.
 */
export const uploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: env.MAX_FILE_SIZE_MB * 1024 * 1024,
    files: env.MAX_FILES_PER_REQUEST,
  },
});
