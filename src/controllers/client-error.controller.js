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

// Line breaks in browser-sent text could fake extra log lines; flatten them.
const oneLine = (text) => text.replace(/[\r\n\u2028\u2029]+/g, ' ');

export function postClientError(req, res) {
  const { id, ...raw } = report.parse(req.body);
  const path = oneLine(raw.path);
  const message = oneLine(raw.message);
  const stack = raw.stack.map(oneLine);
  console.error(`App error ${id} on ${path}: ${message}\n${stack.join('\n')}`);
  alert(`CampusCare app error ${id} on ${path.split('?')[0]}: ${message}`);
  res.status(204).end();
}
