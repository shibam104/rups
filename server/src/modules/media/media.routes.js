import { Router } from 'express';
import multer from 'multer';
import { authenticate } from '../../middleware/auth.js';
import { requireAdmin } from '../../middleware/rbac.js';
import { validate } from '../../middleware/validate.js';
import { AppError } from '../../utils/AppError.js';
import { MAX_IMAGE_BYTES } from './media.service.js';
import * as mediaController from './media.controller.js';
import { deleteMediaSchema, listMediaSchema, uploadMediaSchema } from './media.validation.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_IMAGE_BYTES,
    files: 1,
  },
});

function handleSingleFileUpload(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (!err) {
      return next();
    }
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return next(new AppError('PAYLOAD_TOO_LARGE', 'Image file exceeds the 5 MB size limit', 413));
      }
      return next(new AppError('UPLOAD_ERROR', err.message, 400));
    }
    return next(err);
  });
}

export const adminMediaRoutes = Router();
adminMediaRoutes.use(authenticate, requireAdmin);

adminMediaRoutes.get('/', validate(listMediaSchema), mediaController.listMedia);

adminMediaRoutes.post(
  '/upload',
  handleSingleFileUpload,
  validate(uploadMediaSchema),
  mediaController.uploadMedia
);

adminMediaRoutes.delete('/', validate(deleteMediaSchema), mediaController.deleteMedia);
