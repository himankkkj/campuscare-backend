import { pool } from '../config/database.js';

// The public dashboard: totals and averages only. No titles, names or anything about a person.
// "Fix time" is from report to the (latest) fix, measured over fixes in the last 90 days, and
// shown as the median so one very slow job doesn't define a whole department.
const LIVE = "s.merged_into is null and s.status <> 'removed'";
const OPEN = "s.status not in ('fixed', 'closed', 'removed')";
const FIX_HOURS = 'extract(epoch from s.fixed_at - s.created_at) / 3600';
const RECENT_FIX = "s.fixed_at > now() - interval '90 days'";

export async function findDashboard() {
  const [totals, departments, weeks, buildings] = await Promise.all([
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
    // The last 8 weeks, Monday to Sunday: issues reported vs fixes made.
    pool.query(
      `select w.start as week,
              (select count(*)::int from issue_summary s
                where ${LIVE} and s.created_at >= w.start and s.created_at < w.start + interval '7 days') as reported,
              (select count(*)::int from status_changes sc
                where sc.status = 'fixed' and sc.changed_at >= w.start and sc.changed_at < w.start + interval '7 days') as fixed
       from generate_series(date_trunc('week', now()) - interval '7 weeks', date_trunc('week', now()), interval '1 week') as w(start)
       order by w.start`,
    ),
    pool.query(
      `select b.id, b.name, count(*)::int as open
       from issue_summary s
       join spots sp on sp.id = s.spot_id
       join buildings b on b.id = sp.building_id
       where ${LIVE} and ${OPEN}
       group by b.id, b.name
       order by open desc, b.name
       limit 5`,
    ),
  ]);
  return { totals: totals.rows[0], departments: departments.rows, weeks: weeks.rows, buildings: buildings.rows };
}
