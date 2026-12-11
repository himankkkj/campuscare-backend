import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createTestDb, signUp, startApi, startKeyServer } from './helpers.js';

const ASHA = '11111111-1111-1111-1111-111111111111';
const ADMIN = '33333333-3333-3333-3333-333333333333';

describe('/api/admin places and categories', () => {
  let api, keys, db, asha, admin;
  const call = (method, path, body, token = admin) =>
    api.request(path, { token, method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const placeOf = async (title) =>
    (await db.query(
      `select b.name as building, c.name as category from issues i
       join spots s on s.id = i.spot_id join buildings b on b.id = s.building_id join categories c on c.id = i.category_id
       where i.title = $1`,
      [title],
    )).rows[0];
  const report = (spotId, categoryId) => call('POST', '/issues', { title: 'Something is broken here', spotId, categoryId }, asha);

  before(async () => {
    db = await createTestDb();
    await signUp(db, ASHA, '01fe25bcs001@kletech.ac.in', 'Asha');
    await db.query("insert into admin_invites values ('admin@gmail.com')");
    await signUp(db, ADMIN, 'admin@gmail.com', 'Admin');
    await db.query("insert into issues (title, category_id, spot_id, reporter_id) values ('Tap leaking', 2, 1, $1)", [ASHA]);
    keys = await startKeyServer();
    api = await startApi(db, { supabaseUrl: keys.url });
    [asha, admin] = await Promise.all([ASHA, ADMIN].map((id) => keys.sign(id)));
  });
  after(() => {
    api.close();
    keys.close();
  });

  test('students are refused', async () => {
    assert.equal((await call('GET', '/admin/places', undefined, asha)).status, 403);
    assert.equal((await call('POST', '/admin/buildings', { name: 'Hacked' }, asha)).status, 403);
  });

  test('the list has every building with its spots, and categories, each with how many issues use it', async () => {
    const { status, body } = await call('GET', '/admin/places');
    assert.equal(status, 200);
    const main = body.buildings.find((b) => b.name === 'Main Building');
    assert.equal(main.issues, 1);
    assert.equal(main.spots.length, 21); // 3 floors x 7 spots
    assert.equal(main.spots.find((s) => s.id === 1).issues, 1);
    const water = body.categories.find((c) => c.name === 'Water & Plumbing');
    assert.deepEqual([water.issues, water.severity, water.department, water.archived], [1, 5, 'Plumbing', false]);
  });

  test('a new building shows on the report form once it has a spot', async () => {
    const created = await call('POST', '/admin/buildings', { name: '  New Hostel ' });
    assert.equal(created.status, 201);
    assert.equal(created.body.name, 'New Hostel');
    const names = async () => (await api.request('/lookups/locations')).body.map((b) => b.name);
    assert.equal((await names()).includes('New Hostel'), false); // nothing to pick inside it yet
    const spot = await call('POST', `/admin/buildings/${created.body.id}/spots`, { floor: 0, name: 'Common room' });
    assert.equal(spot.status, 201);
    assert.equal((await names()).includes('New Hostel'), true);
    assert.equal((await report(spot.body.id, 1)).status, 201);
  });

  test('names are unique whatever the capitals; bad input is explained', async () => {
    const dup = await call('POST', '/admin/buildings', { name: 'cse block' });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error, 'There\'s already a building called "cse block".');
    assert.equal((await call('POST', '/admin/buildings/1/spots', { floor: 0, name: 'corridor' })).status, 409);
    assert.equal((await call('POST', '/admin/buildings/999/spots', { floor: 0, name: 'Hall' })).status, 400);
    assert.equal((await call('POST', '/admin/buildings', { name: 'A' })).status, 400);
    assert.equal((await call('POST', '/admin/categories', { name: 'Pests', severity: 11, departmentId: 1 })).status, 400);
    assert.equal((await call('POST', '/admin/categories', { name: 'Pests', severity: 3, departmentId: 999 })).status, 400);
    assert.equal((await call('PATCH', '/admin/buildings/999', { name: 'Ghost' })).status, 404);
  });

  test('renaming keeps old issues pointing at it', async () => {
    const renamed = await call('PATCH', '/admin/buildings/1', { name: 'Admin Block' });
    assert.deepEqual(renamed.body, { id: 1, name: 'Admin Block', archived: false });
    assert.equal((await placeOf('Tap leaking')).building, 'Admin Block');
    await call('PATCH', '/admin/buildings/1', { name: 'Main Building' });
  });

  test('archiving hides it from the report form and refuses new reports; restoring brings it back', async () => {
    const lookups = async () => (await api.request('/lookups/locations')).body;
    await call('PATCH', '/admin/spots/2', { archived: true });
    const main = (await lookups()).find((b) => b.id === 1);
    assert.equal(main.spots.some((s) => s.id === 2), false);
    assert.equal((await report(2, 1)).status, 400);

    await call('PATCH', '/admin/buildings/2', { archived: true });
    assert.equal((await lookups()).some((b) => b.id === 2), false);
    const cseSpot = (await db.query('select id from spots where building_id = 2 limit 1')).rows[0].id;
    assert.equal((await report(cseSpot, 1)).status, 400);

    const cat = await call('POST', '/admin/categories', { name: 'Pests', severity: 3, departmentId: 3, color: 'lime' });
    assert.equal((await api.request('/lookups/categories')).body.find((c) => c.name === 'Pests').color, 'lime'); // the dot students see
    assert.equal((await call('PATCH', `/admin/categories/${cat.body.id}`, { color: 'purple-ish' })).status, 400); // only the palette
    assert.equal(cat.status, 201);
    assert.equal((await api.request('/lookups/categories')).body.some((c) => c.name === 'Pests'), true);
    await call('PATCH', `/admin/categories/${cat.body.id}`, { archived: true });
    assert.equal((await api.request('/lookups/categories')).body.some((c) => c.name === 'Pests'), false);
    assert.equal((await report(1, cat.body.id)).status, 400);

    // The old issue is still there and still says where it was.
    assert.deepEqual(await placeOf('Tap leaking'), { building: 'Main Building', category: 'Water & Plumbing' });

    await call('PATCH', '/admin/spots/2', { archived: false });
    await call('PATCH', '/admin/buildings/2', { archived: false });
    const back = await call('PATCH', `/admin/categories/${cat.body.id}`, { archived: false, severity: 4, departmentId: 1, name: 'Pests & insects' });
    assert.deepEqual(back.body, { id: cat.body.id, name: 'Pests & insects', severity: 4, color: 'lime', department_id: 1, archived: false });
    assert.equal((await report(2, cat.body.id)).status, 201);
  });

  test('moving a spot to another floor', async () => {
    const moved = await call('PATCH', '/admin/spots/3', { floor: 2, name: 'Corridor B' });
    assert.deepEqual(moved.body, { id: 3, floor: 2, name: 'Corridor B', archived: false });
    assert.equal((await call('PATCH', '/admin/spots/9999', { floor: 1 })).status, 404);
  });
});
