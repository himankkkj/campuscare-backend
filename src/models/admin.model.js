import { pool } from '../config/database.js';

export const STRIKES_TO_BAN = 3;

// Tabs of the priority queue. admin_queue already excludes closed, removed and merged issues.
const FILTERS = {
  open: "q.status <> 'fixed'",
  unassigned: "q.department_id is null and q.status <> 'fixed'",
  overdue: 'q.is_overdue',
  flagged: 'q.report_count > 0',
  fixed: "q.status = 'fixed'",
};

export async function findQueue(filter) {
  const [items, counts, stats] = await Promise.all([
    pool.query(
      `select q.id, q.code, q.title, q.created_at, q.status, q.upvotes::int, q.is_overdue, q.priority::int,
              q.report_count::int, q.is_anonymous,
              c.name as category, c.severity, b.name as building, sp.floor, sp.name as spot,
              q.department_id, d.name as department,
              q.reporter_id, u.name as reporter, coalesce(st.strikes, 0)::int as reporter_strikes,
              u.banned_at is not null as reporter_banned
       from admin_queue q
       join categories c on c.id = q.category_id
       join spots sp on sp.id = q.spot_id
       join buildings b on b.id = sp.building_id
       join users u on u.id = q.reporter_id
       left join departments d on d.id = q.department_id
       left join user_strikes st on st.user_id = q.reporter_id
       where ${filter === 'all' ? 'true' : FILTERS[filter]}
       order by q.priority desc, q.created_at asc`,
    ),
    pool.query(
      `select ${Object.entries(FILTERS)
        .map(([name, where]) => `count(*) filter (where ${where})::int as ${name}`)
        .join(', ')}
       from admin_queue q`,
    ),
    // Headline numbers: how old the oldest unfixed issue is, and how long fixes took lately.
    pool.query(
      `select (select floor(extract(epoch from now() - min(created_at)) / 86400)::int
                 from admin_queue where status <> 'fixed')                        as oldest_open_days,
              (select round(extract(epoch from avg(fixed_at - created_at)) / 3600)::int
                 from issue_summary
                where merged_into is null and fixed_at > now() - interval '30 days') as avg_fix_hours`,
    ),
  ]);
  return { items: items.rows, counts: counts.rows[0], stats: stats.rows[0] };
}

// Everyone with an account, plus invites not used yet. Strikes and posts are derived.
export async function findPeople() {
  const [people, invites] = await Promise.all([
    pool.query(
      `select u.id, u.email, u.name, u.role, u.banned_at is not null as banned,
              coalesce(st.strikes, 0)::int as strikes,
              (select count(*)::int from issues i where i.reporter_id = u.id) as posts,
              (select max(i.created_at) from issues i where i.reporter_id = u.id) as last_post_at
       from users u
       left join user_strikes st on st.user_id = u.id
       order by u.role = 'admin' desc, u.name`,
    ),
    pool.query(
      `select a.email, a.invited_at, inviter.name as invited_by from admin_invites a
       left join users inviter on inviter.id = a.invited_by
       where not exists (select 1 from users u where u.email = a.email)
       order by a.invited_at desc`,
    ),
  ]);
  return { people: people.rows, invites: invites.rows };
}

// One person for the details drawer: the same numbers as the list, when they were banned,
// and their latest posts (removed ones included, so an admin sees why strikes were given).
export async function findPerson(id) {
  const [person, posts] = await Promise.all([
    pool.query(
      `select u.id, u.email, u.name, u.role, u.banned_at,
              coalesce(st.strikes, 0)::int as strikes,
              (select count(*)::int from issues i where i.reporter_id = u.id) as posts
       from users u left join user_strikes st on st.user_id = u.id
       where u.id = $1`,
      [id],
    ),
    pool.query(
      `select id, code, title, status, created_at from issue_summary
       where reporter_id = $1 and merged_into is null
       order by created_at desc limit 10`,
      [id],
    ),
  ]);
  return person.rows[0] ? { ...person.rows[0], recent: posts.rows } : null;
}

