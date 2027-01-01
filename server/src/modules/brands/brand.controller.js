import { asyncHandler } from '../../utils/asyncHandler.js';
import { sendSuccess } from '../../utils/response.js';
import * as brandService from './brand.service.js';

export const listPublicBrands = asyncHandler(async (req, res) => {
  const data = await brandService.listPublicBrands(req.query);
  return sendSuccess(res, data);
});

export const getPublicBrandBySlug = asyncHandler(async (req, res) => {
  const data = await brandService.getPublicBrandBySlug(req.params.slug);
  return sendSuccess(res, data);
});

export const listAdminBrands = asyncHandler(async (req, res) => {
  const result = await brandService.listAdminBrands(req.query);
  return sendSuccess(res, result.items, 200, { pagination: result.pagination });
});

export const getAdminBrandById = asyncHandler(async (req, res) => {
  const data = await brandService.getAdminBrandById(req.params.id);
  return sendSuccess(res, data);
});

export const createBrand = asyncHandler(async (req, res) => {
  const data = await brandService.createBrand(req.body);
  return sendSuccess(res, data, 201);
});

export const updateBrand = asyncHandler(async (req, res) => {
  const data = await brandService.updateBrand(req.params.id, req.body);
  return sendSuccess(res, data);
});

export const deleteBrand = asyncHandler(async (req, res) => {
  await brandService.deleteBrand(req.params.id);
  return res.status(204).send();
});
