import { z } from 'zod';
import { TAX_MODES } from './storeSetting.model.js';

export const updateSettingsSchema = {
  body: z
    .object({
      onlineReservationTtlMinutes: z.number().int().min(5).max(120).optional(),
      pickupReservationTtlHours: z.number().int().min(1).max(168).optional(),
      taxMode: z.enum(TAX_MODES).optional(),
      taxLabel: z.string().trim().min(1).max(40).optional(),
      defaultTaxRateBps: z.number().int().min(0).max(10000).optional(),
      maxActiveGuestPickupOrders: z.number().int().min(1).max(20).optional(),
      maxActiveCustomerPickupOrders: z.number().int().min(1).max(20).optional(),
    })
    .strict()
    .refine((data) => Object.keys(data).length > 0, {
      message: 'At least one setting field must be provided',
    }),
};
