import { asyncHandler } from '../../utils/asyncHandler.js';
import { sendSuccess } from '../../utils/response.js';
import * as userService from './user.service.js';

export const listCustomers = asyncHandler(async (req, res) => {
  const result = await userService.listCustomers(req.query);
  return sendSuccess(res, result.items, 200, { pagination: result.pagination });
});

export const getCustomerById = asyncHandler(async (req, res) => {
  const customer = await userService.getCustomerById(req.params.id);
  return sendSuccess(res, customer);
});

export const updateCustomerStatus = asyncHandler(async (req, res) => {
  const customer = await userService.updateCustomerStatus(req.params.id, req.body.isActive);
  return sendSuccess(res, customer);
});
