import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createTestDb, startApi } from './helpers.js';

describe('public endpoints', () => {
  let api, db;

  before(async () => {
    db = await createTestDb();
    api = await startApi(db);
  });
  after(() => api.close());

  test('GET /api/health reports the database as up', async () => {
    const { status, body } = await api.request('/health');
    assert.equal(status, 200);
    assert.deepEqual(body, { status: 'ok', database: 'up' });
  });

  test('GET /api/lookups/categories lists categories alphabetically', async () => {
    const { status, body } = await api.request('/lookups/categories');
    assert.equal(status, 200);
    assert.equal(body.length, 7);
    const names = body.map((c) => c.name);
    assert.deepEqual(names, [...names].sort());
  });

  test('GET /api/lookups/locations nests spots under buildings', async () => {
    const { status, body } = await api.request('/lookups/locations');
    assert.equal(status, 200);
    assert.equal(body.length, 8);
    assert.equal(body.reduce((n, b) => n + b.spots.length, 0), 168);
    assert.deepEqual(Object.keys(body[0].spots[0]).sort(), ['floor', 'id', 'name']);
  });

  test('unknown routes return a JSON 404', async () => {
    const { status, body } = await api.request('/does-not-exist');
    assert.equal(status, 404);
    assert.match(body.error, /Not found/);
  });

  test('an unexpected database failure becomes a JSON 500, not a crash', async () => {
    const { pool } = await import('../src/config/database.js');
    const working = pool.query;
    pool.query = () => Promise.reject(new Error('connection reset'));
    const errorLog = console.error;
    console.error = () => {}; // the handler logs 500s; keep test output clean
    try {
      const { status, body } = await api.request('/lookups/categories');
      assert.equal(status, 500);
      assert.equal(typeof body.error, 'string');
      const again = await api.request('/health'); // the server is still up
      assert.equal(again.status, 503);
    } finally {
      pool.query = working;
      console.error = errorLog;
    }
  });

  test('GET /api/health reports 503 when the database is unreachable', async () => {
    const { pool } = await import('../src/config/database.js');
    const working = pool.query;
    pool.query = () => Promise.reject(new Error('connection refused'));
    try {
      const { status, body } = await api.request('/health');
      assert.equal(status, 503);
      assert.equal(body.database, 'down');
    } finally {
      pool.query = working;
    }
  });
});
