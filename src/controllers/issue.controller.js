import { z } from 'zod';
import { env } from '../config/env.js';
import { countOpen, findFeed, issueIsVisible, toggleUpvote } from '../models/issue.model.js';

const feedQuery = z.object({
  sort: z.enum(['hot', 'new', 'top', 'overdue']).default('hot'),
  building: z.coerce.number().int().positive().optional(),
  category: z.coerce.number().int().positive().optional(),
  mine: z.stringbool().default(false),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const photoUrl = (path) => (path ? `${env.SUPABASE_URL}/storage/v1/object/public/issue-photos/${path}` : null);

export async function getFeed(req, res) {
  const q = feedQuery.parse(req.query);
  const rows = await findFeed({
    userId: req.user.id,
    isAdmin: req.user.role === 'admin',
    sort: q.sort,
    buildingId: q.building,
    categoryId: q.category,
    mine: q.mine,
    limit: q.limit,
  });
  res.json(rows.map(({ photo_path, ...issue }) => ({ ...issue, photo_url: photoUrl(photo_path) })));
}

export async function getCounts(req, res) {
  res.json(await countOpen());
}

export async function postUpvote(req, res) {
  const id = z.coerce.number().int().positive().parse(req.params.id);
  if (!(await issueIsVisible(id))) return res.status(404).json({ error: 'Issue not found' });
  res.json(await toggleUpvote(req.user.id, id));
}
