import { Router } from 'express';
import { getHealth } from '../controllers/health.controller.js';
import adminRoutes from './admin.routes.js';
import authRoutes from './auth.routes.js';
import dashboardRoutes from './dashboard.routes.js';
import issueRoutes from './issue.routes.js';
import lookupRoutes from './lookup.routes.js';
import notificationRoutes from './notification.routes.js';

const router = Router();

router.get('/health', getHealth);
router.use('/admin', adminRoutes);
router.use('/auth', authRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/issues', issueRoutes);
router.use('/lookups', lookupRoutes);
router.use('/notifications', notificationRoutes);

export default router;
