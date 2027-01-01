import { asyncHandler } from '../../utils/asyncHandler.js';
import { sendSuccess } from '../../utils/response.js';
import * as orderService from './order.service.js';

function getGuestToken(req) {
  return req.get('x-guest-token') || req.body?.token || null;
}

export const createOrder = asyncHandler(async (req, res) => {
  const idempotencyKey = req.get('idempotency-key') || null;
  const result = await orderService.createOrder(req.body, req.user || null, idempotencyKey);
  const statusCode = result.idempotentReplay ? 200 : 201;

  const data = {
    order: result.order,
    ...(result.guestAccessToken ? { guestAccessToken: result.guestAccessToken } : {}),
    ...(result.idempotentReplay ? { idempotentReplay: true } : {}),
  };
  return sendSuccess(res, data, statusCode);
});

export const listMyOrders = asyncHandler(async (req, res) => {
  const result = await orderService.listMyOrders(req.user.id, req.query);
  return sendSuccess(res, result.items, 200, { pagination: result.pagination });
});

export const getMyOrder = asyncHandler(async (req, res) => {
  const data = await orderService.getMyOrder(req.user.id, req.params.orderId);
  return sendSuccess(res, data);
});

export const cancelMyOrder = asyncHandler(async (req, res) => {
  const data = await orderService.cancelMyOrder(req.user.id, req.params.orderId, req.body?.reason);
  return sendSuccess(res, data);
});

export const getGuestOrder = asyncHandler(async (req, res) => {
  const headerToken = req.get('x-guest-token') || null;
  const data = await orderService.getGuestOrder(req.query.orderNumber, headerToken);
  return sendSuccess(res, data);
});

export const cancelGuestOrder = asyncHandler(async (req, res) => {
  const data = await orderService.cancelGuestOrder(
    req.body.orderNumber,
    getGuestToken(req),
    req.body.reason
  );
  return sendSuccess(res, data);
});

export const listAdminOrders = asyncHandler(async (req, res) => {
  const result = await orderService.listAdminOrders(req.query);
  return sendSuccess(res, result.items, 200, { pagination: result.pagination });
});

export const getAdminOrderById = asyncHandler(async (req, res) => {
  const data = await orderService.getAdminOrderById(req.params.orderId, req.user?.role);
  return sendSuccess(res, data);
});

export const advanceOrderStatus = asyncHandler(async (req, res) => {
  const data = await orderService.advanceOrderStatus(req.params.orderId, req.body.orderStatus);
  return sendSuccess(res, data);
});

export const collectOrder = asyncHandler(async (req, res) => {
  const data = await orderService.collectOrder(req.params.orderId, req.user.id, req.body);
  return sendSuccess(res, data);
});

export const adminCancelOrder = asyncHandler(async (req, res) => {
  const data = await orderService.adminCancelOrder(
    req.params.orderId,
    req.user.id,
    req.body.reason
  );
  return sendSuccess(res, data);
});

export const markNoShow = asyncHandler(async (req, res) => {
  const data = await orderService.markNoShow(req.params.orderId, req.user.id);
  return sendSuccess(res, data);
});
