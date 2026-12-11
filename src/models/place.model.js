import { pool } from '../config/database.js';

// Everything an admin manages on the "Places & categories" page, archived rows included,
// with how many issues use each (so removing one shows what it affects).
export async function findPlaces() {
  const [buildings, categories] = await Promise.all([
    pool.query(`
      select b.id, b.name, b.archived,
             (select count(*)::int from issues i join spots s on s.id = i.spot_id where s.building_id = b.id) as issues,
             coalesce((select json_agg(json_build_object(
                         'id', s.id, 'floor', s.floor, 'name', s.name, 'archived', s.archived,
                         'issues', (select count(*) from issues i where i.spot_id = s.id))
                       order by s.floor, s.name)
                       from spots s where s.building_id = b.id), '[]') as spots
      from buildings b
      order by b.archived, b.name`),
    pool.query(`
      select c.id, c.name, c.severity, c.color, c.department_id, d.name as department, c.archived,
             (select count(*)::int from issues i where i.category_id = c.id) as issues
      from categories c join departments d on d.id = c.department_id
      order by c.archived, c.name`),
  ]);
  return { buildings: buildings.rows, categories: categories.rows };
}

const one = async (sql, params) => (await pool.query(sql, params)).rows[0];

export const addBuilding = (name) => one('insert into buildings (name) values ($1) returning id, name, archived', [name]);

export const updateBuilding = (id, { name, archived }) =>
  one(
    `update buildings set name = coalesce($2, name), archived = coalesce($3, archived)
     where id = $1 returning id, name, archived`,
    [id, name ?? null, archived ?? null],
  );

export const addSpot = (buildingId, { floor, name }) =>
  one('insert into spots (building_id, floor, name) values ($1, $2, $3) returning id, floor, name, archived', [buildingId, floor, name]);

export const updateSpot = (id, { floor, name, archived }) =>
  one(
    `update spots set floor = coalesce($2, floor), name = coalesce($3, name), archived = coalesce($4, archived)
     where id = $1 returning id, floor, name, archived`,
    [id, floor ?? null, name ?? null, archived ?? null],
  );

export const addCategory = ({ name, severity, departmentId, color }) =>
  one(
    'insert into categories (name, severity, department_id, color) values ($1, $2, $3, $4) returning id, name, severity, color, department_id, archived',
    [name, severity, departmentId, color ?? null],
  );

export const updateCategory = (id, { name, severity, departmentId, archived, color }) =>
  one(
    `update categories set name = coalesce($2, name), severity = coalesce($3, severity),
            department_id = coalesce($4, department_id), archived = coalesce($5, archived), color = coalesce($6, color)
     where id = $1 returning id, name, severity, color, department_id, archived`,
    [id, name ?? null, severity ?? null, departmentId ?? null, archived ?? null, color ?? null],
  );
