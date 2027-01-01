import { Router } from 'express';
import { authenticate } from '../../middleware/auth.js';
import { requireCustomer } from '../../middleware/rbac.js';
import { validate } from '../../middleware/validate.js';
import * as cartController from './cart.controller.js';
import {
  addCartItemSchema,
  mergeCartSchema,
  updateCartItemSchema,
  variantIdParamSchema,
} from './cart.validation.js';

export const cartRoutes = Router();

cartRoutes.use(authenticate, requireCustomer);

cartRoutes.get('/', cartController.getCart);
cartRoutes.post('/items', validate(addCartItemSchema), cartController.addCartItem);
cartRoutes.post('/merge', validate(mergeCartSchema), cartController.mergeCart);
cartRoutes.patch('/items/:variantId', validate(updateCartItemSchema), cartController.updateCartItem);
cartRoutes.delete('/items/:variantId', validate(variantIdParamSchema), cartController.removeCartItem);
cartRoutes.delete('/', cartController.clearCart);
