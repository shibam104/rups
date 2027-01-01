import mongoose from 'mongoose';
import { logger } from '../config/logger.js';
import { Order } from '../modules/orders/order.model.js';
import { Payment } from '../modules/payments/payment.model.js';
import { releaseVariants } from '../modules/inventory/inventory.service.js';

/**
 * Safely expires overdue RESERVED orders in small batches.
 * Each order is claimed conditionally inside its own MongoDB transaction so
 * concurrent workers/replicas can never release the same reservation twice,
 * and COLLECTED orders can never be expired.
 */
export async function expireOverdueReservations({ batchSize = 25, now = new Date() } = {}) {
  const candidates = await Order.find({
    orderStatus: { $ne: 'COLLECTED' },
    reservationStatus: 'RESERVED',
    reservationExpiresAt: { $lte: now },
    paymentStatus: { $in: ['PENDING', 'FAILED'] },
  })
    .select('_id')
    .sort({ reservationExpiresAt: 1 })
    .limit(batchSize)
    .lean();

  let expiredCount = 0;
  let skippedCount = 0;

  for (const candidate of candidates) {
    const dbSession = await mongoose.startSession();
    try {
      await dbSession.withTransaction(async () => {
        const order = await Order.findOneAndUpdate(
          {
            _id: candidate._id,
            orderStatus: { $ne: 'COLLECTED' },
            reservationStatus: 'RESERVED',
            reservationExpiresAt: { $lte: now },
            paymentStatus: { $in: ['PENDING', 'FAILED'] },
          },
          {
            $set: {
              orderStatus: 'EXPIRED',
              paymentStatus: 'VOID',
              reservationStatus: 'EXPIRED',
              cancelledBy: 'SYSTEM',
              cancelledReason: 'RESERVATION_EXPIRED',
            },
          },
          { returnDocument: 'after', session: dbSession }
        ).lean();

        if (!order) {
          skippedCount += 1;
          return;
        }

        await releaseVariants(
          order.items.map((i) => ({ variantId: i.variantId, quantity: i.quantity })),
          {
            orderId: order._id,
            type: 'EXPIRE_RELEASE',
            reason: `RESERVATION_EXPIRED_${order.orderNumber}`,
            performedBy: null,
          },
          dbSession
        );

        await Payment.updateMany(
          { orderId: order._id, status: { $in: ['CREATED', 'PENDING'] } },
          { $set: { status: 'FAILED', failureDescription: 'Reservation expired before payment' } },
          { session: dbSession }
        );

        expiredCount += 1;
      });
    } catch (err) {
      logger.error(
        { orderId: candidate._id.toString(), err: err?.message },
        'Failed to expire overdue order reservation'
      );
      skippedCount += 1;
    } finally {
      await dbSession.endSession();
    }
  }

  return {
    scanned: candidates.length,
    expiredCount,
    skippedCount,
  };
}
