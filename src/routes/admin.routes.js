import { Router } from 'express';
import {
  getQueue,
  patchIssue,
  postAfterPhoto,
  postBan,
  postDismissFlags,
  postMerge,
  postRemove,
} from '../controllers/admin.controller.js';
import { requireAdmin, requireAuth } from '../middlewares/auth.middleware.js';

const router = Router();

router.use(requireAuth, requireAdmin);
router.get('/queue', getQueue);                               // ?filter=open|unassigned|overdue|flagged|fixed
router.patch('/issues/:id', patchIssue);                      // { departmentId?, status? }
router.post('/issues/:id/merge', postMerge);                  // { intoId }
router.post('/issues/:id/photos', postAfterPhoto);            // { path }  "after the fix" photo
router.post('/issues/:id/dismiss-flags', postDismissFlags);
router.post('/issues/:id/remove', postRemove);                // strike for the reporter; 3 = banned
router.post('/users/:id/ban', postBan);                       // { banned: true | false }

export default router;
