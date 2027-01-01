import { Order } from '../orders/order.model.js';
import { Payment } from '../payments/payment.model.js';
import { countLowStockVariants } from '../inventory/inventory.service.js';
import {
  REPORT_TIMEZONE,
  formatUtcDate,
  formatUtcMonth,
  resolveUtcDateRange,
} from './report.validation.js';

export const RECOGNIZED_ORDER_STATUSES = Object.freeze([
  'CONFIRMED',
  'PACKING',
  'READY_FOR_PICKUP',
  'COLLECTED',
]);

export const PENDING_PICKUP_STATUSES = Object.freeze([
  'CONFIRMED',
  'PACKING',
  'READY_FOR_PICKUP',
]);

export const CAPTURED_PAYMENT_STATUSES = Object.freeze([
  'CAPTURED',
  'REFUND_PENDING',
  'REFUNDED',
]);

export const OPEN_ORPHAN_REFUND_STATUSES = Object.freeze([
  'PENDING_REVIEW',
  'REQUESTED',
  'PROCESSING',
  'FAILED',
  'UNKNOWN_PENDING_RECONCILIATION',
]);

export const PAYMENT_BREAKDOWN_METHODS = Object.freeze(['RAZORPAY', 'CASH', 'UPI', 'CARD']);

/**
 * Pipeline prefix that selects at most one authoritative accepted captured payment
 * per order within [startUtc, endExclusiveUtc) and joins its parent order.
 * Eliminates double-counting of payment attempts, retries, or orphan payments.
 */
function buildCapturedPaymentsWithOrderStages(startUtc, endExclusiveUtc) {
  return [
    {
      $match: {
        status: { $in: CAPTURED_PAYMENT_STATUSES },
        capturedAt: { $type: 'date', $gte: startUtc, $lt: endExclusiveUtc },
      },
    },
    { $sort: { capturedAt: -1, _id: -1 } },
    {
      $group: {
        _id: '$orderId',
        capturedAt: { $first: '$capturedAt' },
        provider: { $first: '$provider' },
        method: { $first: '$method' },
        paymentRecordStatus: { $first: '$status' },
      },
    },
    {
      $lookup: {
        from: 'orders',
        localField: '_id',
        foreignField: '_id',
        pipeline: [
          {
            $project: {
              totalPaise: 1,
              orderStatus: 1,
              paymentStatus: 1,
              reservationStatus: 1,
              items: 1,
            },
          },
        ],
        as: 'orderDoc',
      },
    },
    { $unwind: '$orderDoc' },
    {
      $match: {
        // Only count orders whose inventory was legitimately committed for sale.
        // Excludes unpaid reservations, cancelled/expired orders, and unallocated late captures.
        'orderDoc.reservationStatus': 'COMMITTED',
      },
    },
  ];
}

function isRecognizedOrderExpr() {
  return {
    $and: [
      { $eq: ['$paymentRecordStatus', 'CAPTURED'] },
      { $eq: ['$orderDoc.paymentStatus', 'PAID'] },
      { $in: ['$orderDoc.orderStatus', RECOGNIZED_ORDER_STATUSES] },
    ],
  };
}

/**
 * Pipeline selecting confirmed full refunds on accepted committed orders
 * whose refundProcessedAt falls inside [startUtc, endExclusiveUtc).
 * Deduplicated per orderId and excludes orphan duplicate payment refunds.
 */
function buildRefundedOrdersStages(startUtc, endExclusiveUtc) {
  return [
    {
      $match: {
        status: 'REFUNDED',
        refundStatus: 'PROCESSED',
        refundProcessedAt: { $type: 'date', $gte: startUtc, $lt: endExclusiveUtc },
      },
    },
    { $sort: { refundProcessedAt: -1, _id: -1 } },
    {
      $group: {
        _id: '$orderId',
        refundProcessedAt: { $first: '$refundProcessedAt' },
      },
    },
    {
      $lookup: {
        from: 'orders',
        localField: '_id',
        foreignField: '_id',
        pipeline: [{ $project: { totalPaise: 1, reservationStatus: 1 } }],
        as: 'orderDoc',
      },
    },
    { $unwind: '$orderDoc' },
    {
      $match: {
        'orderDoc.reservationStatus': 'COMMITTED',
      },
    },
  ];
}

