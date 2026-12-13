// Test helpers: a throwaway in-memory Postgres (PGlite) built from the real
// migrations, a fake Supabase key server for signing login tokens, and the real
// Express app wired to that database. The live Supabase database is never touched.
import fs from 'node:fs';
import http from 'node:http';
import { PGlite } from '@electric-sql/pglite';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { migrate } from '../scripts/migrate.js';

const SEED = new URL('../supabase/seed.sql', import.meta.url);

// Minimal stand-ins for what Supabase provides: auth schema, auth.uid(), API roles.
const SUPABASE_STUBS = `
  create schema auth;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create role anon; create role authenticated;
  grant usage on schema public, auth to anon, authenticated;
  grant execute on function auth.uid() to anon, authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant all on sequences to anon, authenticated;
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, owner_id text, created_at timestamptz not null default now());
  alter table storage.objects enable row level security;
  grant usage on schema storage to authenticated;
  grant insert, select on storage.objects to authenticated;
  create function storage.foldername(name text) returns text[] language sql immutable as
    $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
`;

export async function createTestDb({ seed = true } = {}) {
  const db = new PGlite();
  await db.exec(SUPABASE_STUBS);
  await migrate((sql, params) => (params ? db.query(sql, params) : db.exec(sql)), { log: () => {} }); // the real runner
  if (seed) await db.exec(fs.readFileSync(SEED, 'utf8'));
  return db;
}

// Simulates a Google sign-in: Supabase inserts into auth.users, our trigger creates the profile.
export async function signUp(db, id, email, name = 'Test User') {
  await db.query('insert into auth.users values ($1, $2, $3)', [id, email, { full_name: name }]);
}

// Runs fn as the "authenticated" API role with auth.uid() = userId (or as "anon").
export async function asRole(db, userId, fn) {
  await db.exec(userId ? 'set role authenticated' : 'set role anon');
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [userId ?? '']);
  try {
    return await fn();
  } finally {
    await db.exec('reset role');
  }
}

// Fake Supabase auth server publishing a public key; sign() makes tokens like Supabase does.
export async function startKeyServer() {
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'ES256' };
  const server = http.createServer((req, res) => res.end(JSON.stringify({ keys: [jwk] })));
  await new Promise((resolve) => server.listen(0, resolve));
  const url = `http://localhost:${server.address().port}`;

  const sign = (sub, { issuer = `${url}/auth/v1`, audience = 'authenticated', expiresIn = '1h', key = privateKey } = {}) =>
    new SignJWT({ role: 'authenticated' })
      .setProtectedHeader({ alg: 'ES256', kid: 'test-key' })
      .setSubject(sub)
      .setIssuer(issuer)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime(expiresIn)
      .sign(key);

  return { url, sign, close: () => server.close() };
}

// Starts the real Express app with its database calls routed to the test database.
export async function startApi(db, { supabaseUrl = 'http://localhost:9' } = {}) {
  process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test'; // never connected
  process.env.SUPABASE_URL = supabaseUrl;
  const { pool } = await import('../src/config/database.js');
  // Every API query runs as campuscare_api, the limited login production uses, so a missing grant fails here first.
  pool.query = async (sql, params) => {
    await db.exec('set role campuscare_api');
    try {
      return await db.query(sql, params);
    } finally {
      await db.exec('reset role');
    }
  };
  // Transactions (pool.connect) get the one test connection to themselves, one at a time, like a
  // pool of size 1: a second transaction waits until the first releases it. The api role is set once
  // for the whole transaction (not per statement, as pool.query does): you can't `set role` inside a
  // transaction that a failed statement has aborted, so per-statement switching would stop rollback.
  let queue = Promise.resolve();
  pool.connect = () => {
    let release;
    const turn = queue.then(async () => {
      await db.exec('set role campuscare_api');
      return {
        query: (sql, params) => db.query(sql, params),
        release: () => {
          db.exec('reset role').catch(() => {});
          release();
        },
      };
    });
    queue = new Promise((resolve) => (release = resolve));
    return turn;
  };
  const { default: app } = await import('../src/app.js');

  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://localhost:${server.address().port}/api`;

  const request = async (path, { token, ...init } = {}) => {
    const res = await fetch(base + path, {
      ...init,
      headers: { ...(token && { authorization: `Bearer ${token}` }), ...init.headers },
    });
    return { status: res.status, body: await res.json() };
  };

  return { request, base, close: () => server.close() };
}
