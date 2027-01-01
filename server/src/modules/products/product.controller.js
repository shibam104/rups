import { asyncHandler } from '../../utils/asyncHandler.js';
import { sendSuccess } from '../../utils/response.js';
import * as productService from './product.service.js';

export const listPublicProducts = asyncHandler(async (req, res) => {
  const result = await productService.listPublicProducts(req.query);
  return sendSuccess(res, result.items, 200, { pagination: result.pagination });
});

export const getPublicProductBySlug = asyncHandler(async (req, res) => {
  const data = await productService.getPublicProductBySlug(req.params.slug);
  return sendSuccess(res, data);
});

export const lookupPublicVariants = asyncHandler(async (req, res) => {
  const data = await productService.lookupPublicVariants(req.body.variantIds);
  return sendSuccess(res, data);
});

export const listAdminProducts = asyncHandler(async (req, res) => {
  const result = await productService.listAdminProducts(req.query);
  return sendSuccess(res, result.items, 200, { pagination: result.pagination });
});

export const getAdminProductById = asyncHandler(async (req, res) => {
  const data = await productService.getAdminProductById(req.params.id);
  return sendSuccess(res, data);
});

export const createProduct = asyncHandler(async (req, res) => {
  const data = await productService.createProduct(req.body);
  return sendSuccess(res, data, 201);
});

export const updateProduct = asyncHandler(async (req, res) => {
  const data = await productService.updateProduct(req.params.id, req.body);
  return sendSuccess(res, data);
});

export const archiveProduct = asyncHandler(async (req, res) => {
  const data = await productService.archiveProduct(req.params.id);
  return sendSuccess(res, data);
});

export const restoreProduct = asyncHandler(async (req, res) => {
  const data = await productService.restoreProduct(req.params.id);
  return sendSuccess(res, data);
});

export const listProductVariants = asyncHandler(async (req, res) => {
  const data = await productService.listProductVariants(req.params.productId);
  return sendSuccess(res, data);
});

export const addVariant = asyncHandler(async (req, res) => {
  const data = await productService.addVariant(req.params.productId, req.body);
  return sendSuccess(res, data, 201);
});

export const updateVariant = asyncHandler(async (req, res) => {
  const data = await productService.updateVariant(req.params.variantId, req.body);
  return sendSuccess(res, data);
});

export const archiveVariant = asyncHandler(async (req, res) => {
  const data = await productService.archiveVariant(req.params.variantId);
  return sendSuccess(res, data);
});

export const restoreVariant = asyncHandler(async (req, res) => {
  const data = await productService.restoreVariant(req.params.variantId);
  return sendSuccess(res, data);
});
