import { Router } from 'express';
import { optionalAuthenticate } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import * as paymentController from './payment.controller.js';
import {
  createRazorpayOrderSchema,
  verifyRazorpayPaymentSchema,
} from './payment.validation.js';

export const paymentRoutes = Router();

paymentRoutes.post(
  '/razorpay/create-order',
  optionalAuthenticate,
  validate(createRazorpayOrderSchema),
  paymentController.createRazorpayOrder
);

paymentRoutes.post(
  '/razorpay/verify',
  optionalAuthenticate,
  validate(verifyRazorpayPaymentSchema),
  paymentController.verifyRazorpayPayment
);
