// What a night's scan finally covered, and whether the night was healthy (plan 2026-11-18).
//
// Every expected list ends in one state: complete, browser_read, browser_pending, external_down or failed. The night
// verdict is a conjunction: every check runs, and an external cause excuses only the one item it explains. The same
// code serves `scan coverage` (health.sh), the daily receipt and the 14-night replay. Nothing here writes.
export const LIST_STATES = Object.freeze(['complete', 'browser_read', 'browser_pending', 'external_down', 'failed']);
export const STREAK_NIGHTS = 3;
export const DEFAULT_MAX_EXTERNAL_DOWN = 5;
// Stop reasons that name something outside this system. An adapter failure is ours, so it is not one of them.
export const DEFAULT_EXTERNAL_STOPS = Object.freeze(['jev_unavailable', 'company_size_pending']);
const BROWSER_DETAIL = 'browser read';
const BROWSER_FAILED = 'browser read failed:';
const BROWSER_ONLY_PREFIX = 'browser-only:';
const INFO_ALERTS = new Set(['browser_planned', 'removed_from_config']);
const STREAK_ALERTS = new Set(['drop', 'zero', 'quarantined']);
const SHRINK_ALERTS = new Set(['drop', 'zero']);
const NAMES_SHOWN = 8;

// A warning that has lasted STREAK_NIGHTS is a problem; an alert nobody classified is a problem from the start.
export function alertSeverity(alert, { nights = 1 } = {}) {
  if (!alert) return null;
  if (INFO_ALERTS.has(alert)) return 'info';
  if (STREAK_ALERTS.has(alert)) return nights >= STREAK_NIGHTS ? 'fail' : 'warn';
  return 'fail';
}
export const isPlannedBrowser = (item) => item?.plannedBrowserRead === true || String(item?.partition ?? '').startsWith(BROWSER_ONLY_PREFIX);

// The night a run belongs to: the date in its daily id, else its start moved back half a day (a 21:00 local run starts
// after midnight UTC).
export function nightOf({ run_id: runId, started_at: startedAt }) {
  const named = /^daily-(\d{4}-\d{2}-\d{2})-/.exec(runId ?? '');
  return named ? named[1] : new Date(Date.parse(startedAt) - 43_200_000).toISOString().slice(0, 10);
}
// Nights in a row, tonight included. `rows` are earlier runs, newest first; a night is judged by its latest run.
export function consecutiveNights(rows, tonight, holds) {
  const judged = new Set([tonight]);
  let nights = 1;
  for (const row of rows) {
    const night = nightOf(row);
    if (judged.has(night)) continue;
    judged.add(night);
    if (!holds(row)) break;
    nights += 1;
  }
  return nights;
}
// Calendar-like nights touched between two instants; a run starting a few minutes earlier than yesterday still counts.
export const nightsSince = (first, now) => Math.floor((Math.max(0, Date.parse(now) - Date.parse(first)) + 43_200_000) / 86_400_000) + 1;

const hasTable = (db, name) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
// Receipts written before 2026-11-18 used `cap` for every unfinished read and `partial` for a quarantined row.
function alertOf(row) {
  if (row.alert === 'cap') return 'incomplete';
  if (row.alert === 'partial' && row.quarantined > 0 && !row.truncated) return 'quarantined';
  if (row.status === 'error' && isPlannedBrowser(row)) return 'browser_planned';
  return row.alert ?? null;
}

function browserResults(db, scanRunId) {
  const runs = db.prepare(`SELECT run_id FROM runs WHERE kind='scan' AND length(receipt_json)<200000 AND json_valid(receipt_json)
    AND json_extract(receipt_json,'$.browserList') IS NOT NULL AND json_extract(receipt_json,'$.forScanRunId')=?`).all(scanRunId);
  const read = db.prepare('SELECT partition,status,count,detail FROM run_sources WHERE run_id=?');
  const results = new Map();
  for (const { run_id: runId } of runs) for (const row of read.all(runId)) {
    const failed = row.status === 'error' || String(row.detail ?? '').startsWith(BROWSER_FAILED);
    if (!failed || !results.has(row.partition)) results.set(row.partition, { failed, count: row.count, reason: failed ? String(row.detail ?? '').slice(BROWSER_FAILED.length).trim() : null });
  }
  return results;
}

