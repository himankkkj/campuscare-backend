import { Router } from 'express';
import { getCategories, getLocations } from '../controllers/lookup.controller.js';

const router = Router();

router.get('/locations', getLocations);   // GET /api/lookups/locations
router.get('/categories', getCategories); // GET /api/lookups/categories

export default router;
