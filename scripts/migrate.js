// Brings a database up to date with supabase/migrations/*.sql. Each file runs once, in its
// own transaction, and is recorded in public.schema_migrations, so any database can tell
// which changes it already has.
//   npm run migrate                  apply what's missing
//   npm run migrate -- --baseline    record every file as applied without running any; only for a
//                                    database whose changes were applied by hand before this existed
// Connects with MIGRATION_DATABASE_URL (the owner login), falling back to DATABASE_URL.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import pg from 'pg';

const DIR = new URL('../supabase/migrations/', import.meta.url);

// run(sql) runs one or more statements; run(sql, params) runs one and returns { rows }.
export async function migrate(run, { baseline = false, log = console.log, dir = DIR } = {}) {
  await run(`
    create table if not exists public.schema_migrations (name text primary key, applied_at timestamptz not null default now());
    alter table public.schema_migrations enable row level security;  -- not readable with the public Supabase key
  `);
  const done = new Set((await run('select name from public.schema_migrations', [])).rows.map((r) => r.name));
  if (baseline && done.size) throw new Error('Baseline is only for a database with no recorded migrations.');

  const pending = fs.readdirSync(dir).filter((f) => f.endsWith('.sql') && !done.has(f)).sort();
  for (const file of pending) {
    await run('begin');
    try {
      if (!baseline) await run(fs.readFileSync(new URL(file, dir), 'utf8'));
      await run('insert into public.schema_migrations (name) values ($1)', [file]);
      await run('commit');
    } catch (err) {
      await run('rollback');
      throw new Error(`${file} failed, nothing from it was kept: ${err.message}`);
    }
    log(`${baseline ? 'recorded' : 'applied '} ${file}`);
  }
  if (!pending.length) log('Up to date.');
  return pending;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const client = new pg.Client({
    connectionString: process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL,
    ssl: { ca: fs.readFileSync(process.env.DB_SSL_CA ?? './prod-ca-2021.crt', 'utf8') },
  });
  await client.connect();
  try {
    await migrate((sql, params) => client.query(sql, params), { baseline: process.argv.includes('--baseline') });
  } finally {
    await client.end();
  }
}
