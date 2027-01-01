import { Router } from 'express';
import { authenticate } from '../../middleware/auth.js';
import { requireAdmin } from '../../middleware/rbac.js';
import { validate } from '../../middleware/validate.js';
import * as settingsController from './settings.controller.js';
import { updateSettingsSchema } from './settings.validation.js';

const router = Router();

router.use(authenticate, requireAdmin);

router.get('/', settingsController.getSettings);
router.patch('/', validate(updateSettingsSchema), settingsController.updateSettings);

export default router;
