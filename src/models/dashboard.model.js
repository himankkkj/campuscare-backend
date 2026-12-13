import { pool } from '../config/database.js';

// The public dashboard: totals and averages only. No titles, names or anything about a person.
// "Fix time" is from report to the (latest) fix, measured over fixes in the last 90 days, and
// shown as the median so one very slow job doesn't define a whole department.
const LIVE = "s.merged_into is null and s.status <> 'removed'";
const OPEN = "s.status not in ('fixed', 'closed', 'removed')";
const FIX_HOURS = 'extract(epoch from s.fixed_at - s.created_at) / 3600';
const RECENT_FIX = "s.fixed_at > now() - interval '90 days'";

// Public, read-heavy, and minute-stale by design (the same window as the Cache-Control header): cache
// the result for 60s so a link shared across campus doesn't recompute five aggregate queries for every
// visitor. Callers within the window share one in-flight computation; a failed one is not cached.
const TTL = 60_000;
let cached = null; // { at, promise }

export function findDashboard() {
  if (!cached || Date.now() - cached.at >= TTL) {
    const entry = { at: Date.now() };
    entry.promise = compute().catch((err) => {
      if (cached === entry) cached = null; // don't serve a failed computation for a whole minute
      throw err;
    });
    cached = entry;
  }
  return cached.promise;
}

async function compute() {
  const [totals, departments, weeks, months, days] = await Promise.all([
    pool.query(
      `select count(*) filter (where ${OPEN})::int as open,
              count(*) filter (where s.is_overdue)::int as overdue,
              count(*) filter (where ${OPEN} and s.department_id is null)::int as unassigned,
              count(*) filter (where s.fixed_at > now() - interval '30 days')::int as fixed_30d,
              round(percentile_cont(0.5) within group (order by ${FIX_HOURS}) filter (where ${RECENT_FIX}))::int as median_fix_hours
       from issue_summary s where ${LIVE}`,
    ),
    pool.query(
      `select d.id, d.name,
              count(s.id) filter (where ${OPEN})::int as open,
              count(s.id) filter (where s.is_overdue)::int as overdue,
              count(s.id) filter (where s.fixed_at > now() - interval '30 days')::int as fixed_30d,
              round(percentile_cont(0.5) within group (order by ${FIX_HOURS}) filter (where ${RECENT_FIX}))::int as median_fix_hours,
              max(floor(extract(epoch from now() - s.created_at) / 86400)) filter (where ${OPEN})::int as oldest_open_days
       from departments d
       left join issue_summary s on s.department_id = d.id and ${LIVE}
       group by d.id, d.name
       order by d.name`,
    ),
    // The last 26 weeks, Monday to Sunday: issues reported vs fixes made (the page shows 4, 12 or 26).
    pool.query(
      `select w.start as week,
              (select count(*)::int from issue_summary s
                where ${LIVE} and s.created_at >= w.start and s.created_at < w.start + interval '7 days') as reported,
              (select count(*)::int from status_changes sc
                where sc.status = 'fixed' and sc.changed_at >= w.start and sc.changed_at < w.start + interval '7 days') as fixed
       from generate_series(date_trunc('week', now()) - interval '25 weeks', date_trunc('week', now()), interval '1 week') as w(start)
       order by w.start`,
    ),
    // The last 6 months, split three ways; the page sums these by the chosen slice.
    // Reported = issues created that month; fixed = fixes made that month.
    pool.query(
      `with events as (
         select date_trunc('month', s.created_at) as month, 'reported' as measure, s.category_id, s.spot_id, s.department_id
         from issue_summary s where ${LIVE}
         union all
         select date_trunc('month', sc.changed_at), 'fixed', s.category_id, s.spot_id, s.department_id
         from status_changes sc join issue_summary s on s.id = sc.issue_id
         where sc.status = 'fixed' and ${LIVE}
       )
       select e.month, e.measure, c.name as category, b.name as building, coalesce(d.name, 'Unassigned') as department, count(*)::int as count
       from events e
       join categories c on c.id = e.category_id
       join spots sp on sp.id = e.spot_id
       join buildings b on b.id = sp.building_id
       left join departments d on d.id = e.department_id
       where e.month >= date_trunc('month', now()) - interval '5 months'
       group by 1, 2, 3, 4, 5
       order by 1`,
    ),
    // Fixes per day for the last 60 days (the feed's streak card), by the campus calendar (India time).
    pool.query(
      `select to_char((sc.changed_at at time zone 'Asia/Kolkata')::date, 'YYYY-MM-DD') as date, count(*)::int as count
       from status_changes sc
       where sc.status = 'fixed' and sc.changed_at > now() - interval '62 days'
       group by 1 order by 1`,
    ),
  ]);
  return { totals: totals.rows[0], departments: departments.rows, weeks: weeks.rows, months: months.rows, days: days.rows };
}
