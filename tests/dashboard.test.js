import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createTestDb, signUp, startApi } from './helpers.js';

const ASHA = '11111111-1111-1111-1111-111111111111';
const ADMIN = '33333333-3333-3333-3333-333333333333';

describe('GET /api/dashboard (public)', () => {
  let api, db;

  before(async () => {
    db = await createTestDb();
    await signUp(db, ASHA, '01fe25bcs001@kletech.ac.in', 'Asha');
    await db.query("insert into admin_invites values ('admin@gmail.com')");
    await signUp(db, ADMIN, 'admin@gmail.com', 'Admin');
    // Seed departments: 1 Electrical Maintenance, 2 Plumbing (see seed.sql). Spot 1 is in building 1.
    await db.query(
      `insert into issues (title, category_id, spot_id, reporter_id, department_id, created_at) values
        ('Plumbing fixed in 10h',   2, 1,  $1, 2,    now() - interval '2 days'),
        ('Plumbing fixed in 30h',   2, 1,  $1, 2,    now() - interval '3 days'),
        ('Plumbing fixed in 50h',   2, 1,  $1, 2,    now() - interval '5 days'),
        ('Plumbing overdue',        2, 1,  $1, 2,    now() - interval '20 days'),
        ('Electrical open',         1, 29, $1, 1,    now() - interval '1 day'),
        ('Nobody assigned yet',     3, 1,  $1, null, now() - interval '1 hour'),
        ('Removed spam',            7, 1,  $1, 2,    now() - interval '1 hour'),
        ('Merged duplicate',        2, 1,  $1, 2,    now() - interval '1 hour')`,
      [ASHA],
    );
    await db.query(
      `insert into status_changes (issue_id, status, changed_by, changed_at) values
        (1, 'fixed', $1, now() - interval '2 days' + interval '10 hours'),
        (2, 'fixed', $1, now() - interval '3 days' + interval '30 hours'),
        (3, 'fixed', $1, now() - interval '5 days' + interval '50 hours'),
        (7, 'removed', $1, now())`,
      [ADMIN],
    );
    await db.query('update issues set merged_into = 2 where id = 8');
    api = await startApi(db);
  });
  after(() => api.close());

  test('needs no sign-in and may be cached for a minute', async () => {
    const res = await fetch(`${api.base}/dashboard`); // no Authorization header at all
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'public, max-age=60');
    assert.ok((await res.json()).totals);
  });

  test('the result is memoized for a minute (not recomputed per request)', async () => {
    const { findDashboard } = await import('../src/models/dashboard.model.js');
    const a = await findDashboard();
    const b = await findDashboard();
    assert.equal(a, b); // same cached object within the window, so the DB wasn't hit again
  });

  test('headline numbers leave out removed and merged issues', async () => {
    const { totals } = (await api.request('/dashboard')).body;
    assert.deepEqual(totals, { open: 3, overdue: 1, unassigned: 1, fixed_30d: 3, median_fix_hours: 30 });
  });

  test('per department: open, overdue, fixed, the median fix time and the oldest open issue', async () => {
    const { departments } = (await api.request('/dashboard')).body;
    const plumbing = departments.find((d) => d.name === 'Plumbing');
    assert.deepEqual(
      { open: plumbing.open, overdue: plumbing.overdue, fixed_30d: plumbing.fixed_30d, median: plumbing.median_fix_hours, oldest: plumbing.oldest_open_days },
      { open: 1, overdue: 1, fixed_30d: 3, median: 30, oldest: 20 },
    );
    const electrical = departments.find((d) => d.name === 'Electrical Maintenance');
    assert.equal(electrical.median_fix_hours, null); // nothing fixed yet: no number, not zero
    assert.equal(departments.length, 6); // every department is listed, even with nothing to show
  });

  test('26 weeks of reported vs fixed, oldest first', async () => {
    const { weeks } = (await api.request('/dashboard')).body;
    assert.equal(weeks.length, 26);
    assert.ok(new Date(weeks[0].week) < new Date(weeks[25].week));
    assert.equal(weeks.reduce((n, w) => n + w.fixed, 0), 3);
    assert.equal(weeks.reduce((n, w) => n + w.reported, 0), 6); // removed and merged issues are not counted
  });

  test('six months split by category, building and department, for reported and for fixed', async () => {
    const { months } = (await api.request('/dashboard')).body;
    const sum = (measure, where = () => true) => months.filter((r) => r.measure === measure && where(r)).reduce((n, r) => n + r.count, 0);
    assert.equal(sum('reported'), 6);
    assert.equal(sum('fixed'), 3);
    assert.equal(sum('reported', (r) => r.department === 'Unassigned'), 1);
    assert.equal(sum('fixed', (r) => r.department === 'Plumbing' && r.category === 'Water & Plumbing'), 3);
    assert.equal(sum('reported', (r) => r.building === 'Main Building'), 5);
    for (const r of months) assert.deepEqual(Object.keys(r).sort(), ['building', 'category', 'count', 'department', 'measure', 'month']);
  });

  test('fixes per day for the last 60 days, as calendar dates', async () => {
    const { days } = (await api.request('/dashboard')).body;
    assert.equal(days.reduce((n, d) => n + d.count, 0), 3);
    for (const d of days) assert.match(d.date, /^\d{4}-\d{2}-\d{2}$/);
  });

  test('nothing personal: no titles, names or emails anywhere in the response', async () => {
    const text = JSON.stringify((await api.request('/dashboard')).body);
    for (const secret of ['Plumbing fixed', 'Removed spam', 'Asha', 'kletech.ac.in', ASHA]) assert.equal(text.includes(secret), false, secret);
  });
});
