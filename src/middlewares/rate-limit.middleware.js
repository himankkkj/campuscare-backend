// Request limits: a counter per key that resets every window.
// ponytail: counts live in this process's memory; if the API ever runs as more than one
// instance, move them to Postgres or Redis so the instances share one count.
export function rateLimit({ windowMs, max, key, message }) {
  const hits = new Map();
  setInterval(() => hits.clear(), windowMs).unref();
  return (req, res, next) => {
    const k = key(req);
    const n = (hits.get(k) ?? 0) + 1;
    hits.set(k, n);
    if (n <= max) return next();
    res.set('Retry-After', String(Math.ceil(windowMs / 1000)));
    res.status(429).json({ error: message });
  };
}

const MINUTE = 60_000;

// Per network. Generous: a whole campus can share one public IP address.
export const perNetwork = rateLimit({
  windowMs: MINUTE,
  max: 2000,
  key: (req) => req.ip,
  message: 'Too many requests from your network. Wait a minute and try again.',
});

// Per signed-in person: the real limit. Changes (posting, voting, commenting, admin actions)
// are counted separately from reading, so browsing never uses up someone's changes.
const reads = rateLimit({ windowMs: MINUTE, max: 300, key: (req) => req.user.id, message: "You're going a bit fast. Wait a minute and try again." });
const writes = rateLimit({ windowMs: MINUTE, max: 60, key: (req) => req.user.id, message: "You're making changes very quickly. Wait a minute and try again." });
export const perUser = (req, res, next) => (req.method === 'GET' ? reads : writes)(req, res, next);
