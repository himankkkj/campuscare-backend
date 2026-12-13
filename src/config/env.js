import { z } from 'zod';

// Fail fast at startup if configuration is missing, instead of crashing mid-request.
const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(5000),
  DATABASE_URL: z.url(),
  DB_SSL_CA: z.string().default('./prod-ca-2021.crt'),
  FRONTEND_URL: z.url().default('http://localhost:5173'),
  SUPABASE_URL: z.url(),
  // Optional: a chat webhook that gets a message when the API hits an unexpected error.
  ALERT_WEBHOOK_URL: z.url().or(z.literal('')).optional(),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  // First admin(s) of a fresh deployment, comma-separated. Used only while there are no admins.
  INITIAL_ADMINS: z
    .string()
    .default('')
    .transform((s) => s.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean))
    .pipe(z.array(z.email())),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment variables:\n' + z.prettifyError(parsed.error));
  process.exit(1);
}

export const env = parsed.data;

// req.ip -- and so every per-IP rate limit -- only reflects the real client when `trust proxy` is
// set to the number of proxies in front of the app. On a host like Render (one proxy) leaving
// TRUST_PROXY=0 in production makes every visitor share one address, so the network limiter silently
// stops working. Warn loudly rather than exit, so this never takes a deploy down on its own.
if (env.NODE_ENV === 'production' && env.TRUST_PROXY === 0) {
  console.warn(
    'WARNING: TRUST_PROXY=0 in production. Per-IP rate limiting will treat all traffic as one address. ' +
      'Set TRUST_PROXY to the number of proxies in front of the app (1 on Render).',
  );
}
