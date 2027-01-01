import { ZodError } from 'zod';
import { AppError } from '../utils/AppError.js';

function hasForbiddenKeys(value) {
  if (!value || typeof value !== 'object') {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some(hasForbiddenKeys);
  }
  for (const key of Object.keys(value)) {
    if (key.startsWith('$') || key.includes('.')) {
      return true;
    }
    if (hasForbiddenKeys(value[key])) {
      return true;
    }
  }
  return false;
}

export function validate(schemas = {}) {
  return (req, _res, next) => {
    try {
      for (const source of ['body', 'params', 'query']) {
        if (hasForbiddenKeys(req[source])) {
          return next(
            new AppError('INVALID_INPUT_KEY', 'Input contains disallowed characters', 400)
          );
        }
        if (schemas[source]) {
          req[source] = schemas[source].parse(req[source]);
        }
      }
      return next();
    } catch (err) {
      if (err instanceof ZodError) {
        const details = err.issues.map((issue) => ({
          field: issue.path.join('.'),
          message: issue.message,
        }));
        return next(new AppError('VALIDATION_ERROR', 'Request validation failed', 422, details));
      }
      return next(err);
    }
  };
}
