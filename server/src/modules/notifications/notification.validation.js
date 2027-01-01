import { z } from 'zod';
import mongoose from 'mongoose';
import { NOTIFICATION_EVENT_TYPES, NOTIFICATION_STATUSES } from './notification.model.js';

export const listAdminNotificationsSchema = {
  query: z.object({
    status: z.enum(NOTIFICATION_STATUSES).optional(),
    eventType: z.enum(NOTIFICATION_EVENT_TYPES).optional(),
    orderId: z
      .string()
      .refine((v) => mongoose.isValidObjectId(v), 'Invalid orderId')
      .optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  }),
};
