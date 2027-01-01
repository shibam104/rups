import { asyncHandler } from '../../utils/asyncHandler.js';
import { sendSuccess } from '../../utils/response.js';
import * as mediaService from './media.service.js';

export const listMedia = asyncHandler(async (req, res) => {
  const result = await mediaService.listMediaAssets(req.query);
  return sendSuccess(res, result.items, 200, { pagination: result.pagination });
});

export const uploadMedia = asyncHandler(async (req, res) => {
  const data = await mediaService.uploadImage(req.file, req.body.purpose);
  return sendSuccess(res, data, 201);
});

export const deleteMedia = asyncHandler(async (req, res) => {
  const data = await mediaService.deleteImage(req.body.publicId);
  return sendSuccess(res, data);
});
