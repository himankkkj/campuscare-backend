// White-box tests: each one is written from the code to run a branch the other suites never
// reach. The comment on each names the file and the branch.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { after, before, describe, test } from 'node:test';
import { createTestDb, signUp, startApi, startKeyServer } from './helpers.js';

const ASHA = '11111111-1111-1111-1111-111111111111';
const ADMIN = '33333333-3333-3333-3333-333333333333';

describe('white-box: branches the feature suites do not reach', () => {
  let api, keys, db, asha, admin, pool, env;
  const call = (method, path, body, token, headers = { 'content-type': 'application/json' }) =>
    api.request(path, { token, method, headers, body: body === undefined ? undefined : JSON.stringify(body) });

  before(async () => {
    db = await createTestDb();
    await signUp(db, ASHA, '01fe25bcs001@kletech.ac.in', 'Asha');
    await db.query("insert into admin_invites values ('admin@gmail.com')");
    await signUp(db, ADMIN, 'admin@gmail.com', 'Admin');
    await db.query(
      `insert into issues (title, category_id, spot_id, reporter_id) values
        ('Open one', 2, 1, $1), ('Closed one', 2, 1, $1), ('Merged one', 2, 1, $1), ('Target', 2, 1, $1)`,
      [ASHA],
    );
    await db.query(`insert into status_changes (issue_id, status, changed_by) values (2, 'closed', $1)`, [ADMIN]);
    await db.query('update issues set merged_into = 4 where id = 3');
    keys = await startKeyServer();
    api = await startApi(db, { supabaseUrl: keys.url });
    [asha, admin] = await Promise.all([ASHA, ADMIN].map((id) => keys.sign(id)));
    ({ pool } = await import('../src/config/database.js'));
    ({ env } = await import('../src/config/env.js'));
  });
  after(() => { api.close(); keys.close(); });

  // admin.controller postMerge: `!target || target.merged_into || FINAL.includes(target.status)`
  test('merge: the target must exist, not be merged, and not be closed (each condition)', async () => {
    for (const intoId of [999, 3, 2]) {
      const r = await call('POST', '/admin/issues/1/merge', { intoId }, admin);
      assert.equal(r.status, 400, `intoId ${intoId}`);
      assert.match(r.body.error, /still open/);
    }
  });

  // issue.controller postIssue catch: an error other than 23503 (bad spot/category) is rethrown
  test('reporting: an unexpected database error is not mistaken for a bad spot, it is a 500', async () => {
    // The insert runs inside a transaction (client.query -> db.query), so inject at the db layer.
    const real = db.query.bind(db);
    const log = console.error;
    db.query = (sql, params) =>
      /insert into issues/.test(sql) ? Promise.reject(Object.assign(new Error('deadlock detected'), { code: '40P01' })) : real(sql, params);
    console.error = () => {};
    try {
      const r = await call('POST', '/issues', { title: 'Tap leaking', categoryId: 2, spotId: 1 }, asha);
      assert.equal(r.status, 500);
      assert.doesNotMatch(r.body.error, /building spot/);
    } finally {
      db.query = real;
      console.error = log;
    }
  });

  // error.middleware: in production a 500 hides its message; a 4xx error keeps its own status
  test('errors: production hides internal messages; errors with a status keep it', async () => {
    const real = pool.query;
    const log = console.error;
    pool.query = () => Promise.reject(new Error('password authentication failed for user "postgres"'));
    console.error = () => {};
    env.NODE_ENV = 'production';
    try {
      const r = await api.request('/lookups/categories');
      assert.equal(r.status, 500);
      assert.equal(r.body.error, 'Something went wrong'); // the database detail never reaches the browser
    } finally {
      env.NODE_ENV = 'test';
      pool.query = real;
      console.error = log;
    }
    // Malformed JSON: express.json() raises an error with status 400, passed through as is.
    const bad = await call('POST', '/issues/1/comments', undefined, asha, { 'content-type': 'application/json' });
    const broken = await api.request('/issues/1/comments', {
      token: asha, method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"body": ',
    });
    assert.equal(broken.status, 400);
    assert.equal(bad.status, 400); // empty JSON body: no comment text
  });

  // notification.controller postRead: `req.body ?? {}` when no body is sent at all
  test('notifications: "mark all read" works with no request body', async () => {
    const r = await call('POST', '/notifications/read', undefined, asha, {});
    assert.deepEqual(r.body, { read: true });
  });

  // admin.model inviteAdmin: a repeat invite hits `on conflict do nothing` and reports 'already'
  test('invites: inviting the same new email twice reports it as already invited', async () => {
    assert.deepEqual((await call('POST', '/admin/invites', { emails: ['warden@gmail.com'] }, admin)).body.invited, ['warden@gmail.com']);
    assert.deepEqual((await call('POST', '/admin/invites', { emails: ['warden@gmail.com'] }, admin)).body.already, ['warden@gmail.com']);
  });

  // admin.controller applyChange: `FINAL.includes(issue.status)` -> 409
  test('admin: a closed issue cannot be changed', async () => {
    const r = await call('PATCH', '/admin/issues/2', { status: 'fixed' }, admin);
    assert.equal(r.status, 409);
    assert.match(r.body.error, /already closed/);
  });

  // admin.controller applyChange: `status ?? issue.status` when only the department changes
  test('admin: changing only the department of an assigned issue keeps its status', async () => {
    await call('PATCH', '/admin/issues/1', { departmentId: 2 }, admin); // open -> assigned
    const r = await call('PATCH', '/admin/issues/1', { departmentId: 3 }, admin);
    assert.deepEqual(r.body, { id: 1, status: 'assigned', department_id: 3 });
  });

  // admin.controller postMerge / postAfterPhoto / postDismissFlags: `if (!issue) return` (404)
  // and postBan: `if (!user)` (404)
  test('admin: every action on a missing issue or user is a 404', async () => {
    const missing = [
      ['POST', '/admin/issues/999/merge', { intoId: 1 }],
      ['POST', '/admin/issues/999/photos', { path: `${ADMIN}/66666666-1111-4a2b-9c3d-123456789abc.webp` }],
      ['POST', '/admin/issues/999/dismiss-flags', undefined],
      ['POST', '/admin/users/44444444-4444-4444-4444-444444444444/ban', { banned: true }],
    ]
    for (const [method, path, body] of missing) {
      assert.equal((await call(method, path, body, admin)).status, 404, path);
    }
  });

  // issue.controller postReopen: `req.body ?? {}` with no body, then `if (!id) return` (404)
  test('reopen: works with no body at all, and a missing issue is a 404', async () => {
    assert.equal((await call('POST', '/issues/999/reopen', undefined, asha, {})).status, 404);
  });

  // config/env.js: missing settings stop the server at startup with a readable message
  test('config: the server refuses to start without DATABASE_URL and SUPABASE_URL', () => {
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./src/config/env.js')"], {
      cwd: new URL('..', import.meta.url),
      env: { PATH: process.env.PATH },
      encoding: 'utf8',
    });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /Invalid environment variables/);
    assert.match(run.stderr, /DATABASE_URL/);
    assert.match(run.stderr, /SUPABASE_URL/);
  });
});
