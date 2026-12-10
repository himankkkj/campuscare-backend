import { Router } from 'express';
import {
  deleteInvite,
  getPeople,
  getPerson,
  getQueue,
  patchIssue,
  postAfterPhoto,
  postBan,
  postBulk,
  postDismissFlags,
  postInvites,
  postMerge,
  postRemove,
  postRole,
} from '../controllers/admin.controller.js';
import { getPlaces, patchBuilding, patchCategory, patchSpot, postBuilding, postCategory, postSpot } from '../controllers/place.controller.js';
import { requireAdmin, requireAuth } from '../middlewares/auth.middleware.js';

const router = Router();

router.use(requireAuth, requireAdmin);
router.get('/queue', getQueue);                               // ?filter=open|unassigned|overdue|flagged|fixed
router.post('/issues/bulk', postBulk);                        // { ids, departmentId?, status? }
router.patch('/issues/:id', patchIssue);                      // { departmentId?, status? }
router.post('/issues/:id/merge', postMerge);                  // { intoId }
router.post('/issues/:id/photos', postAfterPhoto);            // { path }  "after the fix" photo
router.post('/issues/:id/dismiss-flags', postDismissFlags);
router.post('/issues/:id/remove', postRemove);                // strike for the reporter; 3 = banned
router.get('/people', getPeople);                             // everyone + unused invites
router.post('/invites', postInvites);                         // { emails: [] }
router.delete('/invites/:email', deleteInvite);
router.get('/users/:id', getPerson);                          // details drawer: numbers + latest posts
router.post('/users/:id/ban', postBan);                       // { banned: true | false }
router.post('/users/:id/role', postRole);                     // { role: 'student' | 'admin' }
router.get('/places', getPlaces);                             // buildings (with spots) and categories, archived too
router.post('/buildings', postBuilding);                      // { name }
router.patch('/buildings/:id', patchBuilding);                // { name?, archived? }
router.post('/buildings/:id/spots', postSpot);                // { floor, name }
router.patch('/spots/:id', patchSpot);                        // { floor?, name?, archived? }
router.post('/categories', postCategory);                     // { name, severity, departmentId }
router.patch('/categories/:id', patchCategory);               // { name?, severity?, departmentId?, archived? }

export default router;
