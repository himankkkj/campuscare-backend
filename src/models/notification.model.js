import { pool } from '../config/database.js';

// Latest status changes on issues you reported or upvoted, newest first.
export async function findNotifications(userId, limit = 30) {
  const [items, unread] = await Promise.all([
    pool.query(
      `select sc.id, sc.status, sc.changed_at, n.read_at is null as unread,
              s.id as issue_id, s.code, s.title, s.reporter_id = $1 as mine,
              case when sc.changed_by is null then 'CampusCare'
                   when sc.changed_by = s.reporter_id then 'The reporter'
                   else 'Admin' end as by
       from notifications n
       join status_changes sc on sc.id = n.change_id
       join issue_summary s on s.id = sc.issue_id
       where n.user_id = $1
       order by sc.changed_at desc, sc.id desc
       limit $2`,
      [userId, limit],
    ),
    pool.query('select count(*)::int as n from notifications where user_id = $1 and read_at is null', [userId]),
  ]);
  return { items: items.rows, unread: unread.rows[0].n };
}

// Mark some (by status change id) or all of your notifications as read.
export async function markRead(userId, ids) {
  await pool.query(
    `update notifications set read_at = now()
     where user_id = $1 and read_at is null and ($2::int[] is null or change_id = any($2))`,
    [userId, ids ?? null],
  );
}
