import { pool } from '../config/database.js';

// Feed ordering. "hot" = votes decayed by age, so fresh popular issues rise (Reddit-style).
const ORDER = {
  hot: `(s.upvotes + 1) / power(extract(epoch from now() - s.created_at) / 3600 + 2, 1.5) desc`,
  new: 's.created_at desc',
  top: 's.upvotes desc, s.created_at desc',
  overdue: 's.created_at asc', // oldest ignored issue first
};

// One page of the feed. Anonymous reporters stay hidden from everyone except admins.
export async function findFeed({ userId, isAdmin, sort, buildingId, categoryId, mine, limit }) {
  const { rows } = await pool.query(
    `select s.id, s.code, s.title, s.description, s.created_at, s.status, s.upvotes::int, s.is_overdue, s.is_anonymous,
            c.id as category_id, c.name as category, b.id as building_id, b.name as building, sp.floor, sp.name as spot,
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
     limit $7`,
    [userId, isAdmin, buildingId ?? null, categoryId ?? null, mine, sort, limit],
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
export async function createIssue({ title, description, categoryId, spotId, landmark, reporterId, isAnonymous, photoPath }) {
  const { rows } = await pool.query(
    `with new_issue as (
       insert into issues (title, description, category_id, spot_id, landmark, reporter_id, is_anonymous)
       values ($1, $2, $3, $4, $5, $6, $7)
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

export async function countRecentReports(userId) {
  const { rows } = await pool.query(
    `select count(*)::int as n from issues where reporter_id = $1 and created_at > now() - interval '24 hours'`,
    [userId],
  );
  return rows[0].n;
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
  const voted = removed.rows.length === 0;
  if (voted) {
    await pool.query('insert into upvotes (user_id, issue_id) values ($1, $2) on conflict do nothing', [userId, issueId]);
  }
  const { rows } = await pool.query('select count(*)::int as upvotes from upvotes where issue_id = $1', [issueId]);
  return { voted, upvotes: rows[0].upvotes };
}
