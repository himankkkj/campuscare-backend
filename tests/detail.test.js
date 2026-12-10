import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createTestDb, signUp, startApi, startKeyServer } from './helpers.js';

const ASHA = '11111111-1111-1111-1111-111111111111';
const RAHUL = '22222222-2222-2222-2222-222222222222';
const ADMIN = '33333333-3333-3333-3333-333333333333';
const [S1, S2, S3] = ['55555555-5555-5555-5555-555555555551', '55555555-5555-5555-5555-555555555552', '55555555-5555-5555-5555-555555555553'];

describe('issue detail, comments and reports', () => {
  let api, keys, db, asha, rahul, admin, s1, s2, s3;
  const send = (token, path, body) =>
    api.request(path, { token, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  before(async () => {
    db = await createTestDb();
    await signUp(db, ASHA, '01fe25bcs001@kletech.ac.in', 'Asha');
    await signUp(db, RAHUL, '01fe25bcs002@kletech.ac.in', 'Rahul');
    for (const [id, n] of [[S1, 11], [S2, 12], [S3, 13]]) await signUp(db, id, `01fe25bcs0${n}@kletech.ac.in`, `Student ${n}`);
    await db.query("insert into admin_invites values ('admin@gmail.com')");
    await signUp(db, ADMIN, 'admin@gmail.com', 'Admin');
    // Issue 1: Asha, anonymous, with a photo, assigned then in progress. Issue 2: Rahul, public.
    await db.query(
      `insert into issues (title, category_id, spot_id, reporter_id, is_anonymous, landmark) values
        ('Tap leak', 2, 1, $1, true, 'near the sinks'), ('Loose wire', 1, 1, $2, false, null)`,
      [ASHA, RAHUL],
    );
    await db.query(`insert into issue_photos (issue_id, path) values (1, $1)`, [`${ASHA}/tap.webp`]);
    await db.query(
      `insert into status_changes (issue_id, status, changed_by, changed_at) values
        (1, 'assigned', $1, now() - interval '2 hours'), (1, 'in_progress', $1, now() - interval '1 hour')`,
      [ADMIN],
    );
    keys = await startKeyServer();
    api = await startApi(db, { supabaseUrl: keys.url });
    [asha, rahul, admin, s1, s2, s3] = await Promise.all([ASHA, RAHUL, ADMIN, S1, S2, S3].map((id) => keys.sign(id)));
  });
  after(() => { api.close(); keys.close(); });

  test('detail has the location, photos and status timeline', async () => {
    const { status, body } = await api.request('/issues/1', { token: rahul });
    assert.equal(status, 200);
    assert.equal(body.code, 'CC-0001');
    assert.equal(body.landmark, 'near the sinks');
    assert.equal(body.status, 'in_progress');
    assert.equal(body.photos.length, 1);
    assert.match(body.photos[0].url, /\/storage\/v1\/object\/public\/issue-photos\/.+tap\.webp$/);
    assert.deepEqual(body.timeline.map((t) => [t.status, t.by]), [['assigned', 'Admin'], ['in_progress', 'Admin']]);
    assert.equal('report_count' in body, false);
  });

  test('an anonymous reporter stays hidden on the detail page and in their own comments', async () => {
    await send(asha, '/issues/1/comments', { body: 'Still leaking this evening.' });
    const student = (await api.request('/issues/1', { token: rahul })).body;
    assert.equal(student.author, null);
    assert.deepEqual(
      student.comments.map((c) => [c.author, c.is_reporter]),
      [[null, true]],
    );
    const adminView = (await api.request('/issues/1', { token: admin })).body;
    assert.equal(adminView.author, 'Asha');
    assert.equal(adminView.comments[0].author, 'Asha');
  });

  test('anyone can comment; blank and over-long comments are refused', async () => {
    const r = await send(rahul, '/issues/1/comments', { body: '  Same in the girls washroom  ' });
    assert.equal(r.status, 201);
    assert.equal(r.body.body, 'Same in the girls washroom');
    assert.equal(r.body.author, 'Rahul');
    assert.equal((await send(rahul, '/issues/1/comments', { body: '   ' })).status, 400);
    assert.equal((await send(rahul, '/issues/1/comments', { body: 'x'.repeat(1001) })).status, 400);
    assert.equal((await send(rahul, '/issues/999/comments', { body: 'hello' })).status, 404);
  });

  test('replies are one level deep: a reply to a reply joins the same top-level comment', async () => {
    const top = (await send(rahul, '/issues/2/comments', { body: 'When will this be fixed?' })).body;
    assert.equal(top.parent_id, null);
    const reply = await send(admin, '/issues/2/comments', { body: 'Electrician is booked for tomorrow.', parentId: top.id });
    assert.equal(reply.status, 201);
    assert.equal(reply.body.parent_id, top.id);
    assert.equal(reply.body.is_reporter, false);
    const nested = await send(rahul, '/issues/2/comments', { body: 'Thanks!', parentId: reply.body.id });
    assert.equal(nested.body.parent_id, top.id); // flattened, not three deep
    assert.equal(nested.body.is_reporter, true); // Rahul reported issue 2

    const { comments } = (await api.request('/issues/2', { token: s1 })).body;
    assert.deepEqual(
      comments.map((c) => [c.body, c.parent_id]),
      [['When will this be fixed?', null], ['Electrician is booked for tomorrow.', top.id], ['Thanks!', top.id]],
    );
  });

  test('a reply must answer a comment on the same issue', async () => {
    const onOne = (await send(rahul, '/issues/1/comments', { body: 'On issue one' })).body;
    const r = await send(rahul, '/issues/2/comments', { body: 'Wrong thread', parentId: onOne.id });
    assert.equal(r.status, 400);
    assert.equal((await send(rahul, '/issues/2/comments', { body: 'Ghost', parentId: 99999 })).status, 400);
  });

  test('a missing issue is a 404', async () => {
    assert.equal((await api.request('/issues/999', { token: rahul })).status, 404);
  });

  test('a banned student cannot comment', async () => {
    await db.query('update users set banned_at = now() where id = $1', [S1]);
    const r = await send(s1, '/issues/1/comments', { body: 'Spam spam spam' });
    assert.equal(r.status, 403);
    assert.match(r.body.error, /can no longer comment/);
    await db.query('update users set banned_at = null where id = $1', [S1]);
  });

  test('flagging an issue that does not exist is a 404', async () => {
    assert.equal((await send(s1, '/issues/999/report', { reason: 'spam' })).status, 404);
  });

  test('reporting a post: once per student, needs a known reason', async () => {
    assert.equal((await send(s1, '/issues/2/report', { reason: 'nonsense' })).status, 400);
    assert.deepEqual((await send(s1, '/issues/2/report', { reason: 'spam' })).body, { reported: true, hidden: false });
    assert.deepEqual((await send(s1, '/issues/2/report', { reason: 'spam' })).body, { reported: true, hidden: false });
    assert.equal((await api.request('/issues/2', { token: s1 })).body.reported_by_me, true);
  });

  test('after 3 reports the post is hidden from students but not from admins', async () => {
    await send(s2, '/issues/2/report', { reason: 'spam' });
    assert.deepEqual((await send(s3, '/issues/2/report', { reason: 'off_topic' })).body, { reported: true, hidden: true });
    assert.equal((await api.request('/issues/2', { token: asha })).status, 404);
    const feed = (await api.request('/issues?sort=new', { token: asha })).body.map((i) => i.title);
    assert.deepEqual(feed, ['Tap leak']);
    const adminView = await api.request('/issues/2', { token: admin });
    assert.equal(adminView.status, 200);
    assert.equal(adminView.body.report_count, 3);
    assert.equal((await api.request('/issues?sort=new', { token: admin })).body.length, 2);
  });
});
