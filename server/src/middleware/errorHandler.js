import { ZodError } from 'zod';
import { logger } from '../config/logger.js';
import { sendError } from '../utils/response.js';

export function errorHandler(err, req, res, _next) {
  if (res.headersSent) {
    return;
  }

  // Operational AppError
  if (err?.isOperational) {
    return sendError(res, err.statusCode, err.code, err.message, err.details);
  }

  // Malformed JSON body from express.json()
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return sendError(res, 400, 'INVALID_JSON', 'Malformed JSON request body');
  }

  // Payload too large
  if (err?.type === 'entity.too.large') {
    return sendError(res, 413, 'PAYLOAD_TOO_LARGE', 'Request payload exceeds size limit');
  }

  // Zod validation error (if thrown outside validate middleware)
  if (err instanceof ZodError) {
    const details = err.issues.map((issue) => ({
      field: issue.path.join('.'),
      message: issue.message,
    }));
    return sendError(res, 422, 'VALIDATION_ERROR', 'Request validation failed', details);
  }

  // Mongoose invalid ObjectId
  if (err?.name === 'CastError' && err.kind === 'ObjectId') {
    return sendError(res, 400, 'INVALID_ID', `Invalid identifier for field "${err.path}"`);
  }

  // Mongoose schema validation error
  if (err?.name === 'ValidationError' && err.errors) {
    const details = Object.values(err.errors).map((e) => ({
      field: e.path,
      message: e.message,
    }));
    return sendError(res, 422, 'VALIDATION_ERROR', 'Database validation failed', details);
  }

  // MongoDB duplicate key error
  if (err?.code === 11000) {
    const fields = Object.keys(err.keyPattern || {});
    return sendError(
      res,
      409,
      'DUPLICATE_RESOURCE',
      fields.length > 0
        ? `A resource with this ${fields.join(', ')} already exists`
        : 'Duplicate resource conflict'
    );
  }

  // JWT errors
  if (err?.name === 'TokenExpiredError') {
    return sendError(res, 401, 'TOKEN_EXPIRED', 'Access token has expired');
  }
  if (err?.name === 'JsonWebTokenError') {
    return sendError(res, 401, 'INVALID_TOKEN', 'Invalid access token');
  }

  // CORS rejection
  if (err?.code === 'CORS_ORIGIN_DENIED') {
    return sendError(res, 403, 'CORS_ORIGIN_DENIED', 'Origin is not allowed');
  }

  // Unexpected server error — never leak internals in production
  logger.error(
    {
      requestId: req.id,
      method: req.method,
      path: req.originalUrl,
      err: {
        name: err?.name,
        message: err?.message,
        stack: err?.stack,
      },
    },
    'Unhandled server error'
  );

  const suppressDetails =
    process.env.NODE_ENV === 'production' || process.env.NODE_ENV === 'staging';
  return sendError(
    res,
    500,
    'INTERNAL_SERVER_ERROR',
    suppressDetails
      ? 'An unexpected error occurred'
      : err?.message || 'An unexpected error occurred'
  );
}
