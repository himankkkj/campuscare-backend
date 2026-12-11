// Scenario tests (black box): real situations on campus, driven only through the HTTP API the app
// uses, by several people at once. A few steps also look inside the database (grey box) to prove
// what the API promises, e.g. that a removed spot still exists for old issues.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createTestDb, signUp, startApi, startKeyServer } from './helpers.js';

const ASHA = '11111111-1111-1111-1111-111111111111';
const RAHUL = '22222222-2222-2222-2222-222222222222';
const ADMIN = '33333333-3333-3333-3333-333333333333';

describe('scenarios', () => {
  let api, keys, db, t;
  const as = (who) => ({
    get: (path) => api.request(path, { token: t[who] }),
    send: (method, path, body) => api.request(path, { token: t[who], method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) }),
  });
  const anyone = (path) => api.request(path);
  // The text around a name, if it appears anywhere in a response; null when it doesn't.
  const leak = (body, name) => {
    const text = JSON.stringify(body);
    const at = text.indexOf(name);
    return at < 0 ? null : text.slice(Math.max(0, at - 160), at + 20);
  };

  before(async () => {
    db = await createTestDb();
    await signUp(db, ASHA, '01fe25bcs001@kletech.ac.in', 'Asha');
    await signUp(db, RAHUL, '01fe25bcs002@kletech.ac.in', 'Rahul');
    await db.query("insert into admin_invites values ('estate.office@gmail.com')");
    await signUp(db, ADMIN, 'estate.office@gmail.com', 'Estate Office');
    keys = await startKeyServer();
    api = await startApi(db, { supabaseUrl: keys.url });
    t = { asha: await keys.sign(ASHA), rahul: await keys.sign(RAHUL), admin: await keys.sign(ADMIN) };
  });
  after(() => {
    api.close();
    keys.close();
  });

  // A new hostel opens. The admin adds it with its spots and prints stickers; a student scans one
  // (the sticker's spot id comes from the places list), reports, and the issue lands in the queue.
  test('scenario: new hostel opens, stickers go up, the first report comes in by sticker', async () => {
    const hostel = (await as('admin').send('POST', '/admin/buildings', { name: 'Girls Hostel B' })).body;
    for (const [floor, name] of [[0, 'Common room'], [1, 'Washroom'], [2, 'Washroom']]) {
      assert.equal((await as('admin').send('POST', `/admin/buildings/${hostel.id}/spots`, { floor, name })).status, 201);
    }
    const places = (await as('admin').get('/admin/places')).body;
    const stickerSpot = places.buildings.find((b) => b.id === hostel.id).spots.find((s) => s.floor === 1);

    // The student's report form (lookups) now offers it, with all three spots.
    const offered = (await as('asha').get('/lookups/locations')).body.find((b) => b.id === hostel.id);
    assert.equal(offered.spots.length, 3);

    const issue = await as('asha').send('POST', '/issues', { title: 'Geyser not heating water', categoryId: 2, spotId: stickerSpot.id });
    assert.equal(issue.status, 201);
    const queue = (await as('admin').get('/admin/queue?filter=all')).body.items;
    assert.ok(queue.some((i) => i.id === issue.body.id && i.title === 'Geyser not heating water'));
  });

  // A washroom is shut for renovation: the admin removes the spot. Old reports keep their place,
  // stickers left on the wall can't create new reports there, and reopening restores it.
  test('scenario: a spot closes for renovation and reopens later', async () => {
    const { rows } = await db.query("select s.id from spots s join buildings b on b.id = s.building_id where b.name = 'Girls Hostel B' and s.floor = 1");
    const spotId = rows[0].id;
    await as('admin').send('PATCH', `/admin/spots/${spotId}`, { archived: true });

    const refused = await as('rahul').send('POST', '/issues', { title: 'Door handle loose here', categoryId: 3, spotId });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /isn't available any more/);
    const old = (await as('rahul').get('/issues')).body.find((i) => i.title === 'Geyser not heating water');
    assert.equal(old.building, 'Girls Hostel B'); // still says where it was
    // Grey box: the row is kept, only marked.
    assert.equal((await db.query('select archived from spots where id = $1', [spotId])).rows[0].archived, true);

    await as('admin').send('PATCH', `/admin/spots/${spotId}`, { archived: false });
    assert.equal((await as('rahul').send('POST', '/issues', { title: 'Door handle loose here', categoryId: 3, spotId })).status, 201);
  });

  // Asha reports something sensitive anonymously. Rahul, the feed, comments and the public
  // dashboard never reveal her; the admin can still act on it.
  test('scenario: an anonymous report stays anonymous to students, everywhere', async () => {
    const created = (await as('asha').send('POST', '/issues', { title: 'Broken lock on the girls washroom', categoryId: 6, spotId: 1, isAnonymous: true })).body;
    const asRahul = (await as('rahul').get(`/issues/${created.id}`)).body;
    assert.equal(asRahul.author, null);
    assert.equal(leak(asRahul, 'Asha'), null);
    assert.equal(leak((await as('rahul').get('/issues')).body.find((i) => i.id === created.id), 'Asha'), null); // her other, named reports may show her
    // Her own comment on her anonymous issue doesn't give her away either.
    await as('asha').send('POST', `/issues/${created.id}/comments`, { body: 'It has been like this for a week' });
    const comments = (await as('rahul').get(`/issues/${created.id}`)).body.comments;
    assert.equal(comments[0].author, null);
    assert.equal(leak((await anyone('/dashboard')).body, 'Asha'), null);
    // The admin can still assign it.
    assert.equal((await as('admin').send('PATCH', `/admin/issues/${created.id}`, { departmentId: 6 })).body.status, 'assigned');
  });

  // A visitor with no account opens the public dashboard: it works, shows only numbers, and every
  // other page refuses them.
  test('scenario: a visitor without an account sees the dashboard and nothing else', async () => {
    const dash = await anyone('/dashboard');
    assert.equal(dash.status, 200);
    assert.ok(dash.body.totals.open >= 3);
    assert.equal(JSON.stringify(dash.body).includes('Geyser'), false); // no titles
    for (const path of ['/issues', '/issues/1', '/notifications', '/admin/places', '/auth/me']) {
      assert.equal((await anyone(path)).status, 401, path);
    }
  });

  // A category is renamed and re-routed mid-term: new reports get the new name and department,
  // old ones keep their history; a student can't do any of this.
  test('scenario: the estate office re-routes a category', async () => {
    const before = (await as('admin').get('/admin/places')).body.categories.find((c) => c.id === 3);
    assert.equal((await as('rahul').send('PATCH', '/admin/categories/3', { departmentId: 1 })).status, 403);
    const changed = await as('admin').send('PATCH', '/admin/categories/3', { name: `${before.name} & fittings`, departmentId: 1 });
    assert.equal(changed.status, 200);
    const offered = (await as('rahul').get('/lookups/categories')).body.find((c) => c.id === 3);
    assert.equal(offered.name, `${before.name} & fittings`);
    const old = (await as('rahul').get('/issues')).body.find((i) => i.title === 'Door handle loose here');
    assert.equal(old.category, `${before.name} & fittings`); // one category, one name everywhere
  });
});
