import { ZodError, z } from 'zod';
import { env } from '../config/env.js';
import { alert } from '../services/alert.service.js';

export function notFound(req, res) {
  res.status(404).json({ error: `Not found: ${req.method} ${req.originalUrl}` });
}

// Express 5 forwards errors thrown in async handlers here automatically.
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  if (err instanceof ZodError) {
    return res.status(400).json({ error: 'Invalid input', details: z.flattenError(err).fieldErrors });
  }
  // Broken JSON body: don't echo the parser's message back.
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
  const status = err.status ?? 500;
  if (status >= 500) {
    console.error(err);
    alert(`CampusCare API error on ${req.method} ${req.baseUrl}${req.path}: ${err.message}`);
  }
  res.status(status).json({
    error: status >= 500 && env.NODE_ENV === 'production' ? 'Something went wrong' : err.message,
  });
}
