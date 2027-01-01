import { Router } from 'express';
import { authenticate } from '../../middleware/auth.js';
import { requireAdmin } from '../../middleware/rbac.js';
import { validate } from '../../middleware/validate.js';
import * as reportController from './report.controller.js';
import {
  reportPaymentBreakdownSchema,
  reportSalesSchema,
  reportSummarySchema,
  reportTopProductsSchema,
} from './report.validation.js';

export const adminReportRoutes = Router();

// Strictly Admin-only reporting endpoints (Staff receives 403)
adminReportRoutes.use(authenticate, requireAdmin);

adminReportRoutes.get(
  '/summary',
  validate(reportSummarySchema),
  reportController.getSummary
);

adminReportRoutes.get(
  '/sales',
  validate(reportSalesSchema),
  reportController.getSales
);

adminReportRoutes.get(
  '/top-products',
  validate(reportTopProductsSchema),
  reportController.getTopProducts
);

adminReportRoutes.get(
  '/payment-breakdown',
  validate(reportPaymentBreakdownSchema),
  reportController.getPaymentBreakdown
);
