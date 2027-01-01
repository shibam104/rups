import { z } from 'zod';

const phoneSchema = z
  .string()
  .trim()
  .regex(/^\+?[0-9]{10,15}$/, 'Phone number must be 10 to 15 digits (optional leading +)')
  .optional();

export const registerSchema = {
  body: z
    .object({
      name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
      email: z.string().trim().toLowerCase().email('Valid email is required').max(160),
      phone: phoneSchema,
      password: z.string().min(8, 'Password must be at least 8 characters').max(128),
    })
    .strict(),
};

export const loginSchema = {
  body: z
    .object({
      email: z.string().trim().toLowerCase().email('Valid email is required').max(160),
      password: z.string().min(1, 'Password is required').max(128),
    })
    .strict(),
};

export const updateProfileSchema = {
  body: z
    .object({
      name: z.string().trim().min(2).max(100).optional(),
      phone: phoneSchema.nullable(),
    })
    .strict()
    .refine((data) => Object.keys(data).length > 0, {
      message: 'At least one profile field must be provided',
    }),
};

export const changePasswordSchema = {
  body: z
    .object({
      currentPassword: z.string().min(1, 'Current password is required').max(128),
      newPassword: z.string().min(8, 'New password must be at least 8 characters').max(128),
    })
    .strict(),
};
