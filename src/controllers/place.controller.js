// Admins manage buildings, their spots, and categories. "Remove" is { archived: true }: hidden from
// the report form, kept on old issues, and undoable with { archived: false }.
import { z } from 'zod';
import { dbInt, dbIntFromText } from './schemas.js';
import { addBuilding, addCategory, addSpot, findPlaces, updateBuilding, updateCategory, updateSpot } from '../models/place.model.js';

const idParam = (req) => dbIntFromText().parse(req.params.id);
const name = z.string().trim().min(2, 'Give it a name of at least 2 letters.').max(60);
const floor = z.number().int().min(-2).max(30);
const severity = z.number().int().min(0).max(10);
const archived = z.boolean();
const departmentId = dbInt();
const color = z.enum(['amber', 'sky', 'emerald', 'violet', 'rose', 'orange', 'teal', 'lime', 'pink', 'indigo']);

// Sends the row, or turns database refusals into messages an admin can act on.
async function save(res, what, label, run, status = 200) {
  try {
    const row = await run();
    if (!row) return res.status(404).json({ error: `That ${what} doesn't exist.` });
    res.status(status).json(row);
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: `There's already a ${what} called "${label}".` });
    if (err.code === '23503') return res.status(400).json({ error: `That ${what === 'category' ? 'department' : 'building'} doesn't exist.` });
    throw err;
  }
}

export async function getPlaces(req, res) {
  res.json(await findPlaces());
}

export async function postBuilding(req, res) {
  const body = z.object({ name }).parse(req.body);
  await save(res, 'building', body.name, () => addBuilding(body.name), 201);
}

export async function patchBuilding(req, res) {
  const body = z.object({ name: name.optional(), archived: archived.optional() }).parse(req.body);
  await save(res, 'building', body.name, () => updateBuilding(idParam(req), body));
}

export async function postSpot(req, res) {
  const body = z.object({ floor, name }).parse(req.body);
  await save(res, 'spot on that floor', body.name, () => addSpot(idParam(req), body), 201);
}

export async function patchSpot(req, res) {
  const body = z.object({ floor: floor.optional(), name: name.optional(), archived: archived.optional() }).parse(req.body);
  await save(res, 'spot on that floor', body.name, () => updateSpot(idParam(req), body));
}

export async function postCategory(req, res) {
  const body = z.object({ name, severity, departmentId, color: color.optional() }).parse(req.body);
  await save(res, 'category', body.name, () => addCategory(body), 201);
}

export async function patchCategory(req, res) {
  const body = z
    .object({ name: name.optional(), severity: severity.optional(), departmentId: departmentId.optional(), archived: archived.optional(), color: color.optional() })
    .parse(req.body);
  await save(res, 'category', body.name, () => updateCategory(idParam(req), body));
}
