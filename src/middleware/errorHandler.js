export class AppError extends Error {
  constructor(statusCode, message, details = undefined) {
    super(message);
    this.statusCode = statusCode;
    this.details = details;
    this.isOperational = true;
    Error.captureStackTrace?.(this, this.constructor);
  }
}

export const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

export function notFoundHandler(req, _res, next) {
  next(new AppError(404, `Route not found: ${req.method} ${req.originalUrl}`));
}

export function errorHandler(err, _req, res, _next) {
  if (err?.code === 11000) {
    const field = Object.keys(err.keyPattern || {})[0] || 'field';
    return res.status(409).json({
      success: false,
      message: `A record with that ${field} already exists.`,
    });
  }

  if (err?.name === 'SyntaxError' && err?.status === 400) {
    return res.status(400).json({
      success: false,
      message: 'Invalid JSON payload.',
    });
  }

  const statusCode = err?.statusCode || 500;
  const message =
    statusCode >= 500 && process.env.NODE_ENV === 'production'
      ? statusCode === 503
        ? 'Service temporarily unavailable.'
        : 'Internal server error.'
      : err?.message || 'An unexpected error occurred.';

  if (statusCode >= 500) {
    console.error('[error]', err);
  }

  return res.status(statusCode).json({
    success: false,
    message,
    ...(err?.details ? { details: err.details } : {}),
  });
}

export function sendSuccess(res, data, message = 'Success', statusCode = 200, meta = undefined) {
  const payload = { success: true, message, data };
  if (meta) payload.meta = meta;
  return res.status(statusCode).json(payload);
}
