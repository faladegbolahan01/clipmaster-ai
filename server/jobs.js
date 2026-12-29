// Small persistent job queue: jobs live in SQLite, so they survive restarts.
import fs from 'node:fs';
import { localPath } from './storage.js';
import { get, all, run, insert, update, uid, now } from './db.js';
import { config } from './config.js';

const handlers = {};
const failures = {};
let active = 0;
export function register(type, handler, onFail) { handlers[type] = handler; failures[type] = onFail; }

export function enqueue(userId, type, target, payload = {}) {
  const dup = get("SELECT id FROM jobs WHERE type=? AND target=? AND status IN ('queued','running')", type, target);
  if (dup) return dup.id;
  const id = uid();
  insert('jobs', { id, user_id: userId, type, target, status: 'queued', progress: 0, stage: 'Waiting', payload: JSON.stringify(payload), created: now(), updated: now() });
  setImmediate(tick);
  return id;
}

async function tick() {
  if (active >= config.concurrency) return;
  const job = get("SELECT * FROM jobs WHERE status='queued' ORDER BY created LIMIT 1");
  if (!job) return;
  active++;
  update('jobs', job.id, { status: 'running', stage: 'Starting', updated: now() });
  let last = 0;
  const progress = (p, stage) => {
    if (!stage && now() - last < 400) return;
    last = now();
    const patch = { progress: Math.max(0, Math.min(1, p)), updated: now() };
    if (stage) patch.stage = stage;
    update('jobs', job.id, patch);
  };
  try {
    const result = await handlers[job.type](job, JSON.parse(job.payload), progress);
    update('jobs', job.id, { status: 'done', progress: 1, stage: 'Done', result: JSON.stringify(result || {}), updated: now() });
  } catch (e) {
    console.error(`[job ${job.type}]`, e.message);
    const message = String(e.message || e).slice(0, 600);
    update('jobs', job.id, { status: 'failed', error: message, updated: now() });
    try { failures[job.type]?.(job, message); } catch (err) { console.error(err); }
  } finally {
    active--;
    setImmediate(tick);
  }
}

export function startWorker() {
  // Drop abandoned partial uploads after three days.
  for (const u of all('SELECT id FROM uploads WHERE created<?', now() - 3 * 864e5)) {
    fs.rmSync(localPath(`uploads/${u.id}.part`), { force: true });
    run('DELETE FROM uploads WHERE id=?', u.id);
  }
  run('DELETE FROM sessions WHERE expires<?', now());
  // A job that was running when the server stopped is re-queued, except YouTube uploads:
  // those are marked failed so that nothing is ever published twice without a new confirmation.
  for (const j of all("SELECT * FROM jobs WHERE status='running'")) {
    if (j.type === 'youtube') {
      run("UPDATE jobs SET status='failed', error=? WHERE id=?", 'Server restarted during upload. Check YouTube Studio before retrying.', j.id);
      run("UPDATE yt_uploads SET status='failed', note=? WHERE id=?", 'Interrupted. Check YouTube Studio before retrying.', j.target);
    } else run("UPDATE jobs SET status='queued' WHERE id=?", j.id);
  }
  for (let i = 0; i < config.concurrency; i++) setImmediate(tick);
}
