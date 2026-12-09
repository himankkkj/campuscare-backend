import { pool } from '../config/database.js';

export async function findUserById(id) {
  const { rows } = await pool.query(
    'select id, email, name, role, banned_at from users where id = $1',
    [id],
  );
  return rows[0] ?? null;
}
