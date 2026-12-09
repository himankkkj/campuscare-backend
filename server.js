import app from './src/app.js';
import { env } from './src/config/env.js';
import { pool } from './src/config/database.js';

const server = app.listen(env.PORT, () => {
  console.log(`CampusCare API running on http://localhost:${env.PORT}`);
});

// Close cleanly when the host restarts the app, so no request or connection is cut mid-way.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => pool.end().then(() => process.exit(0))));
}
