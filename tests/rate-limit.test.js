// Request limits: one person going too fast is slowed down without affecting anyone else,
// and running out of changes never stops them reading.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { rateLimit } from '../src/middlewares/rate-limit.middleware.js';
import { createTestDb, signUp, startApi, startKeyServer } from './helpers.js';

const ASHA = '11111111-1111-1111-1111-111111111111';
const RAVI = '22222222-2222-2222-2222-222222222222';

describe('rate limits', () => {
  let api, keys;
  const markRead = (who) =>
    fetch(`${api.base}/notifications/read`, { method: 'POST', headers: { authorization: `Bearer ${who}`, 'content-type': 'application/json' }, body: '{}' });

  before(async () => {
    const db = await createTestDb();
    keys = await startKeyServer();
    api = await startApi(db, { supabaseUrl: keys.url });
    await signUp(db, ASHA, 'asha@kletech.ac.in', 'Asha');
    await signUp(db, RAVI, 'ravi@kletech.ac.in', 'Ravi');
  });
  after(() => {
    api.close();
    keys.close();
  });

  test('the 61st change in a minute is refused with a friendly message and when to retry', async () => {
    const asha = await keys.sign(ASHA);
    for (let i = 0; i < 60; i++) assert.equal((await markRead(asha)).status, 200);
    const res = await markRead(asha);
    assert.equal(res.status, 429);
    assert.equal(res.headers.get('retry-after'), '60');
    assert.match((await res.json()).error, /making changes very quickly/);

    assert.equal((await api.request('/notifications', { token: asha })).status, 200); // still reads
    assert.equal((await markRead(await keys.sign(RAVI))).status, 200); // others unaffected
  });

  test('the counter starts again after the window', async () => {
    const limit = rateLimit({ windowMs: 50, max: 1, key: () => 'k', message: 'slow down' });
    const hit = () => {
      let status = 200;
      limit({}, { set() {}, status: (s) => ((status = s), { json() {} }) }, () => {});
      return status;
    };
    assert.deepEqual([hit(), hit()], [200, 429]);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(hit(), 200);
  });
});
