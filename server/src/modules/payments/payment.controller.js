import { asyncHandler } from '../../utils/asyncHandler.js';
import { sendSuccess } from '../../utils/response.js';
import * as paymentService from './payment.service.js';
import * as refundService from './refund.service.js';

function getGuestToken(req) {
  return req.get('x-guest-token') || req.body?.token || null;
}

export const createRazorpayOrder = asyncHandler(async (req, res) => {
  const data = await paymentService.createRazorpayOrder(
    {
      orderId: req.body.orderId,
      orderNumber: req.body.orderNumber,
      guestToken: getGuestToken(req),
    },
    req.user || null
  );
  return sendSuccess(res, data, 200);
});

export const verifyRazorpayPayment = asyncHandler(async (req, res) => {
  const data = await paymentService.verifyRazorpayPayment(
    {
      orderId: req.body.orderId,
      orderNumber: req.body.orderNumber,
      guestToken: getGuestToken(req),
      razorpayOrderId: req.body.razorpayOrderId,
      razorpayPaymentId: req.body.razorpayPaymentId,
      razorpaySignature: req.body.razorpaySignature,
    },
    req.user || null
  );
  return sendSuccess(res, data, 200);
});

export const initiateAdminRefund = asyncHandler(async (req, res) => {
  const data = await refundService.initiateAdminRefund(
    {
      orderId: req.params.orderId,
      reason: req.body.reason,
      orphanOrderId: req.body.orphanOrderId || null,
      orphanPaymentId: req.body.orphanPaymentId || null,
      confirmRetryAfterReconciliation: Boolean(req.body.confirmRetryAfterReconciliation),
    },
    req.user
  );
  return sendSuccess(res, data, 202);
});
