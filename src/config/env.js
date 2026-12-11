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