function externalNights(db, row, tonight, history) {
  const failedFor = new Set(db.prepare(`SELECT json_extract(r.receipt_json,'$.forScanRunId') scan FROM run_sources s JOIN runs r ON r.run_id=s.run_id
    WHERE s.source=? AND s.partition=? AND s.status='error' AND s.detail LIKE ? AND json_valid(r.receipt_json)`).all(row.source, row.partition, `${BROWSER_FAILED}%`).map((item) => item.scan));
  return consecutiveNights(history, tonight, (earlier) => failedFor.has(earlier.run_id));
}

function stateOf(row, alert, browser) {
  if (browser) return browser.failed ? 'external_down' : 'browser_read';
  if (alert === 'browser_planned') return 'browser_pending';
  if (['ok', 'empty'].includes(row.status) || alert === 'quarantined') return 'complete';
  // Only a CareerOps company list can be read by hand (`scan failed-lists`).
  if (row.source === 'careerops' && row.partition !== 'all' && ['error', 'partial'].includes(row.status)) return 'browser_pending';
  return 'failed';
}

export function listCoverage(db, { scanRunId, now = new Date().toISOString() }) {
  const counts = Object.fromEntries(LIST_STATES.map((state) => [state, 0]));
  const scan = db.prepare('SELECT run_id,started_at,status FROM runs WHERE run_id=?').get(scanRunId);
  if (!scan) return { scanRunId, found: false, counts, lists: [] };
  const rows = db.prepare(`SELECT * FROM run_sources WHERE run_id=? AND status<>'retired' AND (expected=1 OR (partition='all' AND status='error')) ORDER BY source,partition`).all(scanRunId);
  const browser = browserResults(db, scanRunId);
  const tonight = nightOf(scan);
  const historyOf = db.prepare(`SELECT s.run_id,s.status,s.alert,s.quarantined,s.truncated,r.started_at FROM run_sources s JOIN runs r ON r.run_id=s.run_id
    WHERE s.source=? AND s.partition=? AND r.kind='scan' AND r.started_at<? AND COALESCE(s.detail,'') NOT LIKE ? ORDER BY r.started_at DESC`);
  const quarantineTable = hasTable(db, 'quarantined_listings');
  const openRows = quarantineTable ? db.prepare('SELECT MIN(first_seen_at) first_seen,COUNT(*) n FROM quarantined_listings WHERE source=? AND partition=? AND resolved_at IS NULL') : null;
  const lists = rows.map((row) => {
    const alert = alertOf(row);
    const result = browser.get(row.partition);
    const state = stateOf(row, alert, result);
    counts[state] += 1;
    const entry = { source: row.source, partition: row.partition, state, status: row.status, alert, count: row.count };
    const history = () => historyOf.all(row.source, row.partition, scan.started_at, `${BROWSER_DETAIL}%`);
    let nights = 1;
    if (state === 'external_down') {
      nights = externalNights(db, row, tonight, history());
      entry.reason = result.reason;
    } else if (alert === 'quarantined') {
      nights = consecutiveNights(history(), tonight, (earlier) => earlier.quarantined > 0);
      const open = openRows?.get(row.source, row.partition);
      if (open?.n) { entry.quarantineOpen = open.n; nights = Math.max(nights, nightsSince(open.first_seen, now)); }
    } else if (SHRINK_ALERTS.has(alert)) {
      nights = consecutiveNights(history(), tonight, (earlier) => SHRINK_ALERTS.has(earlier.alert));
    } else if (state !== 'complete' && row.detail) entry.reason = row.detail;
    if (result && !result.failed) entry.browserCount = result.count;
    entry.nights = nights;
    entry.severity = ['browser_read', 'external_down'].includes(state) ? null : alertSeverity(alert, { nights });
    return entry;
  });
  return { scanRunId, found: true, scanStatus: scan.status, counts, lists };
}

