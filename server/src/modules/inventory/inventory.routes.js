import { Router } from 'express';
import { authenticate } from '../../middleware/auth.js';
import { requireAdmin, requireStaffOrAdmin } from '../../middleware/rbac.js';
import { validate } from '../../middleware/validate.js';
import * as inventoryController from './inventory.controller.js';
import {
  adjustStockSchema,
  listTransactionsSchema,
  lowStockSchema,
  variantHistorySchema,
} from './inventory.validation.js';

export const adminInventoryRoutes = Router();

// Admin-only mutation
adminInventoryRoutes.post(
  '/adjust',
  authenticate,
  requireAdmin,
  validate(adjustStockSchema),
  inventoryController.adjustStock
);

// Staff & Admin read-only views
adminInventoryRoutes.get(
  '/low-stock',
  authenticate,
  requireStaffOrAdmin,
  validate(lowStockSchema),
  inventoryController.listLowStockVariants
);

adminInventoryRoutes.get(
  '/variants/:variantId/transactions',
  authenticate,
  requireStaffOrAdmin,
  validate(variantHistorySchema),
  inventoryController.getVariantHistory
);

adminInventoryRoutes.get(
  '/transactions',
  authenticate,
  requireStaffOrAdmin,
  validate(listTransactionsSchema),
  inventoryController.listTransactions
);
