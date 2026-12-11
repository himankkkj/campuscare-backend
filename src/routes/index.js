import { Router } from 'express';
import { postClientError } from '../controllers/client-error.controller.js';
import { getHealth } from '../controllers/health.controller.js';
import { rateLimit } from '../middlewares/rate-limit.middleware.js';
import adminRoutes from './admin.routes.js';
import authRoutes from './auth.routes.js';
import dashboardRoutes from './dashboard.routes.js';
import issueRoutes from './issue.routes.js';
import lookupRoutes from './lookup.routes.js';
import notificationRoutes from './notification.routes.js';

const router = Router();

router.get('/health', getHealth);
const fewReports = rateLimit({ windowMs: 60_000, max: 5, key: (req) => req.ip, message: 'Thanks, we already have your reports. Try again in a minute.' });
router.post('/client-errors', fewReports, postClientError);
router.use('/admin', adminRoutes);
router.use('/auth', authRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/issues', issueRoutes);
router.use('/lookups', lookupRoutes);
router.use('/notifications', notificationRoutes);

export default router;
