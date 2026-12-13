import { pool } from '../config/database.js';

// When this many distinct students flag a post, admins are alerted to review it. The post stays
// visible to everyone meanwhile (admins decide whether to remove it) -- so a few students can't
// quietly bury a real complaint.
export const FLAGS_FOR_REVIEW = 3;

// Feed ordering. "hot" = votes decayed by age, so fresh popular issues rise (Reddit-style).
const ORDER = {
  hot: `(s.upvotes + 1) / power(extract(epoch from now() - s.created_at) / 3600 + 2, 1.5) desc`,
  new: 's.created_at desc',
  top: 's.upvotes desc, s.created_at desc',
  overdue: 's.created_at asc', // oldest ignored issue first
};

// One page of the feed. Anonymous reporters stay hidden from everyone except admins.
export async function findFeed({ userId, isAdmin, sort, buildingId, categoryId, mine, limit, offset = 0 }) {
  const { rows } = await pool.query(
    `select s.id, s.code, s.title, s.description, s.created_at, s.status, s.upvotes::int, s.is_overdue, s.is_anonymous,
            c.id as category_id, c.name as category, c.color as category_color, b.id as building_id, b.name as building, sp.floor, sp.name as spot,
            d.name as department,
            case when s.is_anonymous and not $2 then null else u.name end as author,
            s.reporter_id = $1 as mine,
            exists (select 1 from upvotes v where v.issue_id = s.id and v.user_id = $1) as voted,
            (select count(*)::int from comments cm where cm.issue_id = s.id) as comments,
            (select p.path from issue_photos p where p.issue_id = s.id and p.kind = 'report' order by p.id limit 1) as photo_path
     from issue_summary s
     join categories c on c.id = s.category_id
     join spots sp on sp.id = s.spot_id
     join buildings b on b.id = sp.building_id
     join users u on u.id = s.reporter_id
     left join departments d on d.id = s.department_id
     where s.merged_into is null and s.status <> 'removed'
       and ($3::int is null or b.id = $3)
       and ($4::int is null or c.id = $4)
       and (not $5 or s.reporter_id = $1)
       and ($6 <> 'overdue' or s.is_overdue)
     order by ${ORDER[sort]}
     limit $7 offset $8`,
    [userId, isAdmin, buildingId ?? null, categoryId ?? null, mine, sort, limit, offset],
  );
  return rows;
}

// Open-issue counts for the sidebar: total, overdue, per building, per category.
export async function countOpen() {
  const { rows } = await pool.query(
    `select sp.building_id, s.category_id, count(*)::int as open, count(*) filter (where s.is_overdue)::int as overdue
     from issue_summary s
     join spots sp on sp.id = s.spot_id
     where s.merged_into is null and s.status not in ('fixed', 'closed', 'removed')
     group by sp.building_id, s.category_id`,
  );
  const out = { open: 0, overdue: 0, buildings: {}, categories: {} };
  for (const r of rows) {
    out.open += r.open;
    out.overdue += r.overdue;
    out.buildings[r.building_id] = (out.buildings[r.building_id] ?? 0) + r.open;
    out.categories[r.category_id] = (out.categories[r.category_id] ?? 0) + r.open;
  }
  return out;
}

// Creates the issue and (optionally) its photo row in one atomic statement.
// dailyLimit (null = none): checked and inserted inside one transaction holding a per-user lock,
// so several posts sent at the same moment can't all pass the count. Returns { limited: true } when over.
export async function createIssue({ title, description, categoryId, spotId, landmark, reporterId, isAnonymous, photoPath, dailyLimit = null }) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock(hashtext($1))', [reporterId]);
    if (dailyLimit !== null) {
      const { rows } = await client.query(
        `select count(*)::int as n from issues where reporter_id = $1 and created_at > now() - interval '24 hours'`,
        [reporterId],
      );
      if (rows[0].n >= dailyLimit) {
        await client.query('rollback');
        return { limited: true };
      }
    }
    const created = await insertIssue(client, { title, description, categoryId, spotId, landmark, reporterId, isAnonymous, photoPath });
    await client.query('commit');
    return created;
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
  }
}

async function insertIssue(client, { title, description, categoryId, spotId, landmark, reporterId, isAnonymous, photoPath }) {
  const { rows } = await client.query(
    `with new_issue as (
       -- Only on a spot, building and category still in use (none archived); otherwise no row.
       insert into issues (title, description, category_id, spot_id, landmark, reporter_id, is_anonymous)
       select $1, $2, $3, $4, $5, $6, $7
       where exists (select 1 from spots s join buildings b on b.id = s.building_id
                     where s.id = $4 and not s.archived and not b.archived)
         and exists (select 1 from categories c where c.id = $3 and not c.archived)
       returning id
     ), photo as (
       insert into issue_photos (issue_id, path, kind)
       select id, $8, 'report' from new_issue where $8::text is not null
     )
     select id, 'CC-' || lpad(id::text, 4, '0') as code from new_issue`,
    [title, description ?? null, categoryId, spotId, landmark ?? null, reporterId, isAnonymous, photoPath ?? null],
  );
  return rows[0];
}

