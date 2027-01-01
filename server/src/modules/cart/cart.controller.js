import { asyncHandler } from '../../utils/asyncHandler.js';
import { sendSuccess } from '../../utils/response.js';
import * as cartService from './cart.service.js';

export const getCart = asyncHandler(async (req, res) => {
  const data = await cartService.getCart(req.user.id);
  return sendSuccess(res, data);
});

export const addCartItem = asyncHandler(async (req, res) => {
  const data = await cartService.addCartItem(req.user.id, req.body);
  return sendSuccess(res, data);
});

export const updateCartItem = asyncHandler(async (req, res) => {
  const data = await cartService.updateCartItem(req.user.id, req.params.variantId, req.body.quantity);
  return sendSuccess(res, data);
});

export const removeCartItem = asyncHandler(async (req, res) => {
  const data = await cartService.removeCartItem(req.user.id, req.params.variantId);
  return sendSuccess(res, data);
});

export const clearCart = asyncHandler(async (req, res) => {
  const data = await cartService.clearCart(req.user.id);
  return sendSuccess(res, data);
});

export const mergeCart = asyncHandler(async (req, res) => {
  const data = await cartService.mergeCart(req.user.id, req.body.items);
  return sendSuccess(res, data);
});
