import { asyncHandler } from '../../utils/asyncHandler.js';
import { sendSuccess } from '../../utils/response.js';
import * as reportService from './report.service.js';

export const getSummary = asyncHandler(async (req, res) => {
  const data = await reportService.getSummaryReport(req.query);
  return sendSuccess(res, data);
});

export const getSales = asyncHandler(async (req, res) => {
  const data = await reportService.getSalesReport(req.query);
  return sendSuccess(res, data);
});

export const getTopProducts = asyncHandler(async (req, res) => {
  const data = await reportService.getTopProductsReport(req.query);
  return sendSuccess(res, data);
});

export const getPaymentBreakdown = asyncHandler(async (req, res) => {
  const data = await reportService.getPaymentBreakdownReport(req.query);
  return sendSuccess(res, data);
});
