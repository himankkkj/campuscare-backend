import { z } from 'zod';

// Ids and other numbers that go into Postgres `int` columns. Without the max, a number above
// 2,147,483,647 passes validation and then overflows the column: a 500 instead of a clean 400.
const INT4_MAX = 2_147_483_647;
export const dbInt = () => z.number().int().positive().max(INT4_MAX);
// Same, for values that arrive as text (URL params and query strings).
export const dbIntFromText = () => z.coerce.number().int().positive().max(INT4_MAX);

// A photo object path the client uploads: "<random uuid>/<random uuid>.webp". The folder is random,
// NOT the user id, so the public photo URL can't reveal who posted an anonymous issue. (Who posted
// stays in the DB's reporter_id, which is never sent to other users.) This only checks the shape;
// a path belongs to one issue via a unique constraint, so it can't be reattached to another post.
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const PHOTO_PATH = new RegExp(`^${UUID}/${UUID}\\.webp$`);
export const isPhotoPath = (p) => PHOTO_PATH.test(p);
// A unique-violation on issue_photos.path = the photo is already attached to another issue.
export const isDuplicatePhoto = (err) => err.code === '23505' && err.constraint === 'issue_photos_path_key';
