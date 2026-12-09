import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { generateKeyPair } from 'jose';
import { createTestDb, signUp, startApi, startKeyServer } from './helpers.js';

const STUDENT = '11111111-1111-1111-1111-111111111111';
const ADMIN = '22222222-2222-2222-2222-222222222222';

describe('GET /api/auth/me', () => {
  let api, keys;

  before(async () => {
    const db = await createTestDb({ seed: false });
    await signUp(db, STUDENT, '01FE25BCS385@kletech.ac.in', 'Test Student');
    await db.query("insert into admin_invites values ('admin@gmail.com')");
    await signUp(db, ADMIN, 'admin@gmail.com', 'Test Admin');
    keys = await startKeyServer();
    api = await startApi(db, { supabaseUrl: keys.url });
  });
  after(() => { api.close(); keys.close(); });

  test('valid student token returns the profile with batch and branch', async () => {
    const { status, body } = await api.request('/auth/me', { token: await keys.sign(STUDENT) });
    assert.equal(status, 200);
    assert.deepEqual(body, {
      id: STUDENT,
      email: '01fe25bcs385@kletech.ac.in',
      name: 'Test Student',
      role: 'student',
      banned: false,
      student: { batch: '2025-2029', branch: 'Computer Science' },
    });
  });

  test('invited admin token returns role admin', async () => {
    const { status, body } = await api.request('/auth/me', { token: await keys.sign(ADMIN) });
    assert.equal(status, 200);
    assert.equal(body.role, 'admin');
    assert.equal(body.student, null);
  });

  test('rejects a request with no token', async () => {
    const { status, body } = await api.request('/auth/me');
    assert.equal(status, 401);
    assert.equal(body.error, 'Sign in required');
  });

  test('rejects a malformed token', async () => {
    assert.equal((await api.request('/auth/me', { token: 'not-a-jwt' })).status, 401);
  });

  test('rejects an expired token', async () => {
    const token = await keys.sign(STUDENT, { expiresIn: Math.floor(Date.now() / 1000) - 60 });
    assert.equal((await api.request('/auth/me', { token })).status, 401);
  });

  test('rejects a token for the wrong audience', async () => {
    const token = await keys.sign(STUDENT, { audience: 'someone-else' });
    assert.equal((await api.request('/auth/me', { token })).status, 401);
  });

  test('rejects a token from another issuer', async () => {
    const token = await keys.sign(STUDENT, { issuer: 'https://evil.example/auth/v1' });
    assert.equal((await api.request('/auth/me', { token })).status, 401);
  });

  test('rejects a token signed with an attacker key', async () => {
    const { privateKey } = await generateKeyPair('ES256');
    const token = await keys.sign(STUDENT, { key: privateKey });
    assert.equal((await api.request('/auth/me', { token })).status, 401);
  });

  test('rejects a valid token whose user has no profile', async () => {
    const token = await keys.sign('33333333-3333-3333-3333-333333333333');
    const { status, body } = await api.request('/auth/me', { token });
    assert.equal(status, 401);
    assert.equal(body.error, 'Account not found');
  });
});
