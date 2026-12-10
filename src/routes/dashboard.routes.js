import { Router } from 'express';
import { getDashboard } from '../controllers/dashboard.controller.js';

const router = Router();

router.get('/', getDashboard); // GET /api/dashboard  (public, no sign-in)

export default router;
