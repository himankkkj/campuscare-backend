import { pool } from '../config/database.js';

// Buildings with their spots nested, for the building -> floor -> spot dropdowns.
export async function findBuildingsWithSpots() {
  const { rows } = await pool.query(`
    select b.id, b.name,
           json_agg(json_build_object('id', s.id, 'floor', s.floor, 'name', s.name)
                    order by s.floor, s.name) as spots
    from buildings b
    join spots s on s.building_id = b.id
    group by b.id
    order by b.name`);
  return rows;
}

export async function findCategories() {
  const { rows } = await pool.query('select id, name from categories order by name');
  return rows;
}

export async function findDepartments() {
  const { rows } = await pool.query('select id, name from departments order by name');
  return rows;
}
