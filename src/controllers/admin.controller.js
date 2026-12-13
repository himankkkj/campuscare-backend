import { z } from 'zod';
import { dbInt, dbIntFromText, isDuplicatePhoto, isPhotoPath } from './schemas.js';
import {
  addAfterPhoto,
  addStatusChange,
  clearReports,
  departmentExists,
  findIssueState,
  findPeople,
  findPerson,
  findQueue,
  findUser,
  inviteAdmin,
  mergeIssue,
  removeIssue,
  revokeInvite,
  setBanned,
  setDepartment,
  setRole,
} from '../models/admin.model.js';

const idParam = (req) => dbIntFromText().parse(req.params.id);
const notFound = (res) => res.status(404).json({ error: "This issue doesn't exist or has been removed." });
const FINAL = ['closed', 'removed'];

// An issue an admin can still act on: exists, not merged, not closed or removed.
async function activeIssue(req, res) {
  const issue = await findIssueState(idParam(req));
  if (!issue || issue.merged_into || issue.status === 'removed') {
    notFound(res);
    return null;
  }
  return issue;
}

export async function getQueue(req, res) {
  const { filter } = z
    .object({ filter: z.enum(['all', 'open', 'unassigned', 'overdue', 'flagged', 'fixed']).default('open') })
    .parse(req.query);
  res.json(await findQueue(filter));
}

const change = z
  .object({
    departmentId: dbInt().nullable().optional(),
    status: z.enum(['assigned', 'in_progress', 'fixed']).optional(),
  })
  .refine((b) => b.departmentId !== undefined || b.status, 'Send a department or a status.');

// Assign a department and/or move the status along; every status change goes on the timeline.
// Returns { result } or { status, error } so single and bulk edits share the same rules.
async function applyChange(issue, body, adminId) {
  if (FINAL.includes(issue.status)) return { status: 409, error: 'This issue is already closed.' };
  const department = body.departmentId !== undefined ? body.departmentId : issue.department_id;
  // Giving an unassigned issue a department assigns it, unless a later status was chosen.
  const status = body.status ?? (body.departmentId && ['open', 'reopened'].includes(issue.status) ? 'assigned' : undefined);
  if (status && status !== 'fixed' && !department) {
    return { status: 400, error: 'Pick a department before assigning the issue.' };
  }
  if (body.departmentId !== undefined) await setDepartment(issue.id, body.departmentId);
  if (status && status !== issue.status) await addStatusChange(issue.id, status, adminId);
  return { result: { id: issue.id, status: status ?? issue.status, department_id: department } };
}

export async function patchIssue(req, res) {
  const body = change.parse(req.body);
  const issue = await activeIssue(req, res);
  if (!issue) return;
  if (body.departmentId && !(await departmentExists(body.departmentId))) {
    return res.status(400).json({ error: "That department doesn't exist." });
  }
  const { result, status, error } = await applyChange(issue, body, req.user.id);
  if (error) return res.status(status).json({ error });
  res.json(result);
}

// Same change for many issues. Each is checked on its own; the ones that can't change are
// reported back instead of failing the whole batch.
export async function postBulk(req, res) {
  const { ids, ...body } = change
    .and(z.object({ ids: z.array(dbInt()).min(1).max(100) }))
    .parse(req.body);
  if (body.departmentId && !(await departmentExists(body.departmentId))) {
    return res.status(400).json({ error: "That department doesn't exist." });
  }
  const updated = [];
  const skipped = [];
  for (const id of new Set(ids)) {
    const issue = await findIssueState(id);
    if (!issue || issue.merged_into || issue.status === 'removed') {
      skipped.push({ id, error: "This issue doesn't exist or has been removed." });
      continue;
    }
    const { result, error } = await applyChange(issue, body, req.user.id);
    if (error) skipped.push({ id, error });
    else updated.push(result);
  }
  res.json({ updated, skipped });
}

export async function postMerge(req, res) {
  const { intoId } = z.object({ intoId: dbInt() }).parse(req.body);
  const issue = await activeIssue(req, res);
  if (!issue) return;
  if (intoId === issue.id) return res.status(400).json({ error: "An issue can't be merged into itself." });
  const target = await findIssueState(intoId);
  if (!target || target.merged_into || FINAL.includes(target.status)) {
    return res.status(400).json({ error: 'Merge into an issue that is still open.' });
  }
  await mergeIssue(issue.id, intoId, req.user.id);
  res.json({ merged: true, into: intoId });
}

export async function postAfterPhoto(req, res) {
  const { path } = z.object({ path: z.string().max(200) }).parse(req.body);
  if (!isPhotoPath(path)) {
    return res.status(400).json({ error: 'That photo upload is not valid. Add the photo again.' });
  }
  const issue = await activeIssue(req, res);
  if (!issue) return;
  try {
    await addAfterPhoto(issue.id, path);
  } catch (err) {
    if (isDuplicatePhoto(err)) return res.status(400).json({ error: 'That photo is already on another report. Add the photo again.' });
    throw err;
  }
  res.status(201).json({ added: true });
}

export async function postDismissFlags(req, res) {
  const issue = await activeIssue(req, res);
  if (!issue) return;
  await clearReports(issue.id);
  res.json({ dismissed: true });
}

export async function postRemove(req, res) {
  const issue = await activeIssue(req, res);
  if (!issue) return;
  const { strikes, banned } = await removeIssue(issue.id, req.user.id, issue.reporter_id);
  res.json({ removed: true, reporter: { strikes, banned } });
}

export async function getPeople(req, res) {
  res.json(await findPeople());
}

export async function getPerson(req, res) {
  const person = await findPerson(z.guid().parse(req.params.id));
  if (!person) return res.status(404).json({ error: 'User not found.' });
  res.json(person);
}

// Invite one or more admins by email. Existing accounts are promoted straight away.
export async function postInvites(req, res) {
  const { emails } = z
    .object({ emails: z.array(z.email().max(254).transform((e) => e.toLowerCase())).min(1).max(20) })
    .parse(req.body);
  const result = { promoted: [], invited: [], already: [] };
  for (const email of new Set(emails)) result[await inviteAdmin(email, req.user.id)].push(email);
  res.status(201).json(result);
}

export async function deleteInvite(req, res) {
  const email = z.email().parse(req.params.email.toLowerCase());
  if (!(await revokeInvite(email))) return res.status(404).json({ error: 'That invite was already used or removed.' });
  res.json({ revoked: true });
}

// Give or take away admin access. Nobody can change their own role, so an admin always remains.
export async function postRole(req, res) {
  const { role } = z.object({ role: z.enum(['student', 'admin']) }).parse(req.body);
  const id = z.guid().parse(req.params.id);
  if (id === req.user.id) return res.status(400).json({ error: "You can't change your own role." });
  const user = await findUser(id);
  if (!user) return res.status(404).json({ error: 'User not found.' });
  res.json(await setRole(id, role));
}

export async function postBan(req, res) {
  const { banned } = z.object({ banned: z.boolean() }).parse(req.body);
  const id = z.guid().parse(req.params.id);
  const user = await findUser(id);
  if (!user) return res.status(404).json({ error: 'User not found.' });
  if (user.role === 'admin') return res.status(400).json({ error: "Admins can't be banned." });
  res.json(await setBanned(id, banned));
}
