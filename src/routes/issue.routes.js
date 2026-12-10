import { Router } from 'express';
import { getCounts, getFeed, postUpvote } from '../controllers/issue.controller.js';
import { requireAuth } from '../middlewares/auth.middleware.js';

const router = Router();

router.use(requireAuth);
router.get('/', getFeed);                 // GET  /api/issues?sort=hot&building=2&category=1&mine=true
router.get('/counts', getCounts);         // GET  /api/issues/counts
router.post('/:id/upvote', postUpvote);   // POST /api/issues/:id/upvote  (toggles "me too")

export default router;
