// A copy of every row in the app's tables, as one JSON file, and the way back.
//   npm run backup                      writes backups/campuscare-<date>.json
//   npm run restore -- <file>           loads one into a database that has the same migrations
//                                       and no data yet (it refuses anything else)
// Backups hold students' names and emails: keep them off git and somewhere private.
// Connects with MIGRATION_DATABASE_URL (the owner login), falling back to DATABASE_URL.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import pg from 'pg';

const tablesOf = async (run) =>
  (await run(
    `select table_name as name from information_schema.tables
     where table_schema = 'public' and table_type = 'BASE TABLE' and table_name <> 'schema_migrations' order by 1`,
    [],
  )).rows.map((r) => r.name);
const migrationsOf = async (run) => (await run('select name from public.schema_migrations order by name', [])).rows.map((r) => r.name);

export async function backup(run) {
  const tables = {};
  for (const t of await tablesOf(run)) tables[t] = (await run(`select coalesce(jsonb_agg(to_jsonb(x)), '[]') as rows from public."${t}" x`, [])).rows[0].rows;
  return { taken_at: new Date().toISOString(), migrations: await migrationsOf(run), tables };
}

export async function restore(run, copy) {
  const have = await migrationsOf(run);
  if (have.join() !== copy.migrations.join()) {
    throw new Error(`This database's migrations don't match the backup's. Run npm run migrate (backup has ${copy.migrations.length}, database has ${have.length}).`);
  }
  const tables = await tablesOf(run);
  for (const t of tables) {
    if ((await run(`select exists (select 1 from public."${t}") as any`, [])).rows[0].any) throw new Error(`Refusing to restore: ${t} already has rows. Restore only into an empty database.`);
  }
  await run('begin');
  try {
    await run('set local session_replication_role = replica'); // rows go back exactly as saved: no triggers, any table order
    for (const t of tables) {
      if (copy.tables[t]?.length) await run(`insert into public."${t}" select * from jsonb_populate_recordset(null::public."${t}", $1)`, [JSON.stringify(copy.tables[t])]);
    }
    // Number counters (like issue ids) continue after the highest restored value.
    const serials = await run(
      `select table_name as t, column_name as c from information_schema.columns
       where table_schema = 'public' and column_default like 'nextval(%'`,
      [],
    );
    for (const { t, c } of serials.rows) {
      await run(`select setval(pg_get_serial_sequence('public."${t}"', '${c}'), coalesce(max("${c}"), 0) + 1, false) from public."${t}"`, []);
    }
    await run('commit');
  } catch (err) {
    await run('rollback');
    throw err;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const client = new pg.Client({
    connectionString: process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL,
    ssl: { ca: fs.readFileSync(process.env.DB_SSL_CA ?? './prod-ca-2021.crt', 'utf8') },
  });
  const run = (sql, params) => client.query(sql, params);
  await client.connect();
  try {
    if (process.argv[2] === 'restore') {
      await restore(run, JSON.parse(fs.readFileSync(process.argv[3], 'utf8')));
      console.log('Restored.');
    } else {
      const copy = await backup(run);
      fs.mkdirSync('backups', { recursive: true });
      const file = `backups/campuscare-${copy.taken_at.slice(0, 16).replace(':', '-')}.json`;
      fs.writeFileSync(file, JSON.stringify(copy));
      const rows = Object.values(copy.tables).reduce((n, r) => n + r.length, 0);
      console.log(`Saved ${rows} rows from ${Object.keys(copy.tables).length} tables to ${file}`);
    }
  } finally {
    await client.end();
  }
}
