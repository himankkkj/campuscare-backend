// Backups: what goes in comes back out the same, numbering carries on, and a restore never
// lands on top of real data.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { backup, restore } from '../scripts/backup.js';
import { createTestDb, signUp } from './helpers.js';

const runner = (db) => (sql, params) => (params ? db.query(sql, params) : db.exec(sql));

describe('backup and restore', () => {
  test('a full round trip into an empty database', async () => {
    const live = await createTestDb();
    await signUp(live, '11111111-1111-1111-1111-111111111111', 'asha@kletech.ac.in', 'Asha');
    await live.exec(`insert into issues (title, spot_id, category_id, reporter_id, is_anonymous)
                     values ('Tap leaking', 1, 2, '11111111-1111-1111-1111-111111111111', true)`);
    const copy = JSON.parse(JSON.stringify(await backup(runner(live)))); // as written to and read from disk

    const fresh = await createTestDb({ seed: false });
    await restore(runner(fresh), copy);
    assert.deepEqual(await backup(runner(fresh)).then((c) => c.tables), copy.tables);

    // The next issue continues the numbering instead of clashing with a restored id.
    const next = await fresh.query(`insert into issues (title, spot_id, category_id, reporter_id)
                                    values ('Fan broken', 1, 1, '11111111-1111-1111-1111-111111111111') returning id`);
    assert.equal(next.rows[0].id, copy.tables.issues[0].id + 1);

    await assert.rejects(restore(runner(fresh), copy), /already has rows/); // never on top of data
  });

  test("refuses a database whose migrations don't match", async () => {
    const copy = await backup(runner(await createTestDb()));
    const fresh = await createTestDb({ seed: false });
    await assert.rejects(restore(runner(fresh), { ...copy, migrations: copy.migrations.slice(0, -1) }), /migrations don't match/);
  });
});
