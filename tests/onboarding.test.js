// Admin onboarding: the first admin of a fresh deployment comes from INITIAL_ADMINS, once; after
// that admins invite admins, and the campus can never be left without one.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createTestDb, signUp, startApi, startKeyServer } from './helpers.js';

const OWNER = '33333333-3333-3333-3333-333333333333';
const SECOND = '44444444-4444-4444-4444-444444444444';
const ASHA = '11111111-1111-1111-1111-111111111111';

describe('admin onboarding', () => {
  let api, keys, db, bootstrapAdmins;
  const call = (method, path, body, token) =>
    api.request(path, { token, method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });

  before(async () => {
    db = await createTestDb();
    keys = await startKeyServer();
    api = await startApi(db, { supabaseUrl: keys.url });
    ({ bootstrapAdmins } = await import('../src/models/admin.model.js'));
  });
  after(() => {
    api.close();
    keys.close();
  });

  test('a fresh deployment: nobody but students can join until INITIAL_ADMINS is set', async () => {
    await assert.rejects(() => signUp(db, OWNER, 'owner@gmail.com', 'Owner'), /kletech/);
    assert.deepEqual(await bootstrapAdmins([]), []);
  });

  test('INITIAL_ADMINS invites the first admin; signing in makes them admin', async () => {
    assert.deepEqual(await bootstrapAdmins(['owner@gmail.com']), ['owner@gmail.com']);
    await signUp(db, OWNER, 'owner@gmail.com', 'Owner');
    assert.equal((await db.query('select role from users where id = $1', [OWNER])).rows[0].role, 'admin');
  });

  test('once an admin exists, INITIAL_ADMINS does nothing (it cannot be used to sneak in)', async () => {
    assert.deepEqual(await bootstrapAdmins(['intruder@gmail.com']), []);
    await assert.rejects(() => signUp(db, '99999999-9999-9999-9999-999999999999', 'intruder@gmail.com', 'Intruder'), /kletech/);
  });

  test('a student already signed up and named in INITIAL_ADMINS is promoted', async () => {
    const fresh = await createTestDb();
    const { pool } = await import('../src/config/database.js');
    const real = pool.query;
    pool.query = (sql, params) => fresh.query(sql, params);
    try {
      await signUp(fresh, ASHA, '01fe25bcs001@kletech.ac.in', 'Asha');
      await bootstrapAdmins(['01fe25bcs001@kletech.ac.in']);
      assert.equal((await fresh.query('select role from users where id = $1', [ASHA])).rows[0].role, 'admin');
    } finally {
      pool.query = real;
    }
  });

  test('admins invite admins and the invite remembers who sent it; there is always an admin left', async () => {
    const owner = await keys.sign(OWNER);
    await call('POST', '/admin/invites', { emails: ['second@gmail.com'] }, owner);
    assert.equal((await call('GET', '/admin/people', undefined, owner)).body.invites[0].invited_by, 'Owner');
    await signUp(db, SECOND, 'second@gmail.com', 'Second');
    const second = await keys.sign(SECOND);
    // Nobody can demote themselves or ban an admin, so the last admin standing stays an admin.
    assert.equal((await call('POST', `/admin/users/${OWNER}/role`, { role: 'student' }, owner)).status, 400);
    assert.equal((await call('POST', `/admin/users/${OWNER}/ban`, { banned: true }, second)).status, 400);
    assert.equal((await call('POST', `/admin/users/${OWNER}/role`, { role: 'student' }, second)).status, 200);
    assert.equal((await call('POST', `/admin/users/${SECOND}/role`, { role: 'student' }, second)).status, 400);
    const admins = (await db.query("select count(*)::int as n from users where role = 'admin'")).rows[0].n;
    assert.equal(admins, 1);
  });

  test('the display name from signup metadata is whitespace-collapsed and capped at 80 chars', async () => {
    const id = '55555555-5555-5555-5555-555555555555';
    await signUp(db, id, '01fe25bcs050@kletech.ac.in', `  Spaced\n\tName  ${'x'.repeat(200)}`);
    const { name } = (await db.query('select name from users where id = $1', [id])).rows[0];
    assert.equal(name.length, 80);
    assert.ok(name.startsWith('Spaced Name '));
    assert.ok(!/[\n\t]|\s{2,}/.test(name)); // newlines/tabs/double-spaces collapsed
  });
});
