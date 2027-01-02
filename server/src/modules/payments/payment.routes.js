import { Router } from 'express';
import { authenticate } from '../../middleware/auth.js';
import { requireCustomer } from '../../middleware/rbac.js';
import { validate } from '../../middleware/validate.js';
import * as paymentController from './payment.controller.js';
import {
  createRazorpayOrderSchema,
  verifyRazorpayPaymentSchema,
} from './payment.validation.js';

export const paymentRoutes = Router();

paymentRoutes.post(
  '/razorpay/create-order',
  authenticate,
  requireCustomer,
  validate(createRazorpayOrderSchema),
  paymentController.createRazorpayOrder
);

paymentRoutes.post(
  '/razorpay/verify',
  authenticate,
  requireCustomer,
  validate(verifyRazorpayPaymentSchema),
  paymentController.verifyRazorpayPayment
);
