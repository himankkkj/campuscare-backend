import { pool } from '../config/database.js';

export async function getHealth(req, res) {
  try {
    await pool.query('select 1');
    res.json({ status: 'ok', database: 'up' });
  } catch {
    res.status(503).json({ status: 'degraded', database: 'down' });
  }
}
