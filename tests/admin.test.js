import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createTestDb, signUp, startApi, startKeyServer } from './helpers.js';

const ASHA = '11111111-1111-1111-1111-111111111111';
const RAHUL = '22222222-2222-2222-2222-222222222222';
const ADMIN = '33333333-3333-3333-3333-333333333333';

describe('/api/admin', () => {
  let api, keys, db, asha, admin;
  const call = (method, path, body, token = admin) =>
    api.request(path, { token, method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const status = async (id) => (await db.query('select status from issue_summary where id = $1', [id])).rows[0].status;

  before(async () => {
    db = await createTestDb();
    await signUp(db, ASHA, '01fe25bcs001@kletech.ac.in', 'Asha');
    await signUp(db, RAHUL, '01fe25bcs002@kletech.ac.in', 'Rahul');
    await db.query("insert into admin_invites values ('admin@gmail.com')");
    await signUp(db, ADMIN, 'admin@gmail.com', 'Admin');
    // 1: low priority, new. 2: old (overdue), safety hazard (severity 10). 3: duplicate of 2. 4-6: Rahul's spam.
    await db.query(
      `insert into issues (title, category_id, spot_id, reporter_id, created_at) values
        ('Dustbin full',    3, 1, $1, now() - interval '1 hour'),
        ('Wire sparking',   6, 1, $1, now() - interval '20 days'),
        ('Sparking wire',   6, 1, $2, now() - interval '2 days'),
        ('spam 1', 7, 1, $2, now()), ('spam 2', 7, 1, $2, now()), ('spam 3', 7, 1, $2, now())`,
      [ASHA, RAHUL],
    );
    await db.query('insert into upvotes (user_id, issue_id) values ($1, 3), ($2, 3)', [ASHA, ADMIN]);
    await db.query(`insert into comments (issue_id, user_id, body) values (3, $1, 'Same here')`, [ASHA]);
    await db.query(`insert into reports (user_id, issue_id, reason) values ($1, 4, 'spam')`, [ASHA]);
    keys = await startKeyServer();
    api = await startApi(db, { supabaseUrl: keys.url });
    [asha, admin] = await Promise.all([ASHA, ADMIN].map((id) => keys.sign(id)));
  });
  after(() => { api.close(); keys.close(); });

  test('students are refused with 403', async () => {
    assert.equal((await call('GET', '/admin/queue', undefined, asha)).status, 403);
    assert.equal((await call('PATCH', '/admin/issues/1', { status: 'fixed' }, asha)).status, 403);
  });

  test('the queue is ranked by priority, with counts for every tab', async () => {
    const { status: code, body } = await call('GET', '/admin/queue');
    assert.equal(code, 200);
    assert.equal(body.items[0].title, 'Wire sparking'); // 20 days x 2 + severity 10
    const priorities = body.items.map((i) => i.priority);
    assert.deepEqual(priorities, [...priorities].sort((a, b) => b - a));
    assert.deepEqual(body.counts, { open: 6, unassigned: 6, overdue: 1, flagged: 1, fixed: 0 });
    assert.equal(body.items.find((i) => i.title === 'spam 1').report_count, 1);
  });

  test('filter=all returns every queue issue at once, so tabs can switch without a request', async () => {
    const { body } = await call('GET', '/admin/queue?filter=all');
    assert.equal(body.items.length, 6);
    assert.equal(body.counts.open, 6);
  });

  test('filters: overdue and flagged', async () => {
    assert.deepEqual((await call('GET', '/admin/queue?filter=overdue')).body.items.map((i) => i.title), ['Wire sparking']);
    assert.deepEqual((await call('GET', '/admin/queue?filter=flagged')).body.items.map((i) => i.title), ['spam 1']);
  });

  test('giving an open issue a department assigns it, on the timeline', async () => {
    const r = await call('PATCH', '/admin/issues/2', { departmentId: 1 });
    assert.deepEqual(r.body, { id: 2, status: 'assigned', department_id: 1 });
    assert.equal(await status(2), 'assigned');
    const { rows } = await db.query('select status, changed_by from status_changes where issue_id = 2');
    assert.deepEqual(rows, [{ status: 'assigned', changed_by: ADMIN }]);
  });

  test('status moves to in progress, then fixed; unknown departments are refused', async () => {
    assert.equal((await call('PATCH', '/admin/issues/2', { status: 'in_progress' })).status, 200);
    assert.equal((await call('PATCH', '/admin/issues/2', { status: 'fixed' })).status, 200);
    assert.equal(await status(2), 'fixed');
    assert.equal((await call('PATCH', '/admin/issues/1', { departmentId: 999 })).status, 400);
  });

  test('cannot assign without a department', async () => {
    const r = await call('PATCH', '/admin/issues/1', { status: 'assigned' });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /Pick a department/);
  });

  test('an after-the-fix photo must be a valid upload path', async () => {
    const path = `${ADMIN}/44444444-1111-4a2b-9c3d-123456789abc.webp`;
    assert.equal((await call('POST', '/admin/issues/2/photos', { path: `${ASHA}/x.webp` })).status, 400); // malformed shape
    assert.equal((await call('POST', '/admin/issues/2/photos', { path })).status, 201);
    const { rows } = await db.query("select path from issue_photos where issue_id = 2 and kind = 'after'");
    assert.deepEqual(rows, [{ path }]);
  });

  test('merging moves votes and comments to the main issue and hides the duplicate', async () => {
    assert.equal((await call('POST', '/admin/issues/3/merge', { intoId: 3 })).status, 400);
    const r = await call('POST', '/admin/issues/3/merge', { intoId: 2 });
    assert.deepEqual(r.body, { merged: true, into: 2 });
    const votes = (await db.query('select count(*)::int as n from upvotes where issue_id = 2')).rows[0].n;
    const comments = (await db.query('select count(*)::int as n from comments where issue_id = 2')).rows[0].n;
    // Issue 3 had votes from Asha + Admin. Issue 2 is Asha's own, so Asha's vote is NOT carried over
    // (it would be a self-upvote the API forbids); only Admin's moves.
    assert.equal(votes, 1);
    assert.equal((await db.query('select count(*)::int as n from upvotes where issue_id = 2 and user_id = $1', [ASHA])).rows[0].n, 0);
    assert.equal(comments, 1);
    const m = (await db.query('select merged_into, merged_by, merged_at from issues where id = 3')).rows[0];
    assert.equal(m.merged_into, 2);
    assert.equal(m.merged_by, ADMIN); // audit trail: who merged it
    assert.ok(m.merged_at instanceof Date);
    assert.equal((await call('GET', '/admin/queue')).body.items.some((i) => i.id === 3), false);
    assert.equal((await call('PATCH', '/admin/issues/3', { status: 'fixed' })).status, 404);
  });

  test('dismissing flags clears them', async () => {
    await call('POST', '/admin/issues/4/dismiss-flags');
    assert.equal((await db.query('select count(*)::int as n from reports where issue_id = 4')).rows[0].n, 0);
  });

  test('removing posts gives strikes; the third strike bans the reporter', async () => {
    assert.deepEqual((await call('POST', '/admin/issues/4/remove')).body, { removed: true, reporter: { strikes: 1, banned: false } });
    assert.deepEqual((await call('POST', '/admin/issues/5/remove')).body.reporter, { strikes: 2, banned: false });
    assert.deepEqual((await call('POST', '/admin/issues/6/remove')).body.reporter, { strikes: 3, banned: true });
    assert.equal((await call('POST', '/admin/issues/6/remove')).status, 404); // already removed
  });

  test('an admin reporter is never auto-banned, even at the strike threshold', async () => {
    const { rows } = await db.query(
      `insert into issues (title, category_id, spot_id, reporter_id) values
        ('a1', 7, 1, $1), ('a2', 7, 1, $1), ('a3', 7, 1, $1) returning id`,
      [ADMIN],
    );
    let last;
    for (const { id } of rows) last = (await call('POST', `/admin/issues/${id}/remove`)).body.reporter;
    assert.deepEqual(last, { strikes: 3, banned: false }); // 3 strikes, but admins aren't auto-banned
    assert.equal((await db.query('select banned_at from users where id = $1', [ADMIN])).rows[0].banned_at, null);
  });

  test('manual ban and unban; admins cannot be banned', async () => {
    assert.deepEqual((await call('POST', `/admin/users/${RAHUL}/ban`, { banned: false })).body, { banned: false });
    assert.deepEqual((await call('POST', `/admin/users/${ASHA}/ban`, { banned: true })).body, { banned: true });
    assert.equal((await call('POST', `/admin/users/${ADMIN}/ban`, { banned: true })).status, 400);
    assert.equal((await call('POST', '/admin/users/not-a-uuid/ban', { banned: true })).status, 400);
  });

  test('the public department list is available for the assign menu', async () => {
    const { body } = await api.request('/lookups/departments');
    assert.equal(body.length, 6);
  });
});
