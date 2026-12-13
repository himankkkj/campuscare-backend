// System tests: whole user journeys through the real system - HTTP, login-token checks, every
// migration (tables, triggers, views, the auto-close function) - with nothing stubbed except the
// Supabase pieces that live outside our code. White-box: each journey was designed from the code
// to pass through the paths named in its comments, end to end, across modules.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createTestDb, signUp, startApi, startKeyServer } from './helpers.js';

const ASHA = '11111111-1111-1111-1111-111111111111'; // reporter
const RAHUL = '22222222-2222-2222-2222-222222222222'; // fellow student
const SPAM = '55555555-5555-5555-5555-555555555555'; // spammer
const PRIYA = '66666666-6666-6666-6666-666666666666';
const KIRAN = '77777777-7777-7777-7777-777777777777';
const ADMIN = '33333333-3333-3333-3333-333333333333';

describe('system: CampusCare end to end', () => {
  let api, keys, db, t;
  const as = (who) => ({
    get: (path) => api.request(path, { token: t[who] }),
    post: (path, body) => api.request(path, { token: t[who], method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) }),
    patch: (path, body) => api.request(path, { token: t[who], method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const notes = async (who) => (await as(who).get('/notifications')).body;

  before(async () => {
    db = await createTestDb();
    await signUp(db, ASHA, '01fe25bcs001@kletech.ac.in', 'Asha');
    await signUp(db, RAHUL, '01fe25bcs002@kletech.ac.in', 'Rahul');
    await signUp(db, SPAM, '01fe25bcs099@kletech.ac.in', 'Spammer');
    await signUp(db, PRIYA, '01fe25bcs003@kletech.ac.in', 'Priya');
    await signUp(db, KIRAN, '01fe25bcs004@kletech.ac.in', 'Kiran');
    await db.query("insert into admin_invites values ('estate.office@gmail.com')");
    await signUp(db, ADMIN, 'estate.office@gmail.com', 'Estate Office');
    keys = await startKeyServer();
    api = await startApi(db, { supabaseUrl: keys.url });
    t = Object.fromEntries(
      await Promise.all(Object.entries({ asha: ASHA, rahul: RAHUL, spam: SPAM, priya: PRIYA, kiran: KIRAN, admin: ADMIN }).map(async ([k, id]) => [k, await keys.sign(id)])),
    );
  });
  after(() => { api.close(); keys.close(); });

  // Paths: handle_new_user trigger (college domain or invite), requireAuth (JWKS), requireAdmin.
  test('access: only college accounts or invited admins can join; students cannot reach admin routes', async () => {
    await assert.rejects(() => signUp(db, '88888888-8888-8888-8888-888888888888', 'stranger@gmail.com', 'Stranger'), /kletech/);
    assert.equal((await as('admin').get('/auth/me')).body.role, 'admin');
    assert.equal((await as('asha').get('/auth/me')).body.student.batch, '2025-2029');
    for (const path of ['/admin/queue', '/admin/people']) assert.equal((await as('asha').get(path)).status, 403);
    assert.equal((await api.request('/issues')).status, 401);
  });

  // Journey 1. Paths: postIssue -> createIssue; feed (hot order, voted/mine flags); toggleUpvote;
  // postComment; admin queue priority; applyChange (assign, in_progress, fixed) -> status_changes ->
  // notify_status_change trigger (reporter + upvoters, never the actor); after photo; detail timeline;
  // fixAwaitingReporter + settleFix (confirm) -> closed; queue no longer shows it.
  test('journey 1: report, vote, comment, assign, fix with a photo, notify, confirm, closed', async () => {
    const created = await as('asha').post('/issues', { title: 'Tap leaking in the washroom', categoryId: 2, spotId: 11, description: 'Floor is slippery' });
    assert.equal(created.status, 201);
    const id = created.body.id;

    const rahulFeed = (await as('rahul').get('/issues?sort=hot')).body;
    assert.deepEqual(rahulFeed.map((i) => [i.title, i.mine, i.voted]), [['Tap leaking in the washroom', false, false]]);
    assert.deepEqual((await as('rahul').post(`/issues/${id}/upvote`)).body, { voted: true, upvotes: 1 });
    assert.equal((await as('rahul').post(`/issues/${id}/comments`, { body: 'Same since Monday' })).status, 201);

    const queued = (await as('admin').get('/admin/queue?filter=all')).body.items.find((i) => i.id === id);
    assert.equal(queued.upvotes, 1);
    assert.ok(queued.priority >= 1);

    assert.equal((await as('admin').patch(`/admin/issues/${id}`, { departmentId: 2 })).body.status, 'assigned');
    assert.equal((await as('admin').patch(`/admin/issues/${id}`, { status: 'in_progress' })).body.status, 'in_progress');
    assert.equal((await as('admin').post(`/admin/issues/${id}/photos`, { path: `${ADMIN}/55555555-1111-4a2b-9c3d-123456789abc.webp` })).status, 201);
    assert.equal((await as('admin').patch(`/admin/issues/${id}`, { status: 'fixed' })).body.status, 'fixed');

    // Both the reporter and the upvoter heard about all three changes; the admin heard nothing.
    for (const who of ['asha', 'rahul']) {
      assert.deepEqual((await notes(who)).items.map((n) => n.status), ['fixed', 'in_progress', 'assigned'], who);
    }
    assert.equal((await notes('admin')).unread, 0);

    const detail = (await as('asha').get(`/issues/${id}`)).body;
    assert.equal(detail.status, 'fixed');
    assert.ok(detail.fixed_at);
    assert.deepEqual(detail.photos.map((p) => p.kind), ['after']); // reported without a photo; the fix photo shows
    assert.deepEqual(detail.timeline.map((e) => [e.status, e.by]), [['assigned', 'Admin'], ['in_progress', 'Admin'], ['fixed', 'Admin']]);

    assert.equal((await as('rahul').post(`/issues/${id}/confirm`)).status, 403); // only the reporter decides
    assert.deepEqual((await as('asha').post(`/issues/${id}/confirm`)).body, { status: 'closed' });
    assert.equal((await notes('rahul')).items[0].by, 'The reporter');
    assert.equal((await as('admin').get('/admin/queue?filter=all')).body.items.some((i) => i.id === id), false);
  });

  // Journey 2. Paths: settleFix (reopen + note as comment) -> queue shows 'reopened';
  // applyChange from reopened; close_stale_fixes() (pg_cron job body) -> 'closed' by system ->
  // notification "by CampusCare".
  test('journey 2: still broken, reopened with a note, fixed again, then closed automatically', async () => {
    const id = (await as('asha').post('/issues', { title: 'Corridor light flickering', categoryId: 1, spotId: 1 })).body.id;
    await as('admin').patch(`/admin/issues/${id}`, { departmentId: 1 });
    await as('admin').patch(`/admin/issues/${id}`, { status: 'fixed' });

    assert.deepEqual((await as('asha').post(`/issues/${id}/reopen`, { note: 'Still flickering at night' })).body, { status: 'reopened' });
    const back = (await as('admin').get('/admin/queue?filter=open')).body.items.find((i) => i.id === id);
    assert.equal(back.status, 'reopened');
    assert.deepEqual((await as('asha').get(`/issues/${id}`)).body.comments.map((c) => c.body), ['Still flickering at night']);

    await as('admin').patch(`/admin/issues/${id}`, { status: 'fixed' });
    // A week passes: move this issue's whole history back 8 days, keeping its order.
    await db.query(`update status_changes set changed_at = changed_at - interval '8 days' where issue_id = $1`, [id]);
    assert.equal((await db.query('select public.close_stale_fixes() as n')).rows[0].n, 1);
    assert.equal((await as('asha').get(`/issues/${id}`)).body.status, 'closed');
    const latest = (await notes('asha')).items[0];
    assert.deepEqual([latest.title, latest.status, latest.by], ['Corridor light flickering', 'closed', 'CampusCare']);
  });

  // Journey 3. Paths: addReport -> FLAGS_FOR_REVIEW alerts admins but keeps the post visible;
  // queue 'flagged'; removeIssue -> user_strikes view -> auto-ban at 3; banned checks in postIssue,
  // postComment; setBanned(false) restores posting; removal notifies only the reporter.
  test('journey 3: spam is flagged (stays visible for review), removed with strikes, the third bans, unban restores', async () => {
    const ids = [];
    for (const n of [1, 2, 3]) ids.push((await as('spam').post('/issues', { title: `cheap phones ${n}`, categoryId: 7, spotId: 1 })).body.id);
    for (const who of ['asha', 'rahul', 'priya']) await as(who).post(`/issues/${ids[0]}/report`, { reason: 'spam' });

    assert.equal((await as('kiran').get('/issues?sort=new')).body.some((i) => i.id === ids[0]), true); // stays visible, under review
    assert.equal((await as('admin').get('/issues?sort=new')).body.some((i) => i.id === ids[0]), true);
    assert.deepEqual((await as('admin').get('/admin/queue?filter=flagged')).body.items.map((i) => i.id), [ids[0]]);

    const results = [];
    for (const id of ids) results.push((await as('admin').post(`/admin/issues/${id}/remove`)).body.reporter);
    assert.deepEqual(results, [{ strikes: 1, banned: false }, { strikes: 2, banned: false }, { strikes: 3, banned: true }]);
    assert.equal((await notes('spam')).items.filter((n) => n.status === 'removed').length, 3);

    assert.equal((await as('spam').post('/issues', { title: 'again', categoryId: 7, spotId: 1 })).status, 403);
    assert.equal((await as('spam').post(`/issues/1/comments`, { body: 'hi' })).status, 403);
    const people = (await as('admin').get('/admin/people')).body.people.find((p) => p.id === SPAM);
    assert.deepEqual([people.strikes, people.banned], [3, true]);

    await as('admin').post(`/admin/users/${SPAM}/ban`, { banned: false });
    assert.equal((await as('spam').post('/issues', { title: 'A real issue this time', categoryId: 3, spotId: 1 })).status, 201);
  });

  // Journey 4. Paths: findSimilar (same spot + category, open only); mergeIssue (votes and comments
  // move, duplicate leaves the feed and queue); merge guards.
  test('journey 4: a duplicate is suggested, then merged into the original', async () => {
    const original = (await as('priya').post('/issues', { title: 'Projector not working', categoryId: 5, spotId: 20 })).body.id;
    const similar = (await as('kiran').get('/issues/similar?spot=20&category=5')).body;
    assert.deepEqual(similar.map((i) => i.id), [original]); // "already reported here"

    const dup = (await as('kiran').post('/issues', { title: 'Projector broken in lab', categoryId: 5, spotId: 20 })).body.id;
    await as('rahul').post(`/issues/${dup}/upvote`);
    await as('rahul').post(`/issues/${dup}/comments`, { body: 'Since last week' });

    assert.deepEqual((await as('admin').post(`/admin/issues/${dup}/merge`, { intoId: original })).body, { merged: true, into: original });
    const merged = (await as('rahul').get(`/issues/${original}`)).body;
    assert.equal(merged.upvotes, 1);
    assert.deepEqual(merged.comments.map((c) => c.body), ['Since last week']);
    assert.equal((await as('rahul').get('/issues?sort=new')).body.some((i) => i.id === dup), false);
    assert.equal((await as('rahul').get(`/issues/${dup}`)).status, 404);
  });

  // Paths: createIssue dailyLimit vs DAILY_REPORT_LIMIT (429); People page admin promotion via invite of
  // an existing student; the promoted student now reaches the queue.
  test('limits and roles: five reports a day; an invited student becomes an admin straight away', async () => {
    let status;
    for (let n = 0; n < 6; n++) status = (await as('kiran').post('/issues', { title: `Report ${n}`, categoryId: 3, spotId: 2 })).status;
    assert.equal(status, 429);

    assert.equal((await as('priya').get('/admin/queue')).status, 403);
    assert.deepEqual((await as('admin').post('/admin/invites', { emails: ['01fe25bcs003@kletech.ac.in'] })).body.promoted, ['01fe25bcs003@kletech.ac.in']);
    assert.equal((await as('priya').get('/admin/queue')).status, 200);
  });
});