// An email that already has an account is promoted now; anyone else becomes admin on first sign-in.
export async function inviteAdmin(email, invitedBy = null) {
  const promoted = await pool.query(
    `update users set role = 'admin' where email = $1 and role <> 'admin' returning id`,
    [email],
  );
  if (promoted.rows.length) return 'promoted';
  const existing = await pool.query('select 1 from users where email = $1', [email]);
  if (existing.rows.length) return 'already';
  const invited = await pool.query('insert into admin_invites (email, invited_by) values ($1, $2) on conflict do nothing returning 1', [email, invitedBy]);
  return invited.rows.length ? 'invited' : 'already';
}

// The first admin(s) of a fresh deployment, from the INITIAL_ADMINS setting. Does nothing once any
// admin exists, so the setting can't be used later to add admins behind everyone's back.
export async function bootstrapAdmins(emails) {
  if (!emails.length) return [];
  const { rows } = await pool.query("select 1 from users where role = 'admin' limit 1");
  if (rows.length) return [];
  for (const email of emails) await inviteAdmin(email);
  return emails;
}

export async function revokeInvite(email) {
  const { rows } = await pool.query('delete from admin_invites where email = $1 returning 1', [email]);
  return rows.length > 0;
}

export async function setRole(userId, role) {
  const { rows } = await pool.query('update users set role = $2 where id = $1 returning role', [userId, role]);
  return rows[0];
}

export async function findIssueState(id) {
  const { rows } = await pool.query(
    `select id, status, department_id, reporter_id, merged_into from issue_summary where id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

export async function setDepartment(issueId, departmentId) {
  await pool.query('update issues set department_id = $2 where id = $1', [issueId, departmentId]);
}

export async function addStatusChange(issueId, status, adminId) {
  await pool.query('insert into status_changes (issue_id, status, changed_by) values ($1, $2, $3)', [issueId, status, adminId]);
}

export async function departmentExists(id) {
  const { rows } = await pool.query('select 1 from departments where id = $1', [id]);
  return rows.length > 0;
}

// Folds a duplicate into the main issue in one statement: votes and comments move over, and the
// source records who merged it (merged_by/merged_at) since the merge is one-way and irreversible.
export async function mergeIssue(sourceId, targetId, adminId) {
  await pool.query(
    `with moved_votes as (
       insert into upvotes (user_id, issue_id, voted_at)
       select user_id, $2, voted_at from upvotes
       where issue_id = $1 and user_id <> (select reporter_id from issues where id = $2)
       on conflict do nothing
       returning 1
     ), moved_comments as (
       update comments set issue_id = $2 where issue_id = $1 returning 1
     )
     update issues set merged_into = $2, merged_by = $3, merged_at = now() where id = $1`,
    [sourceId, targetId, adminId],
  );
}

export async function addAfterPhoto(issueId, path) {
  await pool.query(`insert into issue_photos (issue_id, path, kind) values ($1, $2, 'after')`, [issueId, path]);
}

export async function clearReports(issueId) {
  await pool.query('delete from reports where issue_id = $1', [issueId]);
}

// Removing a post is a strike against its reporter; at STRIKES_TO_BAN they are banned automatically.
// Admins are never auto-banned (the manual ban endpoint refuses them too) -- a demote has to come first.
export async function removeIssue(issueId, adminId, reporterId) {
  await addStatusChange(issueId, 'removed', adminId);
  const { rows } = await pool.query(
    `with s as (select coalesce((select strikes from user_strikes where user_id = $1), 0)::int as strikes)
     update users set banned_at = case when (select strikes from s) >= $2 and role <> 'admin' then coalesce(banned_at, now()) else banned_at end
     where id = $1
     returning (select strikes from s) as strikes, banned_at is not null as banned`,
    [reporterId, STRIKES_TO_BAN],
  );
  return rows[0];
}

export async function findUser(id) {
  const { rows } = await pool.query('select id, role from users where id = $1', [id]);
  return rows[0] ?? null;
}

export async function setBanned(userId, banned) {
  const { rows } = await pool.query(
    `update users set banned_at = case when $2 then coalesce(banned_at, now()) else null end
     where id = $1 returning banned_at is not null as banned`,
    [userId, banned],
  );
  return rows[0];
}
