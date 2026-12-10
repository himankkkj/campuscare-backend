import { Router } from 'express';
import { getNotifications, postRead } from '../controllers/notification.controller.js';
import { requireAuth } from '../middlewares/auth.middleware.js';

const router = Router();

router.use(requireAuth);
router.get('/', getNotifications);   // GET  /api/notifications  -> { items, unread }
router.post('/read', postRead);      // POST /api/notifications/read  { ids? }

export default router;
