import { parseStudentId } from '../services/student-id.service.js';

export function getMe(req, res) {
  const { id, email, name, role, banned_at } = req.user;
  res.json({ id, email, name, role, banned: banned_at !== null, student: parseStudentId(email) });
}