// What the daily receipt stores: the totals and every list that is not simply complete.
export function coverageSummary(db, { scanRunId, now }) {
  const coverage = listCoverage(db, { scanRunId, now });
  if (!coverage.found) return null;
  return { scan_run_id: scanRunId, updated_at: now, counts: coverage.counts,
    lists: coverage.lists.filter((list) => list.state !== 'complete' || list.alert).map(({ source, partition, state, alert, severity, nights, reason, browserCount }) => (
      { source, partition, state, alert, severity, nights, ...(reason ? { reason } : {}), ...(browserCount != null ? { browserCount } : {}) })) };
}

const names = (lists, describe = (list) => list.partition) => `${lists.slice(0, NAMES_SHOWN).map(describe).join('、')}${lists.length > NAMES_SHOWN ? ` 等 ${lists.length} 个` : ''}`;
const parse = (text) => { try { return JSON.parse(text ?? '{}') ?? {}; } catch { return {}; } };

function stillOpenFilter(db, now) {
  const read = db.prepare('SELECT state,code,next_due FROM reviews WHERE posting_id=?');
  return {
    breach: (item) => { const row = read.get(item.postingId); return Boolean(row) && ['due', 'held', 'failed'].includes(row.state) && (row.next_due == null || row.next_due <= now); },
    failure: (item) => { const row = read.get(item.postingId); return Boolean(row) && (row.state === 'failed' || row.code === 'system_failure' && row.state !== 'done'); },
  };
}

