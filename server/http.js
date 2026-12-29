import { get } from './db.js';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; this.expose = true; }
}
export const bad = m => new HttpError(400, m);
// Fetch a row only if it belongs to the signed-in user.
export function owned(table, id, req) {
  const row = get(`SELECT * FROM ${table} WHERE id=? AND user_id=?`, String(id), req.user.id);
  if (!row) throw new HttpError(404, 'Not found');
  return row;
}
