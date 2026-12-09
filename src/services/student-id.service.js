// KLE Tech roll numbers look like 01fe25bcs385@kletech.ac.in:
//   25  -> batch joined 2025 (2025-2029)
//   bcs -> b + branch code "cs"
// Derived from the email at read time, so nothing extra is stored (keeps BCNF).

const BRANCHES = {
  cs: 'Computer Science',
  ec: 'Electronics & Communication',
  ee: 'Electrical & Electronics',
  me: 'Mechanical',
  cv: 'Civil',
  ar: 'Architecture',
};

const ROLL = /^\d{2}fe(\d{2})b([a-z]{2,3})\d{3}@/;

export function parseStudentId(email) {
  const m = ROLL.exec(email);
  if (!m) return null; // staff or other email format
  const joined = 2000 + Number(m[1]);
  return {
    batch: `${joined}-${joined + 4}`,
    branch: BRANCHES[m[2]] ?? m[2].toUpperCase(),
  };
}
