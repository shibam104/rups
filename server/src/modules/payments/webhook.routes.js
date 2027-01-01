import express, { Router } from 'express';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { handleRazorpayWebhook } from './webhook.service.js';

export const razorpayWebhookRoutes = Router();

// Mounted BEFORE global express.json() so HMAC-SHA256 verifies exact raw request bytes.
// No JWT auth and no aggressive rate limiting (authenticated via X-Razorpay-Signature).
razorpayWebhookRoutes.post(
  '/razorpay',
  express.raw({ type: () => true, limit: '256kb' }),
  asyncHandler(async (req, res) => {
    const rawBodyBuffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const result = await handleRazorpayWebhook({
      rawBodyBuffer,
      signatureHeader: req.get('x-razorpay-signature'),
      eventIdHeader: req.get('x-razorpay-event-id'),
    });

    return res.status(result.httpStatus).json({
      success: result.httpStatus < 400,
      data: result.body,
      meta: { requestId: req.id || null },
    });
  })
);
