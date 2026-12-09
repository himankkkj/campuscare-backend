// Test helpers: a throwaway in-memory Postgres (PGlite) built from the real
// migrations, a fake Supabase key server for signing login tokens, and the real
// Express app wired to that database. The live Supabase database is never touched.
import fs from 'node:fs';
import http from 'node:http';
import { PGlite } from '@electric-sql/pglite';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';

const MIGRATIONS = new URL('../supabase/migrations/', import.meta.url);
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
`;

export async function createTestDb({ seed = true } = {}) {
  const db = new PGlite();
  await db.exec(SUPABASE_STUBS);
  for (const file of fs.readdirSync(MIGRATIONS).sort()) {
    await db.exec(fs.readFileSync(new URL(file, MIGRATIONS), 'utf8'));
  }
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
  pool.query = (sql, params) => db.query(sql, params);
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

  return { request, close: () => server.close() };
}
