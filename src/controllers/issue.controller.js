import { z } from 'zod';
import { dbInt, dbIntFromText, isDuplicatePhoto, isPhotoPath } from './schemas.js';
import { env } from '../config/env.js';
import { alert } from '../services/alert.service.js';
import {
  countOpen,
  addComment,
  addReport,
  createIssue,
  findFeed,
  findIssue,
  findIssueStatus,
  FLAGS_FOR_REVIEW,
  findSimilar,
  issueIsVisible,
  settleFix,
  toggleUpvote,
} from '../models/issue.model.js';

export const DAILY_REPORT_LIMIT = 5;
// A banned account keeps read access but can't create or influence content (post, comment, vote, flag).
const SUSPENDED = 'Your account is suspended, so it can only read. Contact an admin if you think this is a mistake.';

const feedQuery = z.object({
  sort: z.enum(['hot', 'new', 'top', 'overdue']).default('hot'),
  building: dbIntFromText().optional(),
  category: dbIntFromText().optional(),
  mine: z.stringbool().default(false),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});

const optionalText = (max) =>
  z.string().trim().max(max).optional().transform((v) => (v ? v : undefined));

const newIssue = z.object({
  title: z.string().trim().min(3, 'Give the issue a short title (at least 3 characters).').max(120),
  description: optionalText(2000),
  landmark: optionalText(120),
  categoryId: dbInt(),
  spotId: dbInt(),
  isAnonymous: z.boolean().default(false),
  photoPath: z.string().max(200).optional(),
});

const photoUrl = (path) => (path ? `${env.SUPABASE_URL}/storage/v1/object/public/issue-photos/${path}` : null);
// The small copy the feed shows, uploaded next to each WebP photo (see frontend photo.js).
const thumbUrl = (path) => (path ? photoUrl(path.replace(/\.webp$/, '-thumb.webp')) : null);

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
    offset: q.offset,
  });
  res.json(rows.map(({ photo_path, ...issue }) => ({ ...issue, photo_url: photoUrl(photo_path), photo_thumb_url: thumbUrl(photo_path) })));
}

export async function getCounts(req, res) {
  res.json(await countOpen());
}

export async function getSimilar(req, res) {
  const { spot, category } = z
    .object({ spot: dbIntFromText(), category: dbIntFromText() })
    .parse(req.query);
  res.json(await findSimilar({ userId: req.user.id, spotId: spot, categoryId: category }));
}

export async function postIssue(req, res) {
  if (req.user.banned_at) {
    return res.status(403).json({ error: 'Your account can no longer post issues. Contact an admin if you think this is a mistake.' });
  }
  const body = newIssue.parse(req.body);

  // The path must have the shape the client uploads (random folder, random file). It no longer
  // encodes the reporter, so the public photo URL can't reveal who posted an anonymous issue.
  if (body.photoPath && !isPhotoPath(body.photoPath)) {
    return res.status(400).json({ error: 'That photo upload is not valid. Remove it and add the photo again.' });
  }
  // Students only: admins are invited and accountable, and log complaints that come in by phone or in person.
  const dailyLimit = req.user.role === 'admin' ? null : DAILY_REPORT_LIMIT;
  let created;
  try {
    created = await createIssue({ ...body, reporterId: req.user.id, dailyLimit });
  } catch (err) {
    if (isDuplicatePhoto(err)) return res.status(400).json({ error: 'That photo is already on another report. Add the photo again.' });
    throw err;
  }
  if (created?.limited) {
    return res.status(429).json({
      error: `You've posted ${DAILY_REPORT_LIMIT} issues in the last 24 hours, which is the daily limit. Upvote existing issues, or post again tomorrow.`,
    });
  }
  // No row: the spot, its building or the category doesn't exist or was archived by an admin.
  if (!created) return res.status(400).json({ error: "That building spot or category isn't available any more. Pick it again from the list." });
  res.status(201).json(created);
}

const issueId = (req) => dbIntFromText().parse(req.params.id);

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
  const { body } = z
    .object({ body: z.string().trim().min(1, 'Write a comment first.').max(1000, 'Keep comments under 1000 characters.') })
    .parse(req.body);
  const id = issueId(req);
  if (!(await issueIsVisible(id))) return res.status(404).json({ error: "This issue doesn't exist or has been removed." });
  const comment = await addComment({ issueId: id, userId: req.user.id, body });
  res.status(201).json({ ...comment, author: req.user.name, is_admin: req.user.role === 'admin' });
}

export async function postReport(req, res) {
  if (req.user.banned_at) return res.status(403).json({ error: SUSPENDED });
  const { reason } = z.object({ reason: z.enum(['spam', 'offensive', 'off_topic', 'duplicate']) }).parse(req.body);
  const id = issueId(req);
  if (!(await issueIsVisible(id))) return res.status(404).json({ error: "This issue doesn't exist or has been removed." });
  const reports = await addReport({ issueId: id, userId: req.user.id, reason });
  // Don't hide the post (a few students shouldn't be able to bury a real complaint); alert admins to
  // review it instead. Fire once, the moment it crosses the threshold.
  if (reports === FLAGS_FOR_REVIEW) {
    alert(`CampusCare: issue CC-${String(id).padStart(4, '0')} has ${reports} reports and needs review.`);
  }
  res.status(201).json({ reported: true });
}

export async function postUpvote(req, res) {
  if (req.user.banned_at) return res.status(403).json({ error: SUSPENDED });
  const id = dbIntFromText().parse(req.params.id);
  if (!(await issueIsVisible(id))) return res.status(404).json({ error: 'Issue not found' });
  const result = await toggleUpvote(req.user.id, id);
  if (result.self) return res.status(403).json({ error: "You can't upvote your own report." });
  res.json(result);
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
