import { Router } from 'express';
import { authenticate, optionalAuthenticate } from '../../middleware/auth.js';
import { requireAdmin, requireCustomer, requireStaffOrAdmin } from '../../middleware/rbac.js';
import { validate } from '../../middleware/validate.js';
import * as orderController from './order.controller.js';
import * as paymentController from '../payments/payment.controller.js';
import { adminRefundOrderSchema } from '../payments/payment.validation.js';
import {
  adminCancelOrderSchema,
  adminCollectOrderSchema,
  adminUpdateStatusSchema,
  createOrderSchema,
  customerCancelSchema,
  guestCancelSchema,
  guestLookupSchema,
  listAdminOrdersSchema,
  listMyOrdersSchema,
  orderIdParamSchema,
} from './order.validation.js';

export const orderRoutes = Router();

// Create order (Customer-only when authenticated, or Guest when unauthenticated)
orderRoutes.post('/', optionalAuthenticate, validate(createOrderSchema), orderController.createOrder);

// Guest token-gated routes MUST be registered before /:orderId
orderRoutes.get('/guest', validate(guestLookupSchema), orderController.getGuestOrder);
orderRoutes.post('/guest/cancel', validate(guestCancelSchema), orderController.cancelGuestOrder);

// Customer-only routes
orderRoutes.get('/', authenticate, requireCustomer, validate(listMyOrdersSchema), orderController.listMyOrders);
orderRoutes.get('/:orderId', authenticate, requireCustomer, validate(orderIdParamSchema), orderController.getMyOrder);
orderRoutes.post(
  '/:orderId/cancel',
  authenticate,
  requireCustomer,
  validate(customerCancelSchema),
  orderController.cancelMyOrder
);

export const adminOrderRoutes = Router();

// Staff & Admin fulfillment routes
adminOrderRoutes.get(
  '/',
  authenticate,
  requireStaffOrAdmin,
  validate(listAdminOrdersSchema),
  orderController.listAdminOrders
);
adminOrderRoutes.get(
  '/:orderId',
  authenticate,
  requireStaffOrAdmin,
  validate(orderIdParamSchema),
  orderController.getAdminOrderById
);
adminOrderRoutes.patch(
  '/:orderId/status',
  authenticate,
  requireStaffOrAdmin,
  validate(adminUpdateStatusSchema),
  orderController.advanceOrderStatus
);
adminOrderRoutes.post(
  '/:orderId/collect',
  authenticate,
  requireStaffOrAdmin,
  validate(adminCollectOrderSchema),
  orderController.collectOrder
);

// Admin-only order management routes
adminOrderRoutes.post(
  '/:orderId/cancel',
  authenticate,
  requireAdmin,
  validate(adminCancelOrderSchema),
  orderController.adminCancelOrder
);
adminOrderRoutes.post(
  '/:orderId/mark-no-show',
  authenticate,
  requireAdmin,
  validate(orderIdParamSchema),
  orderController.markNoShow
);
adminOrderRoutes.post(
  '/:orderId/refund',
  authenticate,
  requireAdmin,
  validate(adminRefundOrderSchema),
  paymentController.initiateAdminRefund
);
