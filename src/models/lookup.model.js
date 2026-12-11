import { pool } from '../config/database.js';

// Buildings with their spots nested, for the building -> floor -> spot dropdowns.
// Archived ones are left out; a building with no spots yet can't be picked, so it's left out too.
export async function findBuildingsWithSpots() {
  const { rows } = await pool.query(`
    select b.id, b.name,
           json_agg(json_build_object('id', s.id, 'floor', s.floor, 'name', s.name)
                    order by s.floor, s.name) as spots
    from buildings b
    join spots s on s.building_id = b.id and not s.archived
    where not b.archived
    group by b.id
    order by b.name`);
  return rows;
}

export async function findCategories() {
  const { rows } = await pool.query('select id, name, color from categories where not archived order by name');
  return rows;
}

export async function findDepartments() {
  const { rows } = await pool.query('select id, name from departments order by name');
  return rows;
}
