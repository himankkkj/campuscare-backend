import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { asRole, createTestDb, signUp } from './helpers.js';

const STUDENT = '11111111-1111-1111-1111-111111111111';
const ADMIN = '22222222-2222-2222-2222-222222222222';

const rejects = (promise) => assert.rejects(promise);

describe('sign-up rules (trigger on auth.users)', () => {
  let db;
  before(async () => {
    db = await createTestDb({ seed: false });
    await db.query("insert into admin_invites values ('invited@gmail.com')");
  });

  test('college account becomes a student, email lowercased, name from Google', async () => {
    await signUp(db, STUDENT, '01FE25BCS385@KLETECH.AC.IN', 'Asha');
    const { rows } = await db.query('select email, name, role from users where id = $1', [STUDENT]);
    assert.deepEqual(rows[0], { email: '01fe25bcs385@kletech.ac.in', name: 'Asha', role: 'student' });
  });

  test('a Gmail account without an invite is rejected', async () => {
    await rejects(signUp(db, '33333333-3333-3333-3333-333333333333', 'stranger@gmail.com'));
  });

  test('a look-alike domain is rejected', async () => {
    await rejects(signUp(db, '44444444-4444-4444-4444-444444444444', 'x@kletech.ac.in.evil.com'));
  });

  test('an invited email becomes admin, case-insensitively', async () => {
    await signUp(db, ADMIN, 'Invited@Gmail.com');
    const { rows } = await db.query('select role from users where id = $1', [ADMIN]);
    assert.equal(rows[0].role, 'admin');
  });

  test('invites must be stored lowercase', async () => {
    await rejects(db.query("insert into admin_invites values ('Upper@Case.com')"));
  });
});

describe('row level security', () => {
  let db;
  before(async () => {
    db = await createTestDb();
    await db.query("insert into admin_invites values ('admin@gmail.com')");
    await signUp(db, STUDENT, '01fe25bcs385@kletech.ac.in');
    await signUp(db, ADMIN, 'admin@gmail.com');
  });

  test('logged-out visitors can read lookup lists but no profiles', async () => {
    await asRole(db, null, async () => {
      assert.equal((await db.query('select * from categories')).rows.length, 7);
      assert.equal((await db.query('select * from users')).rows.length, 0);
    });
  });

  test('a student sees only their own profile', async () => {
    await asRole(db, STUDENT, async () => {
      const { rows } = await db.query('select id from users');
      assert.deepEqual(rows, [{ id: STUDENT }]);
    });
  });

  test('a student cannot change lookup lists or touch issues yet', async () => {
    await asRole(db, STUDENT, async () => {
      await rejects(db.query("insert into buildings (name) values ('Hack Block')"));
      await rejects(db.query(
        'insert into issues (title, category_id, spot_id, reporter_id) values ($1, 1, 1, $2)', ['t', STUDENT]));
    });
  });

  test('API roles cannot read the derived views (they would bypass RLS)', async () => {
    await asRole(db, STUDENT, () => rejects(db.query('select * from issue_summary')));
    await asRole(db, null, () => rejects(db.query('select * from department_stats')));
  });

  test('nobody but the backend can read the admin invite list', async () => {
    await asRole(db, ADMIN, async () => {
      assert.equal((await db.query('select * from admin_invites')).rows.length, 0);
    });
  });

  test('an admin can see all profiles and manage lookup lists', async () => {
    await asRole(db, ADMIN, async () => {
      assert.equal((await db.query('select * from users')).rows.length, 2);
      await db.query("insert into buildings (name) values ('New Block')");
    });
  });
});

describe('schema rules and derived data', () => {
  let db;
  before(async () => {
    db = await createTestDb();
    await db.query("insert into admin_invites values ('admin@gmail.com')");
    await signUp(db, STUDENT, '01fe25bcs385@kletech.ac.in');
    await signUp(db, ADMIN, 'admin@gmail.com');
    // Category 2 = Water & Plumbing (severity 5); spot 1 exists in the seed.
    await db.query(`insert into issues (title, category_id, spot_id, reporter_id, department_id, created_at) values
      ('Tap leaking', 2, 1, $1, 2, now() - interval '20 days'),
      ('Flooded floor', 2, 1, $1, 2, now() - interval '5 days')`, [STUDENT]);
    await db.query(`insert into status_changes (issue_id, status, changed_by, changed_at) values
      (2, 'assigned', $1, now() - interval '4 days'),
      (2, 'fixed', $1, now() - interval '2 days')`, [ADMIN]);
    await db.query('insert into upvotes (user_id, issue_id) values ($1, 1), ($2, 1)', [STUDENT, ADMIN]);
  });

  test('the seed loads the placeholder campus', async () => {
    const { rows } = await db.query(`select (select count(*) from buildings)::int b, (select count(*) from spots)::int s,
      (select count(*) from categories)::int c, (select count(*) from departments)::int d`);
    assert.deepEqual(rows[0], { b: 8, s: 168, c: 7, d: 6 });
  });

  test('a student can upvote an issue only once', async () => {
    await rejects(db.query('insert into upvotes (user_id, issue_id) values ($1, 1)', [STUDENT]));
  });

  test('blank titles and comments are rejected', async () => {
    await rejects(db.query('insert into issues (title, category_id, spot_id, reporter_id) values ($1, 1, 1, $2)', ['   ', STUDENT]));
    await rejects(db.query('insert into comments (issue_id, user_id, body) values (1, $1, $2)', [STUDENT, '  ']));
  });

  test('only known statuses are allowed', async () => {
    await rejects(db.query("insert into status_changes (issue_id, status) values (1, 'done')"));
  });

  test('issue_summary derives code, status, upvotes and overdue', async () => {
    const { rows } = await db.query('select code, status, upvotes::int, is_overdue from issue_summary order by id');
    assert.deepEqual(rows, [
      { code: 'CC-0001', status: 'open', upvotes: 2, is_overdue: true },
      { code: 'CC-0002', status: 'fixed', upvotes: 0, is_overdue: false },
    ]);
  });

  test('admin_queue priority = upvotes + days open x 2 + severity', async () => {
    const { rows } = await db.query('select code, priority from admin_queue order by priority desc');
    assert.deepEqual(rows, [
      { code: 'CC-0001', priority: 2 + 20 * 2 + 5 },
      { code: 'CC-0002', priority: 0 + 5 * 2 + 5 },
    ]);
  });

  test('department_stats reports average fix time and overdue count', async () => {
    // Compared in whole hours: the test rows are inserted milliseconds apart.
    const { rows } = await db.query(`select overdue_issues::int,
      round(extract(epoch from avg_fix_time) / 3600)::int as avg_fix_hours
      from department_stats where department = 'Plumbing'`);
    assert.deepEqual(rows[0], { overdue_issues: 1, avg_fix_hours: 72 });
  });
});
