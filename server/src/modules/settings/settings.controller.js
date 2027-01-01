import { asyncHandler } from '../../utils/asyncHandler.js';
import { sendSuccess } from '../../utils/response.js';
import * as settingsService from './settings.service.js';

export const getSettings = asyncHandler(async (_req, res) => {
  const settings = await settingsService.getSettings();
  return sendSuccess(res, settings);
});

export const updateSettings = asyncHandler(async (req, res) => {
  const settings = await settingsService.updateSettings(req.body, req.user.id);
  return sendSuccess(res, settings);
});
