import { getEnv } from '../../config/env.js';
import { StoreSetting } from './storeSetting.model.js';

export async function ensureDefaultSettings() {
  const env = getEnv();
  return StoreSetting.findOneAndUpdate(
    { _id: 'default' },
    {
      $setOnInsert: {
        _id: 'default',
        onlineReservationTtlMinutes: env.ONLINE_RESERVATION_TTL_MINUTES,
        pickupReservationTtlHours: env.PICKUP_RESERVATION_TTL_HOURS,
        taxMode: 'NONE',
        taxLabel: 'Tax',
        defaultTaxRateBps: 0,
        maxActiveGuestPickupOrders: env.MAX_ACTIVE_GUEST_PICKUP_ORDERS,
        maxActiveCustomerPickupOrders: env.MAX_ACTIVE_CUSTOMER_PICKUP_ORDERS,
      },
    },
    { upsert: true, returnDocument: 'after' }
  ).lean();
}

export async function getSettings() {
  const env = getEnv();
  const doc = await StoreSetting.findById('default').lean();
  if (!doc) {
    return ensureDefaultSettings();
  }
  return {
    ...doc,
    maxActiveCustomerPickupOrders:
      doc.maxActiveCustomerPickupOrders ?? env.MAX_ACTIVE_CUSTOMER_PICKUP_ORDERS,
  };
}

export async function updateSettings(updates, adminUserId) {
  await ensureDefaultSettings();
  return StoreSetting.findByIdAndUpdate(
    'default',
    {
      $set: {
        ...updates,
        updatedBy: adminUserId,
      },
    },
    { returnDocument: 'after', runValidators: true }
  ).lean();
}
