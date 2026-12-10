import { z } from 'zod';
import {
  addAfterPhoto,
  addStatusChange,
  clearReports,
  departmentExists,
  findIssueState,
  findQueue,
  findUser,
  mergeIssue,
  removeIssue,
  setBanned,
  setDepartment,
} from '../models/admin.model.js';

const idParam = (req) => z.coerce.number().int().positive().parse(req.params.id);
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
    .object({ filter: z.enum(['open', 'unassigned', 'overdue', 'flagged', 'fixed']).default('open') })
    .parse(req.query);
  res.json(await findQueue(filter));
}

// Assign a department and/or move the status along. Every status change goes on the timeline.
export async function patchIssue(req, res) {
  const body = z
    .object({
      departmentId: z.number().int().positive().nullable().optional(),
      status: z.enum(['assigned', 'in_progress', 'fixed']).optional(),
    })
    .refine((b) => b.departmentId !== undefined || b.status, 'Send a department or a status.')
    .parse(req.body);

  const issue = await activeIssue(req, res);
  if (!issue) return;
  if (FINAL.includes(issue.status)) return res.status(409).json({ error: 'This issue is already closed.' });

  if (body.departmentId && !(await departmentExists(body.departmentId))) {
    return res.status(400).json({ error: "That department doesn't exist." });
  }
  const department = body.departmentId !== undefined ? body.departmentId : issue.department_id;
  // Giving an unassigned issue a department assigns it, unless a later status was chosen.
  const status = body.status ?? (body.departmentId && ['open', 'reopened'].includes(issue.status) ? 'assigned' : undefined);
  if (status && status !== 'fixed' && !department) {
    return res.status(400).json({ error: 'Pick a department before assigning the issue.' });
  }

  if (body.departmentId !== undefined) await setDepartment(issue.id, body.departmentId);
  if (status && status !== issue.status) await addStatusChange(issue.id, status, req.user.id);
  res.json({ id: issue.id, status: status ?? issue.status, department_id: department });
}

export async function postMerge(req, res) {
  const { intoId } = z.object({ intoId: z.number().int().positive() }).parse(req.body);
  const issue = await activeIssue(req, res);
  if (!issue) return;
  if (intoId === issue.id) return res.status(400).json({ error: "An issue can't be merged into itself." });
  const target = await findIssueState(intoId);
  if (!target || target.merged_into || FINAL.includes(target.status)) {
    return res.status(400).json({ error: 'Merge into an issue that is still open.' });
  }
  await mergeIssue(issue.id, intoId);
  res.json({ merged: true, into: intoId });
}

export async function postAfterPhoto(req, res) {
  const { path } = z.object({ path: z.string().max(200) }).parse(req.body);
  if (!new RegExp(`^${req.user.id}/[a-z0-9-]+\\.(webp|jpe?g|png)$`).test(path)) {
    return res.status(400).json({ error: 'That photo upload is not valid. Add the photo again.' });
  }
  const issue = await activeIssue(req, res);
  if (!issue) return;
  await addAfterPhoto(issue.id, path);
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

export async function postBan(req, res) {
  const { banned } = z.object({ banned: z.boolean() }).parse(req.body);
  const id = z.guid().parse(req.params.id);
  const user = await findUser(id);
  if (!user) return res.status(404).json({ error: 'User not found.' });
  if (user.role === 'admin') return res.status(400).json({ error: "Admins can't be banned." });
  res.json(await setBanned(id, banned));
}
