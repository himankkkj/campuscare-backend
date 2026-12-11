import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createTestDb, signUp, startApi, startKeyServer } from './helpers.js';

const ASHA = '11111111-1111-1111-1111-111111111111';
const RAHUL = '22222222-2222-2222-2222-222222222222';
const ADMIN = '33333333-3333-3333-3333-333333333333';

describe('/api/admin: bulk edits, queue stats and people', () => {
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
    await db.query(
      `insert into issues (title, category_id, spot_id, reporter_id, created_at) values
        ('Leak 1', 2, 1, $1, now() - interval '20 days'),
        ('Leak 2', 2, 1, $1, now() - interval '2 days'),
        ('Leak 3', 2, 1, $2, now() - interval '1 day')`,
      [ASHA, RAHUL],
    );
    keys = await startKeyServer();
    api = await startApi(db, { supabaseUrl: keys.url });
    [asha, admin] = await Promise.all([ASHA, ADMIN].map((id) => keys.sign(id)));
  });
  after(() => { api.close(); keys.close(); });

  test('students cannot use any of it', async () => {
    assert.equal((await call('POST', '/admin/issues/bulk', { ids: [1], status: 'fixed' }, asha)).status, 403);
    assert.equal((await call('GET', '/admin/people', undefined, asha)).status, 403);
    assert.equal((await call('POST', '/admin/invites', { emails: ['x@gmail.com'] }, asha)).status, 403);
  });

  test('the queue reports how old the oldest open issue is', async () => {
    const { body } = await call('GET', '/admin/queue');
    assert.equal(body.stats.oldest_open_days, 20);
    assert.equal(body.stats.avg_fix_hours, null); // nothing fixed yet
  });

  test('bulk: one department for many issues assigns them all, on the timeline', async () => {
    const { body } = await call('POST', '/admin/issues/bulk', { ids: [1, 2, 3], departmentId: 2 });
    assert.deepEqual(body.updated.map((u) => u.status), ['assigned', 'assigned', 'assigned']);
    assert.deepEqual(body.skipped, []);
    assert.equal(await status(3), 'assigned');
  });

  test('bulk: issues that cannot change are reported, the rest still update', async () => {
    await db.query('update issues set department_id = null where id = 3');
    await db.query(`insert into status_changes (issue_id, status, changed_by) values (3, 'reopened', $1)`, [ADMIN]);
    const { body } = await call('POST', '/admin/issues/bulk', { ids: [1, 3, 999], status: 'in_progress' });
    assert.deepEqual(body.updated.map((u) => u.id), [1]);
    assert.deepEqual(body.skipped.map((s) => s.id), [3, 999]);
    assert.match(body.skipped[0].error, /Pick a department/);
  });

  test('bulk: bad input is refused', async () => {
    assert.equal((await call('POST', '/admin/issues/bulk', { ids: [], status: 'fixed' })).status, 400);
    assert.equal((await call('POST', '/admin/issues/bulk', { ids: [1] })).status, 400);
    assert.equal((await call('POST', '/admin/issues/bulk', { ids: [1], departmentId: 999 })).status, 400);
  });

  test('average fix time counts fixes from the last 30 days', async () => {
    await call('POST', '/admin/issues/bulk', { ids: [2], status: 'fixed' });
    const { body } = await call('GET', '/admin/queue');
    assert.equal(body.stats.avg_fix_hours, 48);
  });

  test('people lists everyone with strikes and posts, admins first', async () => {
    const { body } = await call('GET', '/admin/people');
    assert.deepEqual(body.people.map((p) => p.name), ['Admin', 'Asha', 'Rahul']);
    const asha = body.people.find((p) => p.name === 'Asha');
    assert.equal(asha.posts, 2);
    assert.equal(asha.strikes, 0);
    assert.deepEqual(body.invites, []); // the admin's own invite is used up
  });

  test('one person: their numbers and latest posts, newest first', async () => {
    const { status, body } = await call('GET', `/admin/users/${ASHA}`);
    assert.equal(status, 200);
    assert.equal(body.name, 'Asha');
    assert.equal(body.posts, 2);
    assert.deepEqual(body.recent.map((p) => p.title), ['Leak 2', 'Leak 1']);
    assert.equal((await call('GET', '/admin/users/44444444-4444-4444-4444-444444444444')).status, 404);
    assert.equal((await call('GET', `/admin/users/${ASHA}`, undefined, asha)).status, 403);
  });

  test('inviting: an existing student is promoted now, a new email is invited, repeats are noted', async () => {
    const r = await call('POST', '/admin/invites', { emails: ['01fe25bcs002@kletech.ac.in', 'Warden@Gmail.com', 'admin@gmail.com'] });
    assert.equal(r.status, 201);
    assert.deepEqual(r.body, { promoted: ['01fe25bcs002@kletech.ac.in'], invited: ['warden@gmail.com'], already: ['admin@gmail.com'] });
    const { body } = await call('GET', '/admin/people');
    assert.equal(body.people.find((p) => p.id === RAHUL).role, 'admin');
    assert.deepEqual(body.invites.map((i) => [i.email, i.invited_by]), [['warden@gmail.com', 'Admin']]); // who sent it
    assert.equal((await call('POST', '/admin/invites', { emails: ['not-an-email'] })).status, 400);
  });

  test('an invite can be revoked once', async () => {
    assert.deepEqual((await call('DELETE', '/admin/invites/warden@gmail.com')).body, { revoked: true });
    assert.equal((await call('DELETE', '/admin/invites/warden@gmail.com')).status, 404);
  });

  test('roles: admin access can be given and taken away, but never by yourself', async () => {
    assert.deepEqual((await call('POST', `/admin/users/${RAHUL}/role`, { role: 'student' })).body, { role: 'student' });
    assert.deepEqual((await call('POST', `/admin/users/${ASHA}/role`, { role: 'admin' })).body, { role: 'admin' });
    const own = await call('POST', `/admin/users/${ADMIN}/role`, { role: 'student' });
    assert.equal(own.status, 400);
    assert.match(own.body.error, /your own role/);
    assert.equal((await call('POST', '/admin/users/44444444-4444-4444-4444-444444444444/role', { role: 'admin' })).status, 404);
  });
});
