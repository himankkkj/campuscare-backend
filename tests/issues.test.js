import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createTestDb, signUp, startApi, startKeyServer } from './helpers.js';

const ASHA = '11111111-1111-1111-1111-111111111111';
const RAHUL = '22222222-2222-2222-2222-222222222222';
const ADMIN = '33333333-3333-3333-3333-333333333333';

describe('/api/issues', () => {
  let api, keys, db, asha, rahul, admin;

  before(async () => {
    db = await createTestDb();
    await signUp(db, ASHA, '01fe25bcs001@kletech.ac.in', 'Asha');
    await signUp(db, RAHUL, '01fe25bcs002@kletech.ac.in', 'Rahul');
    await db.query("insert into admin_invites values ('admin@gmail.com')");
    await signUp(db, ADMIN, 'admin@gmail.com', 'Admin');
    // Seed: building 1 spots start at id 1; category 1 = Electrical, 2 = Water & Plumbing.
    // Spot 29 belongs to building 2 (each building has floors x 7 spots).
    await db.query(
      `insert into issues (title, category_id, spot_id, reporter_id, is_anonymous, created_at) values
        ('Loose wire',  1, 1,  $1, false, now() - interval '2 hours'),
        ('Tap leak',    2, 1,  $1, true,  now() - interval '1 hour'),
        ('Door stuck',  2, 29, $2, false, now() - interval '20 days'),
        ('Spam post',   1, 1,  $2, false, now())`,
      [ASHA, RAHUL],
    );
    await db.query(`insert into status_changes (issue_id, status, changed_by) values (4, 'removed', $1)`, [ADMIN]);
    await db.query('insert into upvotes (user_id, issue_id) values ($1, 3), ($2, 3), ($1, 1)', [ASHA, RAHUL]);
    keys = await startKeyServer();
    api = await startApi(db, { supabaseUrl: keys.url });
    [asha, rahul, admin] = await Promise.all([ASHA, RAHUL, ADMIN].map((id) => keys.sign(id)));
  });
  after(() => { api.close(); keys.close(); });

  const titles = (body) => body.map((i) => i.title);

  test('requires sign-in', async () => {
    assert.equal((await api.request('/issues')).status, 401);
  });

  test('newest first, and removed posts never appear', async () => {
    const { status, body } = await api.request('/issues?sort=new', { token: rahul });
    assert.equal(status, 200);
    assert.deepEqual(titles(body), ['Tap leak', 'Loose wire', 'Door stuck']);
  });

  test('an anonymous reporter is hidden from students but shown to admins', async () => {
    const studentView = (await api.request('/issues?sort=new', { token: rahul })).body.find((i) => i.title === 'Tap leak');
    assert.equal(studentView.author, null);
    assert.equal(studentView.is_anonymous, true);
    assert.equal('reporter_id' in studentView, false);
    const adminView = (await api.request('/issues?sort=new', { token: admin })).body.find((i) => i.title === 'Tap leak');
    assert.equal(adminView.author, 'Asha');
  });

  test('each issue carries its newest comment, keeping an anonymous reporter anonymous', async () => {
    await db.query(
      `insert into comments (issue_id, user_id, body, created_at) values
        (1, $1, 'Same here', now() - interval '30 minutes'),
        (1, $2, 'Electrician is on the way', now() - interval '5 minutes'),
        (2, $3, 'Still dripping', now())`,
      [RAHUL, ADMIN, ASHA],
    );
    const feed = (await api.request('/issues?sort=new', { token: rahul })).body;
    const byTitle = (t) => feed.find((i) => i.title === t).latest_comment;
    assert.deepEqual(
      { ...byTitle('Loose wire'), created_at: undefined },
      { body: 'Electrician is on the way', created_at: undefined, is_admin: true, is_reporter: false, author: 'Admin' },
    );
    assert.equal(byTitle('Tap leak').author, null); // Asha reported it anonymously
    assert.equal(byTitle('Tap leak').is_reporter, true);
    assert.equal(byTitle('Door stuck'), null); // no comments
    const adminFeed = (await api.request('/issues?sort=new', { token: admin })).body;
    assert.equal(adminFeed.find((i) => i.title === 'Tap leak').latest_comment.author, 'Asha');
    await db.query('delete from comments');
  });

  test('each issue says whether it is mine and whether I voted', async () => {
    const byTitle = Object.fromEntries((await api.request('/issues', { token: asha })).body.map((i) => [i.title, i]));
    assert.equal(byTitle['Loose wire'].mine, true);
    assert.equal(byTitle['Loose wire'].voted, true);
    assert.equal(byTitle['Door stuck'].mine, false);
    assert.equal(byTitle['Door stuck'].upvotes, 2);
  });

  test('top sorts by votes; overdue shows only issues open 14+ days', async () => {
    assert.equal((await api.request('/issues?sort=top', { token: asha })).body[0].title, 'Door stuck');
    assert.deepEqual(titles((await api.request('/issues?sort=overdue', { token: asha })).body), ['Door stuck']);
  });

  test('filters by building, category and my own issues', async () => {
    assert.deepEqual(titles((await api.request('/issues?sort=new&building=2', { token: asha })).body), ['Door stuck']);
    assert.deepEqual(titles((await api.request('/issues?sort=new&category=1', { token: asha })).body), ['Loose wire']);
    assert.deepEqual(titles((await api.request('/issues?sort=new&mine=true', { token: rahul })).body), ['Door stuck']);
  });

  test('rejects an unknown sort with a 400', async () => {
    assert.equal((await api.request('/issues?sort=random', { token: asha })).status, 400);
  });

  test('upvote toggles on and off and returns the new count', async () => {
    let r = await api.request('/issues/2/upvote', { token: rahul, method: 'POST' });
    assert.deepEqual(r.body, { voted: true, upvotes: 1 });
    r = await api.request('/issues/2/upvote', { token: rahul, method: 'POST' });
    assert.deepEqual(r.body, { voted: false, upvotes: 0 });
  });

  test('cannot upvote a removed or missing issue', async () => {
    assert.equal((await api.request('/issues/4/upvote', { token: asha, method: 'POST' })).status, 404);
    assert.equal((await api.request('/issues/999/upvote', { token: asha, method: 'POST' })).status, 404);
  });

  test('counts open issues per building and category for the sidebar', async () => {
    const { body } = await api.request('/issues/counts', { token: asha });
    assert.equal(body.open, 3);
    assert.equal(body.overdue, 1);
    assert.deepEqual(body.buildings, { 1: 2, 2: 1 });
    assert.deepEqual(body.categories, { 1: 1, 2: 2 });
  });
});
