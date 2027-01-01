import { Router } from 'express';
import { authenticate } from '../../middleware/auth.js';
import { requireAdmin } from '../../middleware/rbac.js';
import { validate } from '../../middleware/validate.js';
import * as categoryController from './category.controller.js';
import {
  categoryIdParamSchema,
  categorySlugParamSchema,
  createCategorySchema,
  listAdminCategoriesSchema,
  listPublicCategoriesSchema,
  updateCategorySchema,
} from './category.validation.js';

export const publicCategoryRoutes = Router();
publicCategoryRoutes.get(
  '/',
  validate(listPublicCategoriesSchema),
  categoryController.listPublicCategories
);
publicCategoryRoutes.get(
  '/:slug',
  validate(categorySlugParamSchema),
  categoryController.getPublicCategoryBySlug
);

export const adminCategoryRoutes = Router();
adminCategoryRoutes.use(authenticate, requireAdmin);
adminCategoryRoutes.get(
  '/',
  validate(listAdminCategoriesSchema),
  categoryController.listAdminCategories
);
adminCategoryRoutes.get(
  '/:id',
  validate(categoryIdParamSchema),
  categoryController.getAdminCategoryById
);
adminCategoryRoutes.post(
  '/',
  validate(createCategorySchema),
  categoryController.createCategory
);
adminCategoryRoutes.patch(
  '/:id',
  validate(updateCategorySchema),
  categoryController.updateCategory
);
adminCategoryRoutes.delete(
  '/:id',
  validate(categoryIdParamSchema),
  categoryController.deleteCategory
);
