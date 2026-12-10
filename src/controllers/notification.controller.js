import { z } from 'zod';
import { findNotifications, markRead } from '../models/notification.model.js';

export async function getNotifications(req, res) {
  res.json(await findNotifications(req.user.id));
}

// { ids: [..] } marks those read; an empty body marks everything read.
export async function postRead(req, res) {
  const { ids } = z.object({ ids: z.array(z.number().int().positive()).max(100).optional() }).parse(req.body ?? {});
  await markRead(req.user.id, ids);
  res.json({ read: true });
}
