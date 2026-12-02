import { Router } from 'express';
import { protect, requirePermission } from '../../middlewares/auth.middleware.js';
import { uploadLimiter } from '../../middlewares/rateLimiter.middleware.js';
import {
  createUploadFields,
  DOCUMENT_MIME_TYPES,
  IMAGE_MIME_TYPES,
  VIDEO_MIME_TYPES,
} from '../file-manager/index.js';
import { ManagedFileController } from './managedFile.controller.js';
import { PERMISSIONS } from '../access-control/permission.constants.js';

const router = Router();
const controller = new ManagedFileController();
const upload = createUploadFields({
  maxFileSizeBytes: 50 * 1024 * 1024,
  maxFiles: 1,
  fields: [{
    name: 'file',
    maxCount: 1,
    mimeTypes: [
      ...IMAGE_MIME_TYPES,
      ...DOCUMENT_MIME_TYPES,
      ...VIDEO_MIME_TYPES,
      'text/csv',
      'application/json',
      'application/zip',
    ],
    extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'pdf', 'doc', 'docx', 'txt', 'csv', 'json', 'zip', 'mp4', 'webm', 'mov', 'avi', 'mkv'],
  }],
});

router.use(protect);
router.get('/mine', controller.mine.bind(controller));

const admin = Router();
admin.use(requirePermission(PERMISSIONS.FILES_MANAGE));
admin.get('/', controller.adminList.bind(controller));
admin.post('/', uploadLimiter, upload, controller.upload.bind(controller));
admin.patch('/:id/seo', controller.updateSeo.bind(controller));
admin.get('/:id', controller.get.bind(controller));
admin.delete('/:id', controller.remove.bind(controller));
router.use('/admin', admin);

router.post('/', upload, controller.upload.bind(controller));
router.get('/:id', controller.get.bind(controller));
router.delete('/:id', controller.remove.bind(controller));

export default router;