// `reviewActive`: the bound nightly review is alive, so work it still owes is pending instead of failed.
// `live`: compare the receipt's review rows with their current state (health.sh); a replay of an old night leaves it off.
export function nightVerdict(db, { dailyRunId, now = new Date().toISOString(), reviewActive = false, live = false, externalStops = DEFAULT_EXTERNAL_STOPS, maxExternalDown = DEFAULT_MAX_EXTERNAL_DOWN }) {
  const failures = []; const pending = []; const externals = []; const warnings = []; const passes = [];
  const fail = (code, text) => failures.push({ code, text });
  const owed = (code, text) => (reviewActive ? pending : failures).push({ code, text });
  const row = db.prepare("SELECT run_id,status,receipt_json FROM runs WHERE run_id=? AND kind='daily'").get(dailyRunId);
  if (!row) { fail('no_receipt', `没有每日运行收据 ${dailyRunId}`); return { runId: dailyRunId, verdict: 'unhealthy', failures, pending, externals, warnings, passes, coverage: null }; }
  const receipt = parse(row.receipt_json);
  const stages = Array.isArray(receipt.stages) ? receipt.stages : [];
  const stage = (name) => stages.find((item) => item?.name === name);

  // Scan: the step itself, then every list.
  const scanStage = stage('scan');
  let coverage = null;
  if (!scanStage) fail('stage_scan', '扫描步骤没有记录');
  else {
    if (!['ok', 'partial'].includes(scanStage.status)) fail('stage_scan', `扫描步骤状态为 ${scanStage.status}${scanStage.receipt?.error ? `：${String(scanStage.receipt.error).slice(0, 200)}` : ''}`);
    if (scanStage.runId) coverage = listCoverage(db, { scanRunId: scanStage.runId, now });
    if (coverage && !coverage.found) coverage = null;
  }
  if (coverage) {
    const byState = (state) => coverage.lists.filter((list) => list.state === state);
    const failed = byState('failed');
    if (failed.length) fail('lists_failed', `${failed.length} 个列表没读到，也没有解释：${names(failed, (list) => `${list.partition}（${list.alert ?? list.status}）`)}`);
    const unread = byState('browser_pending');
    if (unread.length) owed('lists_unread', `${unread.length} 个列表等浏览器补读：${names(unread, (list) => `${list.partition}（${list.alert ?? list.status}）`)}`);
    const down = byState('external_down');
    if (down.length > maxExternalDown) fail('external_mass', `${down.length} 个列表浏览器也读不了，超过 ${maxExternalDown} 个，按大面积故障算：${names(down)}`);
    else for (const list of down) {
      if (list.nights >= STREAK_NIGHTS) fail('external_too_long', `${list.partition} 连续 ${list.nights} 晚读不了：${list.reason ?? ''}`);
      else externals.push({ code: 'list_external', text: `${list.partition} 今晚读不了（第 ${list.nights} 晚）：${list.reason ?? ''}` });
    }
    for (const list of byState('complete')) {
      if (list.severity === 'fail') {
        if (list.alert === 'quarantined') fail('quarantine_unrecovered', `${list.partition} 的隔离行连续 ${list.nights} 晚未恢复`);
        else if (SHRINK_ALERTS.has(list.alert)) fail('list_shrinking', `${list.partition} 条数连续 ${list.nights} 晚异常（${list.alert}）`);
        else fail('list_alert', `${list.partition} 告警 ${list.alert}`);
      } else if (list.severity === 'warn') warnings.push({ code: `list_${list.alert}`, text: `${list.partition}：${list.alert}（第 ${list.nights} 晚）` });
    }
    const readByBrowser = byState('browser_read');
    if (readByBrowser.length) passes.push({ code: 'browser_read', text: `浏览器已补读 ${readByBrowser.length} 个列表` });
  }

  // Review: every cause is judged on its own.
  const reviewStage = stage('review');
  const review = reviewStage?.receipt ?? {};
  if (!reviewStage) fail('stage_review', '复核步骤没有记录');
  else if (!['ok', 'partial'].includes(reviewStage.status)) fail('stage_review', `复核步骤状态为 ${reviewStage.status}${review.stop_reason ? `（${review.stop_reason}）` : ''}`);
  else {
    const stop = review.stop_reason;
    if (stop && externalStops.includes(stop)) externals.push({ code: 'review_stop', text: `复核因外部原因停止：${stop}` });
    else if (stop) fail('review_stop', `复核停止原因：${stop}`);
    const open = live ? stillOpenFilter(db, now) : null;
    const rawBreaches = review.breaches ?? [];
    const legacy = review.breach_rule == null;
    const systemRows = legacy ? rawBreaches.filter((item) => item.code === 'system_failure') : review.system_failures ?? [];
    const breachRows = legacy ? rawBreaches.filter((item) => item.code !== 'system_failure') : rawBreaches;
    const systems = open ? systemRows.filter(open.failure) : systemRows;
    if (systems.length) owed('review_system_failure', `${systems.length} 条岗位复核系统失败`);
    if (legacy) { if (breachRows.length) warnings.push({ code: 'legacy_breach', text: `旧收据记了 ${breachRows.length} 条超期，其中可能含等待重试的行，无法区分` }); }
    else {
      const breaches = open ? breachRows.filter(open.breach) : breachRows;
      if (breaches.length) owed('review_breach', `${breaches.length} 条岗位到期超过服务目标仍未处理`);
    }
    if (reviewStage.status === 'partial' && !stop && !rawBreaches.length && !systemRows.length) fail('review_partial', '复核部分完成，收据没有写明原因');
  }

  // Every other stage (mail, annotate, report, prune, finalization) must simply have worked.
  for (const item of stages) {
    if (!item || ['scan', 'review'].includes(item.name) || item.status === 'ok') continue;
    fail(`stage_${item.name}`, `${item.name} 步骤状态为 ${item.status}`);
  }
  const verdict = failures.length ? 'unhealthy' : pending.length || reviewActive ? 'in_progress' : 'healthy';
  return { runId: dailyRunId, runDate: /^daily-(\d{4}-\d{2}-\d{2})-/.exec(dailyRunId)?.[1] ?? receipt.run_date ?? null, verdict, failures, pending, externals, warnings, passes,
    coverage: coverage ? { scanRunId: coverage.scanRunId, counts: coverage.counts } : null };
}
