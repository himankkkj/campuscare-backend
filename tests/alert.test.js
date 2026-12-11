// Error alerts: an unexpected error reaches the team's chat, without flooding it or leaking details.
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, test } from 'node:test';
import { createTestDb, startApi } from './helpers.js';

describe('error alerts', () => {
  let api, hook, pool, env;
  const received = [];

  before(async () => {
    hook = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c)).on('end', () => (received.push(JSON.parse(body)), res.end()));
    });
    await new Promise((r) => hook.listen(0, r));
    api = await startApi(await createTestDb());
    ({ pool } = await import('../src/config/database.js'));
    ({ env } = await import('../src/config/env.js'));
    env.ALERT_WEBHOOK_URL = `http://localhost:${hook.address().port}/hook`;
  });
  after(() => {
    api.close();
    hook.close();
  });

  test('the first error in a minute is posted; the next ones wait and are counted', async () => {
    const real = pool.query;
    const log = console.error;
    pool.query = () => Promise.reject(new Error('connection terminated'));
    console.error = () => {};
    try {
      assert.equal((await api.request('/lookups/categories?secret=1')).status, 500);
      assert.equal((await api.request('/lookups/locations')).status, 500);
    } finally {
      pool.query = real;
      console.error = log;
    }
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(received.length, 1);
    assert.equal(received[0].content, 'CampusCare API error on GET /api/lookups/categories: connection terminated'); // no query string
    assert.equal(received[0].text, received[0].content);
  });

  test("a 4xx (someone's mistake, not ours) doesn't alert", async () => {
    await api.request('/nowhere');
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(received.length, 1);
  });
});
