import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_EXTERNAL_STOPS, DEFAULT_MAX_EXTERNAL_DOWN, nightVerdict } from '../funnel/coverage.mjs';
import { localDateFor } from './run.mjs';

export const HEALTH_DEFAULTS = Object.freeze({
  receiptMaxAgeDays: 1, // the latest daily receipt is for today or at most this many days earlier
  runStaleMinutes: 10, // a running row without a heartbeat for this long is dead
  dbMaxMb: 4096,
  walMaxMb: 1024, // a larger write-ahead log means checkpoints are blocked by an open reader
  dbGrowthPct: 110, // the DB may grow to this percentage of its size baselineDays ago
  baselineDays: 7,
  historyKeep: 90,
  externalStops: DEFAULT_EXTERNAL_STOPS,
  externalHoldCodes: Object.freeze(['external_signin_wall', 'external_page_unavailable']),
  externalDueErrors: Object.freeze(['company_size_pending']),
  maxExternalLists: DEFAULT_MAX_EXTERNAL_DOWN,
});

export function healthSettings(config) {
  const settings = { ...HEALTH_DEFAULTS, ...(config.daily?.health ?? {}) };
  for (const key of ['receiptMaxAgeDays', 'runStaleMinutes', 'dbMaxMb', 'walMaxMb', 'dbGrowthPct', 'baselineDays', 'historyKeep', 'maxExternalLists']) {
    if (!Number.isFinite(settings[key]) || settings[key] < 0) throw new Error(`daily.health.${key} must be a nonnegative number`);
  }
  for (const key of ['externalStops', 'externalHoldCodes', 'externalDueErrors']) {
    if (!Array.isArray(settings[key]) || settings[key].some((item) => typeof item !== 'string')) throw new Error(`daily.health.${key} must be a list of codes`);
  }
  return settings;
}

