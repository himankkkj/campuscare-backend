import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { env } from './config/env.js';
import { errorHandler, notFound } from './middlewares/error.middleware.js';
import { perNetwork } from './middlewares/rate-limit.middleware.js';
import routes from './routes/index.js';

const app = express();

// Behind a host's proxy (Render, Railway…) the visitor's address arrives in X-Forwarded-For.
// TRUST_PROXY = how many proxies to trust; 0 locally, so nobody can fake their address.
app.set('trust proxy', env.TRUST_PROXY);

app.use(helmet());
app.use(cors({ origin: env.FRONTEND_URL }));
app.use(express.json({ limit: '100kb' }));

app.use('/api', perNetwork, routes);

app.use(notFound);
app.use(errorHandler);

export default app;
