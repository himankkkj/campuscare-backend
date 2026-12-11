import { z } from 'zod';
import { alert } from '../services/alert.service.js';

// "Report this" on the app's error page: a crash in someone's browser, sent to the logs and the
// alert channel. No sign-in needed (the page may have broken before sign-in), so it's tightly
// limited and only short, plain fields are kept.
const report = z.object({
  id: z.string().regex(/^err_[\w-]{1,20}$/),
  path: z.string().max(300),
  message: z.string().max(500),
  stack: z.array(z.string().max(300)).max(10).default([]),
});

export function postClientError(req, res) {
  const { id, path, message, stack } = report.parse(req.body);
  console.error(`App error ${id} on ${path}: ${message}\n${stack.join('\n')}`);
  alert(`CampusCare app error ${id} on ${path.split('?')[0]}: ${message}`);
  res.status(204).end();
}
