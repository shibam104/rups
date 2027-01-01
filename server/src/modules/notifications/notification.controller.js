import { asyncHandler } from '../../utils/asyncHandler.js';
import { sendSuccess } from '../../utils/response.js';
import * as notificationService from './notification.service.js';

export const listAdminNotifications = asyncHandler(async (req, res) => {
  const result = await notificationService.listNotificationsAdmin(req.query);
  return sendSuccess(res, result.items, 200, { pagination: result.pagination });
});
