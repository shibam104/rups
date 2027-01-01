import { Router } from 'express';
import { authenticate } from '../../middleware/auth.js';
import { requireAdmin } from '../../middleware/rbac.js';
import { validate } from '../../middleware/validate.js';
import * as brandController from './brand.controller.js';
import {
  brandIdParamSchema,
  brandSlugParamSchema,
  createBrandSchema,
  listAdminBrandsSchema,
  listPublicBrandsSchema,
  updateBrandSchema,
} from './brand.validation.js';

export const publicBrandRoutes = Router();
publicBrandRoutes.get('/', validate(listPublicBrandsSchema), brandController.listPublicBrands);
publicBrandRoutes.get('/:slug', validate(brandSlugParamSchema), brandController.getPublicBrandBySlug);

export const adminBrandRoutes = Router();
adminBrandRoutes.use(authenticate, requireAdmin);
adminBrandRoutes.get('/', validate(listAdminBrandsSchema), brandController.listAdminBrands);
adminBrandRoutes.get('/:id', validate(brandIdParamSchema), brandController.getAdminBrandById);
adminBrandRoutes.post('/', validate(createBrandSchema), brandController.createBrand);
adminBrandRoutes.patch('/:id', validate(updateBrandSchema), brandController.updateBrand);
adminBrandRoutes.delete('/:id', validate(brandIdParamSchema), brandController.deleteBrand);