function buildZeroFilledBuckets(startUtc, endExclusiveUtc, groupBy) {
  const buckets = [];
  if (groupBy === 'month') {
    let year = startUtc.getUTCFullYear();
    let month = startUtc.getUTCMonth();
    const endMarker = new Date(endExclusiveUtc.getTime() - 1);
    const endYear = endMarker.getUTCFullYear();
    const endMonth = endMarker.getUTCMonth();

    while (year < endYear || (year === endYear && month <= endMonth)) {
      buckets.push(formatUtcMonth(new Date(Date.UTC(year, month, 1))));
      month += 1;
      if (month > 11) {
        month = 0;
        year += 1;
      }
    }
    return buckets;
  }

  let cursor = startUtc.getTime();
  const limit = endExclusiveUtc.getTime();
  while (cursor < limit) {
    buckets.push(formatUtcDate(new Date(cursor)));
    cursor += 86_400_000;
  }
  return buckets;
}

function formatDateRangeMeta(range) {
  return {
    from: range.from,
    to: range.to,
    timezone: REPORT_TIMEZONE,
  };
}

/**
 * GET /api/v1/admin/reports/summary
 * Combines date-range financial/order KPIs with live point-in-time operational counts.
 * Zero customer PII is returned.
 */
export async function getSummaryReport(query = {}) {
  const range = resolveUtcDateRange(query);
  const { startUtc, endExclusiveUtc } = range;

  const [
    capturedAgg,
    refundedAgg,
    totalOrders,
    pendingPickupAgg,
    needsManualReviewCount,
    refundPendingAgg,
    orphanLiabilityAgg,
    lowStockCount,
  ] = await Promise.all([
    Payment.aggregate([
      ...buildCapturedPaymentsWithOrderStages(startUtc, endExclusiveUtc),
      {
        $group: {
          _id: null,
          grossCapturedPaise: { $sum: '$orderDoc.totalPaise' },
          revenuePaise: {
            $sum: {
              $cond: [isRecognizedOrderExpr(), '$orderDoc.totalPaise', 0],
            },
          },
          paidOrdersCount: {
            $sum: {
              $cond: [isRecognizedOrderExpr(), 1, 0],
            },
          },
        },
      },
    ]),
    Payment.aggregate([
      ...buildRefundedOrdersStages(startUtc, endExclusiveUtc),
      {
        $group: {
          _id: null,
          refundedPaise: { $sum: '$orderDoc.totalPaise' },
          refundedOrdersCount: { $sum: 1 },
        },
      },
    ]),
    Order.countDocuments({
      createdAt: { $gte: startUtc, $lt: endExclusiveUtc },
    }),
    Order.aggregate([
      { $match: { orderStatus: { $in: PENDING_PICKUP_STATUSES } } },
      { $group: { _id: '$orderStatus', count: { $sum: 1 } } },
    ]),
    Order.countDocuments({ needsManualReview: true }),
    Order.aggregate([
      { $match: { paymentStatus: 'REFUND_PENDING' } },
      {
        $group: {
          _id: null,
          refundPendingCount: { $sum: 1 },
          refundPendingPaise: { $sum: '$totalPaise' },
        },
      },
    ]),
    Payment.aggregate([
      { $match: { 'orphanPaymentDetails.0': { $exists: true } } },
      { $unwind: '$orphanPaymentDetails' },
      {
        $match: {
          'orphanPaymentDetails.status': 'captured',
          'orphanPaymentDetails.refundStatus': { $in: OPEN_ORPHAN_REFUND_STATUSES },
        },
      },
      {
        $group: {
          _id: null,
          orphanRefundPendingCount: { $sum: 1 },
          orphanRefundPendingPaise: { $sum: '$orphanPaymentDetails.amountPaise' },
        },
      },
    ]),
    countLowStockVariants(),
  ]);

  const pickupMap = new Map(pendingPickupAgg.map((row) => [row._id, row.count]));
  const confirmed = pickupMap.get('CONFIRMED') || 0;
  const packing = pickupMap.get('PACKING') || 0;
  const readyForPickup = pickupMap.get('READY_FOR_PICKUP') || 0;

  return {
    dateRange: formatDateRangeMeta(range),
    revenuePaise: capturedAgg[0]?.revenuePaise ?? 0,
    grossCapturedPaise: capturedAgg[0]?.grossCapturedPaise ?? 0,
    refundedPaise: refundedAgg[0]?.refundedPaise ?? 0,
    refundedOrdersCount: refundedAgg[0]?.refundedOrdersCount ?? 0,
    totalOrders,
    paidOrdersCount: capturedAgg[0]?.paidOrdersCount ?? 0,
    pendingPickups: confirmed + packing + readyForPickup,
    pendingPickupsBreakdown: {
      confirmed,
      packing,
      readyForPickup,
    },
    lowStockCount,
    needsManualReviewCount,
    refundPendingCount: refundPendingAgg[0]?.refundPendingCount ?? 0,
    refundPendingPaise: refundPendingAgg[0]?.refundPendingPaise ?? 0,
    orphanRefundPendingCount: orphanLiabilityAgg[0]?.orphanRefundPendingCount ?? 0,
    orphanRefundPendingPaise: orphanLiabilityAgg[0]?.orphanRefundPendingPaise ?? 0,
  };
}

