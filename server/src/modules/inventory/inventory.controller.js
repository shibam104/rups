import { asyncHandler } from '../../utils/asyncHandler.js';
import { sendSuccess } from '../../utils/response.js';
import * as inventoryService from './inventory.service.js';

export const adjustStock = asyncHandler(async (req, res) => {
  const data = await inventoryService.adjustStock(req.body, req.user.id);
  return sendSuccess(res, data, 200);
});

export const getVariantHistory = asyncHandler(async (req, res) => {
  const result = await inventoryService.getVariantHistory({
    variantId: req.params.variantId,
    ...req.query,
  });
  return sendSuccess(res, result.items, 200, { pagination: result.pagination });
});

export const listTransactions = asyncHandler(async (req, res) => {
  const result = await inventoryService.listTransactions(req.query);
  return sendSuccess(res, result.items, 200, { pagination: result.pagination });
});

export const listLowStockVariants = asyncHandler(async (req, res) => {
  const result = await inventoryService.listLowStockVariants(req.query);
  return sendSuccess(res, result.items, 200, { pagination: result.pagination });
});
