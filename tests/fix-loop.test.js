import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createTestDb, signUp, startApi, startKeyServer } from './helpers.js';

const ASHA = '11111111-1111-1111-1111-111111111111'; // reporter
const RAHUL = '22222222-2222-2222-2222-222222222222'; // upvoted
const PRIYA = '44444444-4444-4444-4444-444444444444'; // neither
const ADMIN = '33333333-3333-3333-3333-333333333333';

describe('closing the loop: confirm, reopen, auto-close, notifications', () => {
  let api, keys, db, asha, rahul, priya, admin;
  const call = (method, path, body, token) =>
    api.request(path, { token, method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const status = async (id) => (await db.query('select status from issue_summary where id = $1', [id])).rows[0].status;
  const fix = (id) => call('PATCH', `/admin/issues/${id}`, { status: 'fixed' }, admin);

  before(async () => {
    db = await createTestDb();
    await signUp(db, ASHA, '01fe25bcs001@kletech.ac.in', 'Asha');
    await signUp(db, RAHUL, '01fe25bcs002@kletech.ac.in', 'Rahul');
    await signUp(db, PRIYA, '01fe25bcs003@kletech.ac.in', 'Priya');
    await db.query("insert into admin_invites values ('admin@gmail.com')");
    await signUp(db, ADMIN, 'admin@gmail.com', 'Admin');
    await db.query(
      `insert into issues (title, category_id, spot_id, reporter_id, department_id) values
        ('Tap leaking', 2, 1, $1, 2), ('Light flickering', 1, 1, $1, 1), ('Bench broken', 4, 1, $1, 4)`,
      [ASHA],
    );
    await db.query('insert into upvotes (user_id, issue_id) values ($1, 1)', [RAHUL]);
    keys = await startKeyServer();
    api = await startApi(db, { supabaseUrl: keys.url });
    [asha, rahul, priya, admin] = await Promise.all([ASHA, RAHUL, PRIYA, ADMIN].map((id) => keys.sign(id)));
  });
  after(() => { api.close(); keys.close(); });

  test('a status change notifies the reporter and upvoters, not the admin who made it', async () => {
    await fix(1);
    const forAsha = (await call('GET', '/notifications', undefined, asha)).body;
    assert.equal(forAsha.unread, 1);
    assert.deepEqual(
      forAsha.items.map((n) => [n.code, n.status, n.by, n.mine, n.unread]),
      [['CC-0001', 'fixed', 'Admin', true, true]],
    );
    assert.equal((await call('GET', '/notifications', undefined, rahul)).body.items[0].mine, false);
    assert.equal((await call('GET', '/notifications', undefined, priya)).body.unread, 0);
    assert.equal((await call('GET', '/notifications', undefined, admin)).body.unread, 0);
  });

  test('only the reporter can confirm, and only while the fix awaits confirmation', async () => {
    assert.equal((await call('POST', '/issues/1/confirm', undefined, rahul)).status, 403);
    assert.equal((await call('POST', '/issues/2/confirm', undefined, asha)).status, 409); // not fixed yet
    assert.equal((await call('POST', '/issues/999/confirm', undefined, asha)).status, 404);
  });

  test('confirming closes the issue and tells the upvoters', async () => {
    assert.deepEqual((await call('POST', '/issues/1/confirm', undefined, asha)).body, { status: 'closed' });
    assert.equal(await status(1), 'closed');
    const forRahul = (await call('GET', '/notifications', undefined, rahul)).body;
    assert.deepEqual(forRahul.items.map((n) => [n.status, n.by]), [['closed', 'The reporter'], ['fixed', 'Admin']]);
    assert.equal((await call('GET', '/notifications', undefined, asha)).body.unread, 1); // her own close is not news
  });

  test('reopening puts the issue back with an optional note as a comment', async () => {
    await fix(2);
    const r = await call('POST', '/issues/2/reopen', { note: '  Still flickering tonight.  ' }, asha);
    assert.deepEqual(r.body, { status: 'reopened' });
    assert.equal(await status(2), 'reopened');
    const { rows } = await db.query('select body from comments where issue_id = 2');
    assert.deepEqual(rows, [{ body: 'Still flickering tonight.' }]);
    const queue = (await call('GET', '/admin/queue', undefined, admin)).body.items.map((i) => i.id);
    assert.ok(queue.includes(2)); // back in front of the admins
  });

  test('a banned reporter can reopen, but not attach a note', async () => {
    await call('PATCH', '/admin/issues/2', { status: 'fixed' }, admin);
    await db.query('update users set banned_at = now() where id = $1', [ASHA]);
    assert.equal((await call('POST', '/issues/2/reopen', { note: 'spam' }, asha)).status, 403);
    assert.equal((await call('POST', '/issues/2/reopen', {}, asha)).status, 200);
    await db.query('update users set banned_at = null where id = $1', [ASHA]);
  });

  test('a fix nobody answers closes itself after 7 days, by CampusCare', async () => {
    await fix(3);
    await db.query(`update status_changes set changed_at = now() - interval '8 days' where issue_id = 3 and status = 'fixed'`);
    const { rows } = await db.query('select public.close_stale_fixes() as n');
    assert.equal(rows[0].n, 1);
    assert.equal(await status(3), 'closed');
    const latest = (await call('GET', '/notifications', undefined, asha)).body.items[0];
    assert.deepEqual([latest.code, latest.status, latest.by], ['CC-0003', 'closed', 'CampusCare']);
    assert.equal((await db.query('select public.close_stale_fixes() as n')).rows[0].n, 0); // nothing left
  });

  test('notifications can be marked read one by one or all at once', async () => {
    const before = (await call('GET', '/notifications', undefined, asha)).body;
    await call('POST', '/notifications/read', { ids: [before.items[0].id] }, asha);
    assert.equal((await call('GET', '/notifications', undefined, asha)).body.unread, before.unread - 1);
    await call('POST', '/notifications/read', {}, asha);
    assert.equal((await call('GET', '/notifications', undefined, asha)).body.unread, 0);
    assert.equal((await call('GET', '/notifications', undefined, undefined)).status, 401);
  });
});
