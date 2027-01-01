import { Router } from 'express';
import { getEnv } from '../config/env.js';
import {
  adminAuthRoutes,
  legacyAuthRoutes,
  storefrontAuthRoutes,
} from '../modules/auth/auth.routes.js';
import userRoutes from '../modules/users/user.routes.js';
import settingsRoutes from '../modules/settings/settings.routes.js';
import {
  adminCategoryRoutes,
  publicCategoryRoutes,
} from '../modules/categories/category.routes.js';
import {
  adminBrandRoutes,
  publicBrandRoutes,
} from '../modules/brands/brand.routes.js';
import {
  adminProductRoutes,
  adminVariantRoutes,
  publicProductRoutes,
} from '../modules/products/product.routes.js';
import { adminMediaRoutes } from '../modules/media/media.routes.js';
import { adminInventoryRoutes } from '../modules/inventory/inventory.routes.js';
import { cartRoutes } from '../modules/cart/cart.routes.js';
import { adminOrderRoutes, orderRoutes } from '../modules/orders/order.routes.js';
import { paymentRoutes } from '../modules/payments/payment.routes.js';
import { adminNotificationRoutes } from '../modules/notifications/notification.routes.js';
import { adminReportRoutes } from '../modules/reports/report.routes.js';

export function createApiV1Routes(env = getEnv()) {
  const router = Router();

  router.use('/auth/storefront', storefrontAuthRoutes);
  router.use('/auth/admin', adminAuthRoutes);

  // Legacy shared-cookie /auth namespace is deprecated and mounted strictly in
  // development and test environments for backward compatibility (404 in staging/production).
  if (env.NODE_ENV === 'development' || env.NODE_ENV === 'test') {
    router.use('/auth', legacyAuthRoutes);
  }

  router.use('/categories', publicCategoryRoutes);
  router.use('/brands', publicBrandRoutes);
  router.use('/products', publicProductRoutes);
  router.use('/cart', cartRoutes);
  router.use('/orders', orderRoutes);
  router.use('/payments', paymentRoutes);

  router.use('/admin/customers', userRoutes);
  router.use('/admin/settings', settingsRoutes);
  router.use('/admin/categories', adminCategoryRoutes);
  router.use('/admin/brands', adminBrandRoutes);
  router.use('/admin/products', adminProductRoutes);
  router.use('/admin/variants', adminVariantRoutes);
  router.use('/admin/media', adminMediaRoutes);
  router.use('/admin/inventory', adminInventoryRoutes);
  router.use('/admin/orders', adminOrderRoutes);
  router.use('/admin/notifications', adminNotificationRoutes);
  router.use('/admin/reports', adminReportRoutes);

  return router;
}

export default createApiV1Routes;
