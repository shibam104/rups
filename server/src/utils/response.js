export function sendSuccess(res, data, statusCode = 200, extra = {}) {
  const payload = {
    success: true,
    data,
    ...(extra.pagination ? { pagination: extra.pagination } : {}),
    meta: {
      requestId: res.req?.id || null,
      ...(extra.meta || {}),
    },
  };
  return res.status(statusCode).json(payload);
}

export function sendError(res, statusCode, code, message, details = undefined) {
  const error = { code, message };
  if (details !== undefined) {
    error.details = details;
  }
  return res.status(statusCode).json({
    success: false,
    error,
    meta: {
      requestId: res.req?.id || null,
    },
  });
}
