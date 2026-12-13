import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { asRole, createTestDb, signUp, startApi, startKeyServer } from './helpers.js';

const ASHA = '11111111-1111-1111-1111-111111111111';
const RAHUL = '22222222-2222-2222-2222-222222222222';
const BANNED = '44444444-4444-4444-4444-444444444444';
const MEERA = '55555555-5555-5555-5555-555555555555';

describe('reporting an issue', () => {
  let api, keys, db, asha, rahul, banned, meera;
  const post = (token, body) =>
    api.request('/issues', { token, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const valid = { title: 'Tap leaking in washroom', categoryId: 2, spotId: 1 };

  before(async () => {
    db = await createTestDb();
    await signUp(db, ASHA, '01fe25bcs001@kletech.ac.in', 'Asha');
    await signUp(db, RAHUL, '01fe25bcs002@kletech.ac.in', 'Rahul');
    await signUp(db, BANNED, '01fe25bcs009@kletech.ac.in', 'Banned');
    await signUp(db, MEERA, '01fe25bcs010@kletech.ac.in', 'Meera');
    await db.query('update users set banned_at = now() where id = $1', [BANNED]);
    keys = await startKeyServer();
    api = await startApi(db, { supabaseUrl: keys.url });
    [asha, rahul, banned, meera] = await Promise.all([ASHA, RAHUL, BANNED, MEERA].map((id) => keys.sign(id)));
  });
  after(() => { api.close(); keys.close(); });

  test('creates the issue and returns its code', async () => {
    const r = await post(asha, { ...valid, description: 'Since morning', landmark: 'Near the sinks', isAnonymous: true });
    assert.equal(r.status, 201);
    assert.match(r.body.code, /^CC-\d{4}$/);
    const { rows } = await db.query('select title, description, landmark, is_anonymous, reporter_id from issues where id = $1', [r.body.id]);
    assert.deepEqual(rows[0], { title: 'Tap leaking in washroom', description: 'Since morning', landmark: 'Near the sinks', is_anonymous: true, reporter_id: ASHA });
  });

  test('saves the photo path (its folder is random, not the reporter’s id)', async () => {
    const path = '7f3a1b2c-0000-4a2b-9c3d-000000000001/9f0c2a1e-1111-4a2b-9c3d-123456789abc.webp';
    const r = await post(rahul, { ...valid, photoPath: path });
    assert.equal(r.status, 201);
    const { rows } = await db.query('select path, kind from issue_photos where issue_id = $1', [r.body.id]);
    assert.deepEqual(rows, [{ path, kind: 'report' }]);
  });

  test('the feed gets the full photo and the small copy next to it', async () => {
    const path = '7f3a1b2c-0000-4a2b-9c3d-000000000002/aaaaaaaa-2222-4a2b-9c3d-123456789abc.webp';
    const r = await post(rahul, { ...valid, photoPath: path });
    const feed = await api.request('/issues?sort=new', { token: rahul });
    const it = feed.body.find((i) => i.id === r.body.id);
    assert.equal(it.photo_url, `${keys.url}/storage/v1/object/public/issue-photos/${path}`);
    assert.equal(it.photo_thumb_url, `${keys.url}/storage/v1/object/public/issue-photos/${path.replace('.webp', '-thumb.webp')}`);
  });

  test('rejects a malformed photo path (bad shape, a thumb, or a path trick)', async () => {
    const bad = [
      `${ASHA}/stolen.webp`, // file part isn't a uuid
      'notauuid/9f0c2a1e-1111-4a2b-9c3d-123456789abc.webp', // folder isn't a uuid
      '7f3a1b2c-0000-4a2b-9c3d-000000000001/9f0c2a1e-1111-4a2b-9c3d-123456789abc-thumb.webp', // the thumb, not the photo
      '../7f3a1b2c-0000-4a2b-9c3d-000000000001/9f0c2a1e-1111-4a2b-9c3d-123456789abc.webp', // traversal
    ];
    for (const photoPath of bad) assert.equal((await post(rahul, { ...valid, photoPath })).status, 400);
  });

  test('a photo path can’t be reattached to another report', async () => {
    const path = '7f3a1b2c-0000-4a2b-9c3d-000000000009/cccccccc-9999-4a2b-9c3d-123456789abc.webp';
    assert.equal((await post(rahul, { ...valid, photoPath: path })).status, 201);
    const again = await post(rahul, { ...valid, photoPath: path });
    assert.equal(again.status, 400);
    assert.match(again.body.error, /already on another report/);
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

  test('banned users cannot upvote or flag either (read-only)', async () => {
    const { rows } = await db.query(`insert into issues (title, category_id, spot_id, reporter_id) values ('Someone else', 2, 1, $1) returning id`, [ASHA]);
    const id = rows[0].id;
    assert.equal((await api.request(`/issues/${id}/upvote`, { token: banned, method: 'POST' })).status, 403);
    assert.equal((await api.request(`/issues/${id}/report`, { token: banned, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason: 'spam' }) })).status, 403);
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

  test('7 reports sent at the same moment: exactly 5 go through, the rest hit the daily limit', async () => {
    const results = await Promise.all(Array.from({ length: 7 }, (_, i) => post(meera, { ...valid, title: `Same moment ${i}` })));
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 201, 201, 201, 201, 429, 429]);
    const { rows } = await db.query('select count(*)::int as n from issues where reporter_id = $1', [MEERA]);
    assert.equal(rows[0].n, 5);
  });

  test("you can't upvote your own report; others can; an old self-vote can still be removed", async () => {
    const vote = (token, id) => api.request(`/issues/${id}/upvote`, { token, method: 'POST' });
    // Inserted directly: Rahul has used up today's reports in the tests above.
    const { rows: [mine] } = await db.query(
      "insert into issues (title, category_id, spot_id, reporter_id) values ('My own report', 2, 1, $1) returning id",
      [RAHUL],
    );
    const self = await vote(rahul, mine.id);
    assert.equal(self.status, 403);
    assert.match(self.body.error, /own report/);
    assert.deepEqual((await vote(asha, mine.id)).body, { voted: true, upvotes: 1 });
    await db.query('insert into upvotes (user_id, issue_id) values ($1, $2)', [RAHUL, mine.id]); // from before the rule
    assert.deepEqual((await vote(rahul, mine.id)).body, { voted: false, upvotes: 1 });
  });

  test('ids too big for the database get a 400, not a crash', async () => {
    const big = '2147483648'; // one past the largest Postgres int
    assert.equal((await api.request(`/issues/${big}`, { token: asha })).status, 400);
    assert.equal((await api.request(`/issues/${big}/upvote`, { token: asha, method: 'POST' })).status, 400);
    assert.equal((await post(asha, { ...valid, spotId: Number(big) })).status, 400);
    assert.equal((await api.request(`/issues/similar?spot=${big}&category=1`, { token: asha })).status, 400);
    assert.equal((await api.request('/issues/2147483647', { token: asha })).status, 404); // the largest real id is fine
  });

  test("broken JSON gets a plain 400 that doesn't echo the parser", async () => {
    const r = await api.request('/issues', { token: asha, method: 'POST', headers: { 'content-type': 'application/json' }, body: '{bad' });
    assert.deepEqual([r.status, r.body], [400, { error: 'Invalid JSON' }]);
  });

  test('storage: a signed-in user can upload into the photo bucket (any folder), but not another bucket', async () => {
    await asRole(db, ASHA, async () => {
      await db.query(`insert into storage.objects (bucket_id, name) values ('issue-photos', $1)`, ['11111111-0000-4a2b-9c3d-000000000001/a.webp']);
      // A random folder that isn't the uploader's id is allowed now: the path no longer reveals who posted.
      await db.query(`insert into storage.objects (bucket_id, name) values ('issue-photos', $1)`, ['22222222-0000-4a2b-9c3d-000000000002/b.webp']);
      await assert.rejects(db.query(`insert into storage.objects (bucket_id, name) values ('other-bucket', $1)`, [`${ASHA}/c.webp`]));
    });
  });

  test('storage: a banned user cannot upload at all', async () => {
    await asRole(db, BANNED, async () => {
      await assert.rejects(db.query(`insert into storage.objects (bucket_id, name, owner) values ('issue-photos', $1, $2)`, ['banned-folder/x.webp', BANNED]));
    });
  });

  test('storage: a user is capped at 20 photo uploads/hour, but admins are not', async () => {
    const put = (name, owner) =>
      db.query(`insert into storage.objects (bucket_id, name, owner) values ('issue-photos', $1, $2)`, [name, owner]);
    await asRole(db, ASHA, async () => {
      for (let i = 0; i < 20; i++) await put(`cap/${i}.webp`, ASHA); // 20 in the last hour: allowed
      await assert.rejects(put('cap/over.webp', ASHA)); // the 21st is blocked
    });
    const ADM = '66666666-6666-6666-6666-666666666666';
    await signUp(db, ADM, '01fe25bcs099@kletech.ac.in', 'Adm');
    await db.query("update public.users set role = 'admin' where id = $1", [ADM]);
    await asRole(db, ADM, async () => {
      for (let i = 0; i < 25; i++) await put(`acap/${i}.webp`, ADM); // admins are exempt from the cap
    });
  });
});