/**
 * GET /api/v1/admin/reports/sales
 * Returns zero-filled daily or monthly UTC time-series of recognized revenue,
 * gross captured revenue, confirmed refunds, and paid order volume.
 */
export async function getSalesReport(query = {}) {
  const groupBy = query.groupBy === 'month' ? 'month' : 'day';
  const range = resolveUtcDateRange({ ...query, groupBy });
  const { startUtc, endExclusiveUtc } = range;
  const dateFormat = groupBy === 'month' ? '%Y-%m' : '%Y-%m-%d';

  const [capturedSeries, refundedSeries] = await Promise.all([
    Payment.aggregate([
      ...buildCapturedPaymentsWithOrderStages(startUtc, endExclusiveUtc),
      {
        $group: {
          _id: {
            $dateToString: { format: dateFormat, date: '$capturedAt', timezone: REPORT_TIMEZONE },
          },
          grossCapturedPaise: { $sum: '$orderDoc.totalPaise' },
          revenuePaise: {
            $sum: {
              $cond: [isRecognizedOrderExpr(), '$orderDoc.totalPaise', 0],
            },
          },
          orderCount: {
            $sum: {
              $cond: [isRecognizedOrderExpr(), 1, 0],
            },
          },
        },
      },
    ]),
    Payment.aggregate([
      ...buildRefundedOrdersStages(startUtc, endExclusiveUtc),
      {
        $group: {
          _id: {
            $dateToString: {
              format: dateFormat,
              date: '$refundProcessedAt',
              timezone: REPORT_TIMEZONE,
            },
          },
          refundedPaise: { $sum: '$orderDoc.totalPaise' },
        },
      },
    ]),
  ]);

  const capturedByBucket = new Map(capturedSeries.map((r) => [r._id, r]));
  const refundedByBucket = new Map(refundedSeries.map((r) => [r._id, r.refundedPaise]));
  const bucketKeys = buildZeroFilledBuckets(startUtc, endExclusiveUtc, groupBy);

  let totalRevenuePaise = 0;
  let totalGrossCapturedPaise = 0;
  let totalRefundedPaise = 0;
  let totalOrderCount = 0;

  const series = bucketKeys.map((bucket) => {
    const cap = capturedByBucket.get(bucket);
    const revenuePaise = cap?.revenuePaise ?? 0;
    const grossCapturedPaise = cap?.grossCapturedPaise ?? 0;
    const refundedPaise = refundedByBucket.get(bucket) ?? 0;
    const orderCount = cap?.orderCount ?? 0;

    totalRevenuePaise += revenuePaise;
    totalGrossCapturedPaise += grossCapturedPaise;
    totalRefundedPaise += refundedPaise;
    totalOrderCount += orderCount;

    return {
      bucket,
      revenuePaise,
      grossCapturedPaise,
      refundedPaise,
      orderCount,
    };
  });

  return {
    dateRange: formatDateRangeMeta(range),
    groupBy,
    series,
    totals: {
      revenuePaise: totalRevenuePaise,
      grossCapturedPaise: totalGrossCapturedPaise,
      refundedPaise: totalRefundedPaise,
      orderCount: totalOrderCount,
    },
  };
}

/**
 * GET /api/v1/admin/reports/top-products
 * Aggregates immutable order item snapshots from recognized committed paid orders only.
 * Revenue reflects pre-tax snapshot lineTotalPaise (order-level tax/discount is not split per line item).
 */
