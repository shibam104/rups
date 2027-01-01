import { Router } from 'express';
import { authenticate } from '../../middleware/auth.js';
import { requireAdmin } from '../../middleware/rbac.js';
import { validate } from '../../middleware/validate.js';
import * as userController from './user.controller.js';
import {
  customerIdParamSchema,
  listCustomersSchema,
  updateCustomerStatusSchema,
} from './user.validation.js';

const router = Router();

router.use(authenticate, requireAdmin);

router.get('/', validate(listCustomersSchema), userController.listCustomers);
router.get('/:id', validate(customerIdParamSchema), userController.getCustomerById);
router.patch('/:id/status', validate(updateCustomerStatusSchema), userController.updateCustomerStatus);

export default router;
