import { Router } from 'express';
import {
  getCounts,
  getFeed,
  getIssue,
  getSimilar,
  postComment,
  postConfirm,
  postIssue,
  postReopen,
  postReport,
  postUpvote,
} from '../controllers/issue.controller.js';
import { requireAuth } from '../middlewares/auth.middleware.js';

const router = Router();

router.use(requireAuth);
router.get('/', getFeed);                   // GET  /api/issues?sort=hot&building=2&category=1&mine=true
router.post('/', postIssue);                // POST /api/issues  (report an issue)
router.get('/counts', getCounts);           // GET  /api/issues/counts
router.get('/similar', getSimilar);         // GET  /api/issues/similar?spot=12&category=2
router.get('/:id', getIssue);               // GET  /api/issues/:id  (detail: photos, timeline, comments)
router.post('/:id/upvote', postUpvote);     // POST /api/issues/:id/upvote  (toggles "me too")
router.post('/:id/comments', postComment);  // POST /api/issues/:id/comments
router.post('/:id/report', postReport);     // POST /api/issues/:id/report  (flag spam/offensive/off-topic)
router.post('/:id/confirm', postConfirm);   // POST /api/issues/:id/confirm  (reporter: yes, it's fixed)
router.post('/:id/reopen', postReopen);     // POST /api/issues/:id/reopen   (reporter: still broken) { note? }

export default router;
