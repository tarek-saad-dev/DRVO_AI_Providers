import multer from 'multer';

export function notFoundHandler(req, res) {
  res.status(404).json({
    ok: false,
    error: `Route not found: ${req.method} ${req.originalUrl}`
  });
}

export function errorHandler(err, _req, res, _next) {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({
      ok: false,
      error: `Upload error: ${err.message}`
    });
  }

  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({
      ok: false,
      error: 'Invalid JSON request body.'
    });
  }

  const statusCode = err?.statusCode || 500;
  return res.status(statusCode).json({
    ok: false,
    error: err?.message || 'Internal server error.'
  });
}
