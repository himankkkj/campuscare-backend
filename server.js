import app from './src/app.js';
import { env } from './src/config/env.js';
import { pool } from './src/config/database.js';
import { bootstrapAdmins } from './src/models/admin.model.js';

// A fresh deployment has no admin to send the first invite: INITIAL_ADMINS fills that gap, once.
const firstAdmins = await bootstrapAdmins(env.INITIAL_ADMINS);
if (firstAdmins.length) console.log(`No admins yet: invited ${firstAdmins.length} from INITIAL_ADMINS. They become admin when they sign in.`);

const server = app.listen(env.PORT, () => {
  console.log(`CampusCare API running on http://localhost:${env.PORT}`);
});

// Close cleanly when the host restarts the app, so no request or connection is cut mid-way.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => pool.end().then(() => process.exit(0))));
}
