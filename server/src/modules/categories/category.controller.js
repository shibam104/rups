import { asyncHandler } from '../../utils/asyncHandler.js';
import { sendSuccess } from '../../utils/response.js';
import * as categoryService from './category.service.js';

export const listPublicCategories = asyncHandler(async (req, res) => {
  const data = await categoryService.listPublicCategories(req.query);
  return sendSuccess(res, data);
});

export const getPublicCategoryBySlug = asyncHandler(async (req, res) => {
  const data = await categoryService.getPublicCategoryBySlug(req.params.slug);
  return sendSuccess(res, data);
});

export const listAdminCategories = asyncHandler(async (req, res) => {
  const data = await categoryService.listAdminCategories(req.query);
  return sendSuccess(res, data);
});

export const getAdminCategoryById = asyncHandler(async (req, res) => {
  const data = await categoryService.getAdminCategoryById(req.params.id);
  return sendSuccess(res, data);
});

export const createCategory = asyncHandler(async (req, res) => {
  const data = await categoryService.createCategory(req.body);
  return sendSuccess(res, data, 201);
});

export const updateCategory = asyncHandler(async (req, res) => {
  const data = await categoryService.updateCategory(req.params.id, req.body);
  return sendSuccess(res, data);
});

export const deleteCategory = asyncHandler(async (req, res) => {
  await categoryService.deleteCategory(req.params.id);
  return res.status(204).send();
});
