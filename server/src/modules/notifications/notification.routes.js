import { Router } from 'express';
import { authenticate } from '../../middleware/auth.js';
import { requireAdmin } from '../../middleware/rbac.js';
import { validate } from '../../middleware/validate.js';
import * as notificationController from './notification.controller.js';
import { listAdminNotificationsSchema } from './notification.validation.js';

export const adminNotificationRoutes = Router();

// Read-only sanitized status endpoint (Admin-only; no arbitrary email sending or creation endpoints)
adminNotificationRoutes.get(
  '/',
  authenticate,
  requireAdmin,
  validate(listAdminNotificationsSchema),
  notificationController.listAdminNotifications
);