export async function getTopProductsReport(query = {}) {
  const limit = query.limit ?? 10;
  const sortBy = query.sortBy === 'quantity' ? 'quantity' : 'revenue';
  const range = resolveUtcDateRange(query);
  const { startUtc, endExclusiveUtc } = range;

  const sortStage =
    sortBy === 'quantity'
      ? { quantitySold: -1, revenuePaise: -1, _id: 1 }
      : { revenuePaise: -1, quantitySold: -1, _id: 1 };

  const rows = await Payment.aggregate([
    ...buildCapturedPaymentsWithOrderStages(startUtc, endExclusiveUtc),
    {
      $match: {
        paymentRecordStatus: 'CAPTURED',
        'orderDoc.paymentStatus': 'PAID',
        'orderDoc.orderStatus': { $in: RECOGNIZED_ORDER_STATUSES },
      },
    },
    { $sort: { capturedAt: 1, _id: 1 } },
    { $unwind: '$orderDoc.items' },
    {
      $group: {
        _id: '$orderDoc.items.productId',
        name: { $last: '$orderDoc.items.name' },
        brandName: { $last: '$orderDoc.items.brandName' },
        categoryName: { $last: '$orderDoc.items.categoryName' },
        imageUrl: { $last: '$orderDoc.items.imageUrl' },
        quantitySold: { $sum: '$orderDoc.items.quantity' },
        revenuePaise: { $sum: '$orderDoc.items.lineTotalPaise' },
        orderIds: { $addToSet: '$_id' },
      },
    },
    {
      $project: {
        _id: 1,
        name: 1,
        brandName: 1,
        categoryName: 1,
        imageUrl: 1,
        quantitySold: 1,
        revenuePaise: 1,
        orderCount: { $size: '$orderIds' },
      },
    },
    { $sort: sortStage },
    { $limit: limit },
  ]);

  return {
    dateRange: formatDateRangeMeta(range),
    sortBy,
    limit,
    revenueBasis: 'PRE_TAX_ITEM_LINE_TOTAL',
    items: rows.map((row) => ({
      productId: row._id.toString(),
      name: row.name,
      brandName: row.brandName,
      categoryName: row.categoryName,
      imageUrl: row.imageUrl ?? null,
      quantitySold: row.quantitySold,
      revenuePaise: row.revenuePaise,
      orderCount: row.orderCount,
    })),
  };
}

/**
 * GET /api/v1/admin/reports/payment-breakdown
 * Breaks down recognized revenue and order count by RAZORPAY, CASH, UPI, and CARD.
 * All provider === 'RAZORPAY' payments bucket into RAZORPAY so online UPI is never
 * mixed with in-store counter UPI.
 */
export async function getPaymentBreakdownReport(query = {}) {
  const range = resolveUtcDateRange(query);
  const { startUtc, endExclusiveUtc } = range;

  const rows = await Payment.aggregate([
    ...buildCapturedPaymentsWithOrderStages(startUtc, endExclusiveUtc),
    {
      $match: {
        paymentRecordStatus: 'CAPTURED',
        'orderDoc.paymentStatus': 'PAID',
        'orderDoc.orderStatus': { $in: RECOGNIZED_ORDER_STATUSES },
      },
    },
    {
      $addFields: {
        reportMethod: {
          $cond: [
            { $eq: ['$provider', 'RAZORPAY'] },
            'RAZORPAY',
            '$method',
          ],
        },
      },
    },
    {
      $match: {
        reportMethod: { $in: PAYMENT_BREAKDOWN_METHODS },
      },
    },
    {
      $group: {
        _id: '$reportMethod',
        revenuePaise: { $sum: '$orderDoc.totalPaise' },
        orderCount: { $sum: 1 },
      },
    },
  ]);

  const byMethod = new Map(rows.map((r) => [r._id, r]));
  const totalRevenuePaise = PAYMENT_BREAKDOWN_METHODS.reduce(
    (sum, method) => sum + (byMethod.get(method)?.revenuePaise ?? 0),
    0
  );
  const totalOrderCount = PAYMENT_BREAKDOWN_METHODS.reduce(
    (sum, method) => sum + (byMethod.get(method)?.orderCount ?? 0),
    0
  );

  const items = PAYMENT_BREAKDOWN_METHODS.map((method) => {
    const row = byMethod.get(method);
    const revenuePaise = row?.revenuePaise ?? 0;
    const orderCount = row?.orderCount ?? 0;
    const shareBps =
      totalRevenuePaise > 0 ? Math.round((revenuePaise / totalRevenuePaise) * 10000) : 0;

    return {
      method,
      revenuePaise,
      orderCount,
      shareBps,
    };
  });

  return {
    dateRange: formatDateRangeMeta(range),
    items,
    totalRevenuePaise,
    totalOrderCount,
  };
}
