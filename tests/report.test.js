import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { asRole, createTestDb, signUp, startApi, startKeyServer } from './helpers.js';

const ASHA = '11111111-1111-1111-1111-111111111111';
const RAHUL = '22222222-2222-2222-2222-222222222222';
const BANNED = '44444444-4444-4444-4444-444444444444';

describe('reporting an issue', () => {
  let api, keys, db, asha, rahul, banned;
  const post = (token, body) =>
    api.request('/issues', { token, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const valid = { title: 'Tap leaking in washroom', categoryId: 2, spotId: 1 };

  before(async () => {
    db = await createTestDb();
    await signUp(db, ASHA, '01fe25bcs001@kletech.ac.in', 'Asha');
    await signUp(db, RAHUL, '01fe25bcs002@kletech.ac.in', 'Rahul');
    await signUp(db, BANNED, '01fe25bcs009@kletech.ac.in', 'Banned');
    await db.query('update users set banned_at = now() where id = $1', [BANNED]);
    keys = await startKeyServer();
    api = await startApi(db, { supabaseUrl: keys.url });
    [asha, rahul, banned] = await Promise.all([ASHA, RAHUL, BANNED].map((id) => keys.sign(id)));
  });
  after(() => { api.close(); keys.close(); });

  test('creates the issue and returns its code', async () => {
    const r = await post(asha, { ...valid, description: 'Since morning', landmark: 'Near the sinks', isAnonymous: true });
    assert.equal(r.status, 201);
    assert.match(r.body.code, /^CC-\d{4}$/);
    const { rows } = await db.query('select title, description, landmark, is_anonymous, reporter_id from issues where id = $1', [r.body.id]);
    assert.deepEqual(rows[0], { title: 'Tap leaking in washroom', description: 'Since morning', landmark: 'Near the sinks', is_anonymous: true, reporter_id: ASHA });
  });

  test('saves the photo path when it is in the reporter’s own folder', async () => {
    const r = await post(rahul, { ...valid, photoPath: `${RAHUL}/9f0c2a1e-1111-4a2b-9c3d-123456789abc.webp` });
    assert.equal(r.status, 201);
    const { rows } = await db.query('select path, kind from issue_photos where issue_id = $1', [r.body.id]);
    assert.deepEqual(rows, [{ path: `${RAHUL}/9f0c2a1e-1111-4a2b-9c3d-123456789abc.webp`, kind: 'report' }]);
  });

  test('the feed gets the full photo and the small copy next to it', async () => {
    const r = await post(rahul, { ...valid, photoPath: `${RAHUL}/aaaaaaaa-2222-4a2b-9c3d-123456789abc.webp` });
    const feed = await api.request('/issues?sort=new', { token: rahul });
    const it = feed.body.find((i) => i.id === r.body.id);
    assert.equal(it.photo_url, `${keys.url}/storage/v1/object/public/issue-photos/${RAHUL}/aaaaaaaa-2222-4a2b-9c3d-123456789abc.webp`);
    assert.equal(it.photo_thumb_url, `${keys.url}/storage/v1/object/public/issue-photos/${RAHUL}/aaaaaaaa-2222-4a2b-9c3d-123456789abc-thumb.webp`);
  });

  test('rejects a photo from someone else’s folder', async () => {
    const r = await post(rahul, { ...valid, photoPath: `${ASHA}/stolen.webp` });
    assert.equal(r.status, 400);
  });

  test('rejects a missing or too-short title, and a missing spot', async () => {
    assert.equal((await post(asha, { ...valid, title: 'ab' })).status, 400);
    assert.equal((await post(asha, { title: 'No spot given', categoryId: 2 })).status, 400);
  });

  test('a spot that does not exist gives a friendly 400', async () => {
    const r = await post(asha, { ...valid, spotId: 99999 });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /Pick it again/);
  });

  test('banned users cannot post', async () => {
    assert.equal((await post(banned, valid)).status, 403);
  });

  test('allows 5 reports a day, then explains the limit', async () => {
    const { rows } = await db.query('select count(*)::int as n from issues where reporter_id = $1', [ASHA]);
    for (let i = rows[0].n; i < 5; i++) assert.equal((await post(asha, { ...valid, title: `Report number ${i}` })).status, 201);
    const r = await post(asha, valid);
    assert.equal(r.status, 429);
    assert.match(r.body.error, /daily limit/);
  });

  test('admins have no daily limit (they log complaints from phone calls and visits)', async () => {
    await db.query("update users set role = 'admin' where id = $1", [RAHUL]);
    const { rows } = await db.query("select count(*)::int as n from issues where reporter_id = $1 and created_at > now() - interval '24 hours'", [RAHUL]);
    for (let i = rows[0].n; i < 7; i++) assert.equal((await post(rahul, { ...valid, title: `Phone complaint ${i}` })).status, 201);
    await db.query("update users set role = 'student' where id = $1", [RAHUL]);
  });

  test('suggests open issues at the same spot and category, most upvoted first', async () => {
    await db.query('insert into upvotes (user_id, issue_id) values ($1, 2)', [ASHA]);
    const { status, body } = await api.request('/issues/similar?spot=1&category=2', { token: rahul });
    assert.equal(status, 200);
    assert.equal(body[0].id, 2);
    assert.equal(body[0].upvotes, 1);
    assert.equal(body[0].mine, true);
    assert.ok(body.length <= 3);
    assert.deepEqual((await api.request('/issues/similar?spot=2&category=2', { token: rahul })).body, []);
  });

  test('storage: a student can upload only into their own photo folder', async () => {
    await asRole(db, ASHA, async () => {
      await db.query(`insert into storage.objects (bucket_id, name) values ('issue-photos', $1)`, [`${ASHA}/a.webp`]);
      await assert.rejects(db.query(`insert into storage.objects (bucket_id, name) values ('issue-photos', $1)`, [`${RAHUL}/b.webp`]));
      await assert.rejects(db.query(`insert into storage.objects (bucket_id, name) values ('other-bucket', $1)`, [`${ASHA}/c.webp`]));
    });
  });
});