const placeholders = (list) => list.map(() => '?').join(',') || "''";
const minus = (date, days) => new Date(Date.parse(`${date}T12:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
const mb = (bytes) => Math.floor(bytes / 1048576);

// The generic nightly health checks (read-only on the database): runs still going or interrupted, the latest daily
// receipt's age and night verdict, owed reviews, holds, leases, duplicate submissions, and the database size trend.
// Read-only: nothing is written unless recordSize (--record-size) appends today's size to the history the trend reads.
// Exit 0 healthy, 1 a problem, 3 still running (judge again later).
export async function dailyHealth(db, { root, dbFile, timezone, settings, now = new Date(), recordSize = false }) {
  const items = [];
  const push = (kind, code, text) => items.push({ kind, code, text });
  const nowIso = now.toISOString();
  let inProgress = false;
  let activeDaily = null;
  const owed = (code, text) => push(inProgress ? 'pending' : 'failure', code, text);

  for (const run of db.prepare("SELECT run_id, parent_run_id, heartbeat_at FROM runs WHERE status='running'").all()) {
    const age = Math.floor((now - Date.parse(run.heartbeat_at)) / 60000);
    if (age < settings.runStaleMinutes) {
      inProgress = true;
      activeDaily = run.parent_run_id ?? activeDaily;
      push('pending', 'run_active', `run ${run.run_id} is still running (heartbeat ${age} min ago)`);
    } else push('failure', 'run_interrupted', `run ${run.run_id} is marked running but has had no heartbeat for ${age} min (interrupted)`);
  }

  const today = localDateFor(now, timezone);
  const latest = db.prepare(`SELECT run_id, status, coalesce(json_extract(receipt_json,'$.run_date'), substr(run_id,7,10)) run_date
    FROM runs WHERE kind='daily' ORDER BY started_at DESC LIMIT 1`).get();
  if (!latest) push('failure', 'no_receipt', 'no daily receipt yet');
  else {
    if (latest.run_date < minus(today, settings.receiptMaxAgeDays)) push('failure', 'receipt_old', `the latest receipt is ${latest.run_id} (${latest.run_date}); tonight's run left no receipt`);
    if (activeDaily && activeDaily !== latest.run_id) push('pending', 'receipt_pending', `tonight's receipt (${activeDaily}) is not written yet; the latest one is from the previous run`);
    else {
      const verdict = nightVerdict(db, { dailyRunId: latest.run_id, now: nowIso, reviewActive: inProgress, live: true,
        externalStops: settings.externalStops, maxExternalDown: settings.maxExternalLists });
      if (verdict.verdict === 'healthy') push('pass', 'night', `receipt ${latest.run_id}: scan, review, mail and cleanup are healthy (status ${latest.status})`);
      for (const [kind, list] of [['failure', verdict.failures], ['pending', verdict.pending], ['external', verdict.externals], ['warning', verdict.warnings], ['pass', verdict.passes]]) {
        for (const entry of list) push(kind, entry.code, entry.text);
      }
    }
  }

  const due = db.prepare(`SELECT count(*) n FROM reviews WHERE state='due' AND (next_due IS NULL OR next_due <= ?)
    AND coalesce(last_error,'') NOT IN (${placeholders(settings.externalDueErrors)}) AND coalesce(code,'') <> 'superseded_by_user' AND coalesce(hold_owner,'') <> 'user'
    AND posting_id NOT IN (SELECT p.id FROM postings p JOIN applications a ON a.id=p.application_id WHERE a.status NOT IN ('lead','withdrawn'))
    AND posting_id NOT IN (SELECT posting_id FROM observations GROUP BY posting_id HAVING max(listed)=0)`).get(nowIso, ...settings.externalDueErrors).n;
  const waiting = db.prepare("SELECT count(*) n FROM reviews WHERE state='due' AND next_due > ?").get(nowIso).n;
  if (!due) push('pass', 'due', `no reviews due (${waiting} waiting for a retry)`);
  else owed('due', `${due} reviews are due and not done (${waiting} more waiting for a retry)`);
  for (const row of db.prepare(`SELECT last_error code, count(*) n FROM reviews WHERE state='due' AND last_error IN (${placeholders(settings.externalDueErrors)}) GROUP BY 1`)
    .all(...settings.externalDueErrors)) push('external', 'due_external', `${row.n} reviews wait for an external answer (${row.code})`);

  const holds = db.prepare(`SELECT coalesce(code,'(no code)') code, count(*) n FROM reviews WHERE state='held'
    AND coalesce(code,'') NOT IN (${placeholders(settings.externalHoldCodes)}) AND coalesce(hold_owner,'') <> 'user' GROUP BY 1 ORDER BY 2 DESC`).all(...settings.externalHoldCodes);
  if (!holds.length) push('pass', 'holds', 'no held reviews (sign-in walls aside)');
  for (const row of holds) owed('held', `${row.n} reviews held and not handled (${row.code})`);
  for (const row of db.prepare(`SELECT code, count(*) n FROM reviews WHERE state='held' AND code IN (${placeholders(settings.externalHoldCodes)}) GROUP BY 1`)
    .all(...settings.externalHoldCodes)) push('external', 'held_external', `${row.n} postings need a sign-in or are unavailable (${row.code})`);
  const userHolds = db.prepare(`SELECT count(*) n FROM reviews r JOIN postings p ON p.id=r.posting_id LEFT JOIN applications a ON a.id=p.application_id
    WHERE r.state IN ('held','due') AND r.hold_owner='user' AND coalesce(a.status,'') NOT IN ('applied','assessment','interview','offer','rejected')`).get().n;
  if (userHolds) push('external', 'your_decision', `${userHolds} postings wait for your decision or a browser check`);

  const leases = db.prepare("SELECT count(*) n FROM reviews WHERE state='leased' OR lease_owner IS NOT NULL").get().n;
  if (!leases) push('pass', 'leases', 'no leftover leases');
  else owed('leases', `${leases} reviews are still leased`);

  const duplicates = db.prepare(`SELECT a.company, a.role, a.id, count(*) n FROM application_events e JOIN applications a ON a.id=e.application_id
    WHERE e.event_type IN ('submitted','application_submitted') GROUP BY e.application_id HAVING count(*)>1`).all();
  if (!duplicates.length) push('pass', 'submissions', 'no application has two submitted events');
  for (const row of duplicates) push('failure', 'duplicate_submission', `${row.n} submitted events on one application: ${row.company} — ${row.role} (${row.id})`);

  const size = (await stat(dbFile)).size;
  const wal = await stat(`${dbFile}-wal`).then((info) => info.size, () => 0);
  if (mb(wal) > settings.walMaxMb) push('failure', 'wal', `the write-ahead log is ${mb(wal)} MB (limit ${settings.walMaxMb} MB); a reader is blocking checkpoints`);
  const historyFile = path.join(root, 'health', 'db-size-history.tsv');
  const history = (await readFile(historyFile, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => line.split('\t'))
    .filter(([date, bytes]) => /^\d{4}-\d{2}-\d{2}$/.test(date) && /^\d+$/.test(bytes ?? ''));
  const cutoff = minus(today, settings.baselineDays);
  const base = history.filter(([date]) => date <= cutoff).at(-1);
  if (mb(size) > settings.dbMaxMb) push('failure', 'db_size', `the database is ${mb(size)} MB, over the ${settings.dbMaxMb} MB limit`);
  else if (base && size * 100 > Number(base[1]) * settings.dbGrowthPct) push('failure', 'db_growth', `the database is ${mb(size)} MB, more than ${settings.dbGrowthPct - 100}% larger than on ${base[0]} (${mb(Number(base[1]))} MB)`);
  else push('pass', 'db_size', base ? `database size is normal (${mb(size)} MB; ${mb(Number(base[1]))} MB on ${base[0]})` : `database ${mb(size)} MB (no record from ${settings.baselineDays} days ago yet)`);
  if (recordSize && !history.some(([date]) => date === today)) {
    await mkdir(path.dirname(historyFile), { recursive: true, mode: 0o700 });
    const lines = [...history, [today, String(size)]].slice(-settings.historyKeep).map((row) => row.join('\t'));
    const temporary = `${historyFile}.${process.pid}.tmp`;
    await writeFile(temporary, `${lines.join('\n')}\n`, { mode: 0o600 });
    await rename(temporary, historyFile);
  }

  const count = (kind) => items.filter((item) => item.kind === kind).length;
  const verdict = count('failure') ? 'unhealthy' : inProgress || count('pending') ? 'in_progress' : 'healthy';
  return { verdict, exit: { unhealthy: 1, in_progress: 3, healthy: 0 }[verdict], items,
    counts: { failures: count('failure'), pending: count('pending'), externals: count('external') } };
}
