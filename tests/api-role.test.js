// campuscare_api, the backend's login, can work with rows but can't damage the database.
import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { createTestDb } from './helpers.js';

describe('the API login (campuscare_api)', () => {
  let db;
  const asApi = async (sql) => {
    await db.exec('set role campuscare_api');
    try {
      return await db.query(sql);
    } finally {
      await db.exec('reset role');
    }
  };
  before(async () => (db = await createTestDb()));

  test('reads and changes app rows', async () => {
    assert.ok((await asApi('select count(*) from buildings')).rows.length);
    await asApi("insert into buildings (name) values ('Role check')");
  });

  for (const [what, sql, error] of [
    ['drop a table', 'drop table issues', /must be owner/],
    ['change the schema', 'alter table issues add column x int', /must be owner/],
    ['rewrite status history', "update status_changes set status = 'closed'", /permission denied/],
    ['delete status history', 'delete from status_changes', /permission denied/],
    ['read Supabase sign-in accounts', 'select * from auth.users', /permission denied/],
    ['fake a migration record', "insert into schema_migrations values ('x')", /permission denied/],
    ['create a login', 'create role intruder login', /permission denied/],
  ]) {
    test(`can't ${what}`, () => assert.rejects(asApi(sql), error));
  }
});
