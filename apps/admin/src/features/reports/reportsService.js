import { apiClient } from '../../services/apiClient.js';

/**
 * Admin-only reporting endpoints. Backend enforces `requireAdmin` (Staff gets 403).
 */
export function fetchSummaryReport({ from, to } = {}, { signal } = {}) {
  return apiClient.get('/admin/reports/summary', {
    query: { from, to },
    signal,
  });
}

export function fetchSalesReport({ from, to, groupBy = 'day' } = {}, { signal } = {}) {
  return apiClient.get('/admin/reports/sales', {
    query: { from, to, groupBy },
    signal,
  });
}

export function fetchTopProductsReport(
  { from, to, sortBy = 'revenue', limit = 10 } = {},
  { signal } = {}
) {
  return apiClient.get('/admin/reports/top-products', {
    query: { from, to, sortBy, limit },
    signal,
  });
}

export function fetchPaymentBreakdownReport({ from, to } = {}, { signal } = {}) {
  return apiClient.get('/admin/reports/payment-breakdown', {
    query: { from, to },
    signal,
  });
}

/**
 * Staff+ operational overview using strictly Staff-authorized endpoints only.
 * Never calls `/admin/reports/*`.
 */
export async function fetchStaffOperationalOverview({ signal } = {}) {
  const [lowStockRes, confirmedRes, packingRes, readyRes] = await Promise.all([
    apiClient.get('/admin/inventory/low-stock', { query: { page: 1, limit: 8 }, signal }),
    apiClient.get('/admin/orders', { query: { orderStatus: 'CONFIRMED', page: 1, limit: 1 }, signal }),
    apiClient.get('/admin/orders', { query: { orderStatus: 'PACKING', page: 1, limit: 1 }, signal }),
    apiClient.get('/admin/orders', {
      query: { orderStatus: 'READY_FOR_PICKUP', page: 1, limit: 1 },
      signal,
    }),
  ]);

  const confirmedCount = confirmedRes.pagination?.total ?? 0;
  const packingCount = packingRes.pagination?.total ?? 0;
  const readyForPickupCount = readyRes.pagination?.total ?? 0;

  return {
    pendingPickups: confirmedCount + packingCount + readyForPickupCount,
    confirmedCount,
    packingCount,
    readyForPickupCount,
    lowStockCount: lowStockRes.pagination?.total ?? 0,
    lowStockItems: Array.isArray(lowStockRes.data) ? lowStockRes.data : [],
  };
}
