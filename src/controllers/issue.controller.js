import { z } from 'zod';
import { env } from '../config/env.js';
import {
  countOpen,
  addComment,
  addReport,
  countRecentReports,
  createIssue,
  findFeed,
  findComment,
  findIssue,
  findIssueStatus,
  HIDE_AFTER_REPORTS,
  findSimilar,
  issueIsVisible,
  settleFix,
  toggleUpvote,
} from '../models/issue.model.js';

export const DAILY_REPORT_LIMIT = 5;

const feedQuery = z.object({
  sort: z.enum(['hot', 'new', 'top', 'overdue']).default('hot'),
  building: z.coerce.number().int().positive().optional(),
  category: z.coerce.number().int().positive().optional(),
  mine: z.stringbool().default(false),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const optionalText = (max) =>
  z.string().trim().max(max).optional().transform((v) => (v ? v : undefined));

const newIssue = z.object({
  title: z.string().trim().min(3, 'Give the issue a short title (at least 3 characters).').max(120),
  description: optionalText(2000),
  landmark: optionalText(120),
  categoryId: z.number().int().positive(),
  spotId: z.number().int().positive(),
  isAnonymous: z.boolean().default(false),
  photoPath: z.string().max(200).optional(),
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

export async function getSimilar(req, res) {
  const { spot, category } = z
    .object({ spot: z.coerce.number().int().positive(), category: z.coerce.number().int().positive() })
    .parse(req.query);
  res.json(await findSimilar({ userId: req.user.id, spotId: spot, categoryId: category }));
}

export async function postIssue(req, res) {
  if (req.user.banned_at) {
    return res.status(403).json({ error: 'Your account can no longer post issues. Contact an admin if you think this is a mistake.' });
  }
  const body = newIssue.parse(req.body);

  // Photos must be uploaded into the reporter's own folder (storage rules enforce the same).
  if (body.photoPath && !new RegExp(`^${req.user.id}/[a-z0-9-]+\\.(webp|jpe?g|png)$`).test(body.photoPath)) {
    return res.status(400).json({ error: 'That photo upload is not valid. Remove it and add the photo again.' });
  }
  if ((await countRecentReports(req.user.id)) >= DAILY_REPORT_LIMIT) {
    return res.status(429).json({
      error: `You've posted ${DAILY_REPORT_LIMIT} issues in the last 24 hours, which is the daily limit. Upvote existing issues, or post again tomorrow.`,
    });
  }

  try {
    const created = await createIssue({ ...body, reporterId: req.user.id });
    res.status(201).json(created);
  } catch (err) {
    if (err.code === '23503') {
      return res.status(400).json({ error: "That building spot or category doesn't exist. Pick it again from the list." });
    }
    throw err;
  }
}

const issueId = (req) => z.coerce.number().int().positive().parse(req.params.id);

export async function getIssue(req, res) {
  const issue = await findIssue({ id: issueId(req), userId: req.user.id, isAdmin: req.user.role === 'admin' });
  if (!issue) return res.status(404).json({ error: "This issue doesn't exist or has been removed." });
  const { photos, ...rest } = issue;
  res.json({ ...rest, photos: photos.map((p) => ({ kind: p.kind, url: photoUrl(p.path) })) });
}

export async function postComment(req, res) {
  if (req.user.banned_at) {
    return res.status(403).json({ error: 'Your account can no longer comment. Contact an admin if you think this is a mistake.' });
  }
  const { body, parentId } = z
    .object({
      body: z.string().trim().min(1, 'Write a comment first.').max(1000, 'Keep comments under 1000 characters.'),
      parentId: z.number().int().positive().optional(), // replying to this comment
    })
    .parse(req.body);
  const id = issueId(req);
  if (!(await issueIsVisible(id))) return res.status(404).json({ error: "This issue doesn't exist or has been removed." });

  // Replies are one level deep: a reply to a reply joins the same top-level comment.
  let parent = null;
  if (parentId) {
    const target = await findComment(parentId);
    if (!target || target.issue_id !== id) return res.status(400).json({ error: 'That comment is not on this issue.' });
    parent = target.parent_id ?? parentId;
  }
  const comment = await addComment({ issueId: id, userId: req.user.id, body, parentId: parent });
  res.status(201).json({ ...comment, author: req.user.name, is_admin: req.user.role === 'admin' });
}

export async function postReport(req, res) {
  const { reason } = z.object({ reason: z.enum(['spam', 'offensive', 'off_topic', 'duplicate']) }).parse(req.body);
  const id = issueId(req);
  if (!(await issueIsVisible(id))) return res.status(404).json({ error: "This issue doesn't exist or has been removed." });
  const reports = await addReport({ issueId: id, userId: req.user.id, reason });
  res.status(201).json({ reported: true, hidden: reports >= HIDE_AFTER_REPORTS });
}

export async function postUpvote(req, res) {
  const id = z.coerce.number().int().positive().parse(req.params.id);
  if (!(await issueIsVisible(id))) return res.status(404).json({ error: 'Issue not found' });
  res.json(await toggleUpvote(req.user.id, id));
}

// The reporter answers "is it fixed?" once an admin marks the issue fixed.
async function fixAwaitingReporter(req, res) {
  const id = issueId(req);
  const issue = await findIssueStatus(id);
  if (!issue) {
    res.status(404).json({ error: "This issue doesn't exist or has been removed." });
    return null;
  }
  if (issue.reporter_id !== req.user.id) {
    res.status(403).json({ error: 'Only the person who reported this issue can confirm or reopen it.' });
    return null;
  }
  if (issue.status !== 'fixed') {
    res.status(409).json({ error: 'This issue is not waiting for confirmation.' });
    return null;
  }
  return id;
}

export async function postConfirm(req, res) {
  const id = await fixAwaitingReporter(req, res);
  if (!id) return;
  await settleFix({ issueId: id, userId: req.user.id, status: 'closed' });
  res.json({ status: 'closed' });
}

export async function postReopen(req, res) {
  const { note } = z
    .object({ note: z.string().trim().max(1000, 'Keep it under 1000 characters.').optional().transform((n) => n || undefined) })
    .parse(req.body ?? {});
  // The note becomes a comment, so it follows the comment ban.
  if (note && req.user.banned_at) {
    return res.status(403).json({ error: 'Your account can no longer comment. Reopen without a note.' });
  }
  const id = await fixAwaitingReporter(req, res);
  if (!id) return;
  await settleFix({ issueId: id, userId: req.user.id, status: 'reopened', note });
  res.json({ status: 'reopened' });
}
