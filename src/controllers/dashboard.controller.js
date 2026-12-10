import { findDashboard } from '../models/dashboard.model.js';

// Public: no sign-in. Aggregates only. Cached for a minute so a link shared across campus (or a
// CDN in front) doesn't recompute it for every visitor.
export async function getDashboard(req, res) {
  res.set('Cache-Control', 'public, max-age=60');
  res.json(await findDashboard());
}
