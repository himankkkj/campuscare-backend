import { z } from 'zod';

// Ids and other numbers that go into Postgres `int` columns. Without the max, a number above
// 2,147,483,647 passes validation and then overflows the column: a 500 instead of a clean 400.
const INT4_MAX = 2_147_483_647;
export const dbInt = () => z.number().int().positive().max(INT4_MAX);
// Same, for values that arrive as text (URL params and query strings).
export const dbIntFromText = () => z.coerce.number().int().positive().max(INT4_MAX);
