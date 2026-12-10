import { Router } from 'express';
import { getCategories, getDepartments, getLocations } from '../controllers/lookup.controller.js';

const router = Router();

router.get('/locations', getLocations);   // GET /api/lookups/locations
router.get('/categories', getCategories); // GET /api/lookups/categories
router.get('/departments', getDepartments); // GET /api/lookups/departments

export default router;