// Open issues at the same spot and category: shown before posting, to upvote instead of duplicating.
export async function findSimilar({ userId, spotId, categoryId }) {
  const { rows } = await pool.query(
    `select s.id, s.code, s.title, s.created_at, s.upvotes::int, s.status,
            exists (select 1 from upvotes v where v.issue_id = s.id and v.user_id = $1) as voted,
            s.reporter_id = $1 as mine
     from issue_summary s
     where s.spot_id = $2 and s.category_id = $3 and s.merged_into is null
       and s.status not in ('fixed', 'closed', 'removed')
     order by s.upvotes desc, s.created_at desc
     limit 3`,
    [userId, spotId, categoryId],
  );
  return rows;
}

// One issue with everything the detail page shows. Null when missing or hidden from this viewer.
export async function findIssue({ id, userId, isAdmin }) {
  const { rows } = await pool.query(
    `select s.id, s.code, s.title, s.description, s.landmark, s.created_at, s.status, s.upvotes::int, s.is_overdue,
            s.is_anonymous, s.report_count::int, s.fixed_at,
            c.id as category_id, c.name as category, c.color as category_color, b.id as building_id, b.name as building, sp.floor, sp.name as spot,
            d.name as department,
            case when s.is_anonymous and not $3 then null else u.name end as author,
            s.reporter_id = $2 as mine,
            exists (select 1 from upvotes v where v.issue_id = s.id and v.user_id = $2) as voted,
            exists (select 1 from reports r where r.issue_id = s.id and r.user_id = $2) as reported_by_me
     from issue_summary s
     join categories c on c.id = s.category_id
     join spots sp on sp.id = s.spot_id
     join buildings b on b.id = sp.building_id
     join users u on u.id = s.reporter_id
     left join departments d on d.id = s.department_id
     where s.id = $1 and s.merged_into is null and s.status <> 'removed'`,
    [id, userId, isAdmin],
  );
  if (!rows[0]) return null;
  const { report_count, ...issue } = rows[0];

  const [photos, timeline, comments] = await Promise.all([
    pool.query('select path, kind from issue_photos where issue_id = $1 order by id', [id]),
    pool.query(
      `select sc.status, sc.changed_at,
              case when sc.changed_by is null then 'CampusCare' when u.role = 'admin' then 'Admin' else 'Reporter' end as by
       from status_changes sc left join users u on u.id = sc.changed_by
       where sc.issue_id = $1 order by sc.changed_at, sc.id`,
      [id],
    ),
    pool.query(
      `select cm.id, cm.body, cm.created_at, cm.user_id = $2 as mine, u.role = 'admin' as is_admin,
              cm.user_id = i.reporter_id as is_reporter,
              case when i.is_anonymous and cm.user_id = i.reporter_id and not $3 then null else u.name end as author
       from comments cm join users u on u.id = cm.user_id join issues i on i.id = cm.issue_id
       where cm.issue_id = $1 order by cm.created_at, cm.id`,
      [id, userId, isAdmin],
    ),
  ]);
  return {
    ...issue,
    ...(isAdmin && { report_count }),
    photos: photos.rows,
    timeline: timeline.rows,
    comments: comments.rows,
  };
}

export async function addComment({ issueId, userId, body }) {
  const { rows } = await pool.query(
    `insert into comments (issue_id, user_id, body) values ($1, $2, $3)
     returning id, body, created_at, true as mine,
               user_id = (select reporter_id from issues where id = $1) as is_reporter`,
    [issueId, userId, body],
  );
  return rows[0];
}

// One report per student per post; reporting again is a no-op. Returns the new total.
export async function addReport({ issueId, userId, reason }) {
  await pool.query(
    'insert into reports (user_id, issue_id, reason) values ($1, $2, $3) on conflict do nothing',
    [userId, issueId, reason],
  );
  const { rows } = await pool.query('select count(*)::int as n from reports where issue_id = $1', [issueId]);
  return rows[0].n;
}

export async function issueIsVisible(issueId) {
  const { rows } = await pool.query(
    `select 1 from issue_summary where id = $1 and merged_into is null and status <> 'removed'`,
    [issueId],
  );
  return rows.length > 0;
}

// "Me too": adds the user's upvote, or removes it if they had already voted.
export async function toggleUpvote(userId, issueId) {
  const removed = await pool.query('delete from upvotes where user_id = $1 and issue_id = $2 returning 1', [userId, issueId]);
  if (removed.rows.length === 0) {
    // You can't upvote your own report (an old self-vote can still be removed above).
    const own = await pool.query('select 1 from issues where id = $1 and reporter_id = $2', [issueId, userId]);
    if (own.rows.length) return { self: true };
    await pool.query('insert into upvotes (user_id, issue_id) values ($1, $2) on conflict do nothing', [userId, issueId]);
  }
  const voted = removed.rows.length === 0;
  const { rows } = await pool.query('select count(*)::int as upvotes from upvotes where issue_id = $1', [issueId]);
  return { voted, upvotes: rows[0].upvotes };
}

// Who reported an issue and where it stands; null if it's gone, merged or removed.
export async function findIssueStatus(id) {
  const { rows } = await pool.query(
    `select reporter_id, status from issue_summary where id = $1 and merged_into is null and status <> 'removed'`,
    [id],
  );
  return rows[0] ?? null;
}

// The reporter's answer to "is it fixed?": closed, or reopened with an optional note as a comment.
export async function settleFix({ issueId, userId, status, note }) {
  await pool.query(
    `with change as (
       insert into status_changes (issue_id, status, changed_by) values ($1, $3, $2) returning 1
     )
     insert into comments (issue_id, user_id, body)
     select $1, $2, $4 where $4::text is not null`,
    [issueId, userId, status, note ?? null],
  );
}
