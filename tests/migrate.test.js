// The migration runner: each file once, all-or-nothing per file, and a database can say what it has.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../scripts/migrate.js';

const runner = (db) => (sql, params) => (params ? db.query(sql, params) : db.exec(sql));
const folder = (files) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-mig-'));
  for (const [name, sql] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), sql);
  return pathToFileURL(dir + path.sep);
};
const quiet = { log: () => {} };

describe('migrate', () => {
  test('applies new files in order, once, and records them', async () => {
    const db = new PGlite();
    const dir = folder({ '2_b.sql': 'insert into t values (2);', '1_a.sql': 'create table t (n int); insert into t values (1);' });
    assert.deepEqual(await migrate(runner(db), { ...quiet, dir }), ['1_a.sql', '2_b.sql']);
    assert.deepEqual(await migrate(runner(db), { ...quiet, dir }), []); // second run: nothing to do
    assert.deepEqual((await db.query('select n from t order by n')).rows, [{ n: 1 }, { n: 2 }]);
    assert.equal((await db.query('select count(*)::int as c from schema_migrations')).rows[0].c, 2);
  });

  test('a failing file leaves no trace and stops the run', async () => {
    const db = new PGlite();
    const dir = folder({ '1_ok.sql': 'create table t (n int);', '2_bad.sql': 'insert into t values (1); select nope;', '3_later.sql': 'insert into t values (3);' });
    await assert.rejects(migrate(runner(db), { ...quiet, dir }), /2_bad\.sql failed/);
    assert.deepEqual((await db.query('select * from t')).rows, []); // 2_bad's first insert was rolled back, 3 never ran
    assert.deepEqual((await db.query('select name from schema_migrations')).rows, [{ name: '1_ok.sql' }]);
  });

  test('baseline records without running, and only on a database with no history', async () => {
    const db = new PGlite();
    const dir = folder({ '1_a.sql': 'select nope;' });
    assert.deepEqual(await migrate(runner(db), { ...quiet, dir, baseline: true }), ['1_a.sql']);
    await assert.rejects(migrate(runner(db), { ...quiet, dir, baseline: true }), /only for a database with no recorded migrations/);
  });
});
