-- Placeholder KLE Tech campus. Replace with the real building / spot list before the pilot.

insert into public.departments (name) values
  ('Electrical Maintenance'),
  ('Plumbing'),
  ('Housekeeping'),
  ('Civil & Furniture'),
  ('IT Cell'),
  ('Estate Office');

insert into public.categories (name, severity, department_id)
select c.name, c.severity, d.id
from (values
  ('Electrical',     8, 'Electrical Maintenance'),
  ('Water & Plumbing', 5, 'Plumbing'),
  ('Cleanliness',    3, 'Housekeeping'),
  ('Furniture',      2, 'Civil & Furniture'),
  ('WiFi & IT',      4, 'IT Cell'),
  ('Safety hazard', 10, 'Estate Office'),
  ('Other',          1, 'Estate Office')
) as c(name, severity, dept)
join public.departments d on d.name = c.dept;

insert into public.buildings (name) values
  ('Main Building'),
  ('CSE Block'),
  ('Mechanical Block'),
  ('Civil Block'),
  ('Library'),
  ('Canteen'),
  ('Boys Hostel'),
  ('Girls Hostel');

-- Every building gets the same common spots on each of its floors.
insert into public.spots (building_id, floor, name)
select b.id, f.floor, s.name
from public.buildings b
join (values
  ('Main Building', 3), ('CSE Block', 4), ('Mechanical Block', 3), ('Civil Block', 3),
  ('Library', 2), ('Canteen', 1), ('Boys Hostel', 4), ('Girls Hostel', 4)
) as n(building, floors) on n.building = b.name
cross join lateral generate_series(0, n.floors - 1) as f(floor)
cross join (values
  ('Boys washroom'), ('Girls washroom'), ('Corridor'),
  ('Classroom'), ('Lab'), ('Water cooler'), ('Staircase')
) as s(name);
