export class ApiError extends Error {
  constructor(
    message,
    {
      status = 0,
      code = 'UNKNOWN_ERROR',
      details = undefined,
      requestId = null,
      isNetworkError = false,
      isAborted = false,
    } = {}
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
    this.isNetworkError = isNetworkError;
    this.isAborted = isAborted;
  }
}

export function getUserFriendlyErrorMessage(
  err,
  fallback = 'Something went wrong. Please try again.'
) {
  if (!err) return fallback;
  if (err instanceof ApiError) {
    if (err.isAborted) return 'Request was cancelled.';
    if (err.isNetworkError) {
      return 'Unable to reach the store API right now. Please check your connection and try again.';
    }
    if (err.status >= 500) {
      return 'The store API encountered a temporary issue. Please try again shortly.';
    }
    return err.message || fallback;
  }
  return err.message || fallback;
}
