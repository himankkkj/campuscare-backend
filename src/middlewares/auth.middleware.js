import { createRemoteJWKSet, jwtVerify } from 'jose';
import { env } from '../config/env.js';
import { findUserById } from '../models/user.model.js';
import { perUser } from './rate-limit.middleware.js';

// Supabase signs login tokens with a private key; we verify with its public keys.
// jose fetches and caches them, so no secret is stored on this server.
const issuer = `${env.SUPABASE_URL}/auth/v1`;
const jwks = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));

// Requires "Authorization: Bearer <token>" and attaches the user's profile as req.user.
export async function requireAuth(req, res, next) {
  const [scheme, token] = (req.headers.authorization ?? '').split(' ');
  if (scheme !== 'Bearer' || !token) {
    return res.status(401).json({ error: 'Sign in required' });
  }

  let payload;
  try {
    ({ payload } = await jwtVerify(token, jwks, { issuer, audience: 'authenticated' }));
  } catch {
    return res.status(401).json({ error: 'Session expired or invalid, please sign in again' });
  }

  const user = await findUserById(payload.sub);
  if (!user) return res.status(401).json({ error: 'Account not found' });

  req.user = user;
  perUser(req, res, next);
}

// Use after requireAuth.
export function requireAdmin(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admins only' });
  next();
}
