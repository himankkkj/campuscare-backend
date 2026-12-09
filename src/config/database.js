import fs from 'node:fs';
import pg from 'pg';
import { env } from './env.js';

// One shared connection pool for the whole app. The backend connects as the
// database owner, so authorization is enforced in middlewares/controllers.
// RLS still blocks anyone using the public Supabase key directly.
export const pool = new pg.Pool({
  connectionString: env.DATABASE_URL,
  ssl: { ca: fs.readFileSync(env.DB_SSL_CA, 'utf8') }, // verify Supabase's certificate
  max: 10,
});

pool.on('error', (err) => console.error('Unexpected database error', err));
