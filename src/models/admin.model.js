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
  const [items, counts] = await Promise.all([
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
       where ${FILTERS[filter]}
       order by q.priority desc, q.created_at asc`,
    ),
    pool.query(
      `select ${Object.entries(FILTERS)
        .map(([name, where]) => `count(*) filter (where ${where})::int as ${name}`)
        .join(', ')}
       from admin_queue q`,
    ),
  ]);
  return { items: items.rows, counts: counts.rows[0] };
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

// Folds a duplicate into the main issue in one statement: votes and comments move over.
export async function mergeIssue(sourceId, targetId) {
  await pool.query(
    `with moved_votes as (
       insert into upvotes (user_id, issue_id, voted_at)
       select user_id, $2, voted_at from upvotes where issue_id = $1
       on conflict do nothing
       returning 1
     ), moved_comments as (
       update comments set issue_id = $2 where issue_id = $1 returning 1
     )
     update issues set merged_into = $2 where id = $1`,
    [sourceId, targetId],
  );
}

export async function addAfterPhoto(issueId, path) {
  await pool.query(`insert into issue_photos (issue_id, path, kind) values ($1, $2, 'after')`, [issueId, path]);
}

export async function clearReports(issueId) {
  await pool.query('delete from reports where issue_id = $1', [issueId]);
}

// Removing a post is a strike against its reporter; at STRIKES_TO_BAN they are banned automatically.
export async function removeIssue(issueId, adminId, reporterId) {
  await addStatusChange(issueId, 'removed', adminId);
  const { rows } = await pool.query(
    `with s as (select coalesce((select strikes from user_strikes where user_id = $1), 0)::int as strikes)
     update users set banned_at = case when (select strikes from s) >= $2 then coalesce(banned_at, now()) else banned_at end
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
