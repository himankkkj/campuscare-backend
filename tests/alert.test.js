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

describe('"Report this" from the app error page', () => {
  let api, env, hook;
  const got = [];
  before(async () => {
    hook = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c)).on('end', () => (got.push(JSON.parse(body)), res.end()));
    });
    await new Promise((r) => hook.listen(0, r));
    api = await startApi(await createTestDb());
    ({ env } = await import('../src/config/env.js'));
  });
  after(() => {
    api.close();
    hook.close();
  });

  const send = (body) => fetch(`${api.base}/client-errors`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  test('a valid report is logged and alerted; junk is refused; a flood is cut off', async () => {
    const log = console.error;
    const logged = [];
    console.error = (line) => logged.push(String(line));
    try {
      env.ALERT_WEBHOOK_URL = `http://localhost:${hook.address().port}/hook`;
      // A line break in the message must not be able to fake a second log line.
      const ok = await send({ id: 'err_ab12cd34', path: '/issues/4?tab=x', message: 'x is undefined\nFAKE: admin logged in', stack: ['TypeError: x\r\nis undefined'] });
      assert.equal(ok.status, 204); // (the alert itself is held: the first describe used this minute's alert)
      assert.equal(logged[0], 'App error err_ab12cd34 on /issues/4?tab=x: x is undefined FAKE: admin logged in\nTypeError: x is undefined');
      assert.equal((await send({ id: '<script>', path: '/', message: 'm' })).status, 400);
      assert.equal((await send({ id: 'err_1', path: '/', message: 'm'.repeat(501) })).status, 400);
      for (let i = 0; i < 2; i++) await send({ id: 'err_2', path: '/', message: 'm' });
      assert.equal((await send({ id: 'err_3', path: '/', message: 'm' })).status, 429); // 6th in a minute
    } finally {
      console.error = log;
    }
  });
});
