import { Router } from 'express';
import { getCounts, getFeed, getSimilar, postIssue, postUpvote } from '../controllers/issue.controller.js';
import { requireAuth } from '../middlewares/auth.middleware.js';

const router = Router();

router.use(requireAuth);
router.get('/', getFeed);                 // GET  /api/issues?sort=hot&building=2&category=1&mine=true
router.post('/', postIssue);              // POST /api/issues  (report an issue)
router.get('/counts', getCounts);         // GET  /api/issues/counts
router.get('/similar', getSimilar);       // GET  /api/issues/similar?spot=12&category=2
router.post('/:id/upvote', postUpvote);   // POST /api/issues/:id/upvote  (toggles "me too")

export default router;
