import { sendError } from '../utils/response.js';

export function notFound(req, res) {
  return sendError(
    res,
    404,
    'NOT_FOUND',
    `Route ${req.method} ${req.originalUrl} not found`
  );
}
