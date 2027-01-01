import { Router } from 'express';
import { authenticate } from '../../middleware/auth.js';
import { requireAdmin } from '../../middleware/rbac.js';
import { validate } from '../../middleware/validate.js';
import * as productController from './product.controller.js';
import {
  createProductSchema,
  createVariantSchema,
  listAdminProductsSchema,
  listPublicProductsSchema,
  lookupPublicVariantsSchema,
  productIdNestedParamSchema,
  productIdParamSchema,
  productSlugParamSchema,
  updateProductSchema,
  updateVariantSchema,
  variantIdParamSchema,
} from './product.validation.js';

export const publicProductRoutes = Router();
publicProductRoutes.get('/', validate(listPublicProductsSchema), productController.listPublicProducts);
publicProductRoutes.post(
  '/variants/lookup',
  validate(lookupPublicVariantsSchema),
  productController.lookupPublicVariants
);
publicProductRoutes.get(
  '/:slug',
  validate(productSlugParamSchema),
  productController.getPublicProductBySlug
);

export const adminProductRoutes = Router();
adminProductRoutes.use(authenticate, requireAdmin);
adminProductRoutes.get('/', validate(listAdminProductsSchema), productController.listAdminProducts);
adminProductRoutes.get('/:id', validate(productIdParamSchema), productController.getAdminProductById);
adminProductRoutes.post('/', validate(createProductSchema), productController.createProduct);
adminProductRoutes.patch('/:id', validate(updateProductSchema), productController.updateProduct);
adminProductRoutes.post(
  '/:id/archive',
  validate(productIdParamSchema),
  productController.archiveProduct
);
adminProductRoutes.post(
  '/:id/restore',
  validate(productIdParamSchema),
  productController.restoreProduct
);
adminProductRoutes.get(
  '/:productId/variants',
  validate(productIdNestedParamSchema),
  productController.listProductVariants
);
adminProductRoutes.post(
  '/:productId/variants',
  validate(createVariantSchema),
  productController.addVariant
);

export const adminVariantRoutes = Router();
adminVariantRoutes.use(authenticate, requireAdmin);
adminVariantRoutes.patch(
  '/:variantId',
  validate(updateVariantSchema),
  productController.updateVariant
);
adminVariantRoutes.post(
  '/:variantId/archive',
  validate(variantIdParamSchema),
  productController.archiveVariant
);
adminVariantRoutes.post(
  '/:variantId/restore',
  validate(variantIdParamSchema),
  productController.restoreVariant
);
