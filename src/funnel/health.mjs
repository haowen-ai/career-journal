import { COLD_START } from './contract.mjs';
import { fetchAtsBoard } from '../scan/sources/ats-boards.mjs';
import { simplifyUrls } from '../scan/sources/simplify.mjs';
import { redact } from '../runtime/redact.mjs';
import { alertSeverity, consecutiveNights, isPlannedBrowser, nightOf, nightsSince } from './coverage.mjs';
import { openQuarantine } from './quarantine.mjs';

const keyOf = (item) => `${item.source}\0${item.partition}`;
const KEYWORD_SEARCH = /^keyword search\b/;
const attempted = (status) => ['ok', 'empty', 'partial', 'error'].includes(status);
export function buildExpectedManifest(profile, { careerOpsPartitions = [] } = {}) {
  const manifest = [];
  const expected = profile.sources?.expected ?? [];
  if (expected.includes('atsBoards')) for (const entry of profile.sources.atsBoards ?? []) manifest.push({ source: entry.ats, partition: `${entry.ats}:${entry.board}` });
  if (expected.includes('careerops')) for (const partition of careerOpsPartitions.length ? careerOpsPartitions : ['all']) manifest.push({ source: 'careerops', partition });
  if (expected.includes('simplify')) {
    const urls = simplifyUrls(profile.sources.simplify);
    for (const [index] of urls.entries()) manifest.push({ source: 'simplify', partition: `simplify:${index + 1}` });
    if (!urls.length) manifest.push({ source: 'simplify', partition: 'all' });
  }
  return [...new Map(manifest.map((item) => [keyOf(item), item])).values()];
}

export function assessSourceHealth(db, { runId, now, manifest, reported, baselineDays = 7 }) {
  const expected = new Map(manifest.map((item) => [keyOf(item), item]));
  const sources = new Map(reported.map((item) => [keyOf(item), item]));
  const previous = db.prepare('SELECT * FROM expected_partitions').all();
  for (const item of manifest) db.prepare(`INSERT INTO expected_partitions (source,partition,first_expected,last_expected,retired_at)
    VALUES (?,?,?,?,NULL) ON CONFLICT(source,partition) DO UPDATE SET last_expected=excluded.last_expected,retired_at=NULL`)
    .run(item.source, item.partition, now, now);
  for (const old of previous) if (!expected.has(keyOf(old)) && !old.retired_at) {
    db.prepare('UPDATE expected_partitions SET retired_at=? WHERE source=? AND partition=?').run(now, old.source, old.partition);
    sources.set(keyOf(old), { source: old.source, partition: old.partition, status: 'retired', count: 0, rawCount: 0, alert: 'removed_from_config' });
  }
  for (const item of manifest) if (!sources.has(keyOf(item))) sources.set(keyOf(item), { ...item, status: 'stale', count: 0, rawCount: 0 });
  const results = [];
  for (const item of sources.values()) {
    const isExpected = expected.has(keyOf(item));
    // A browser read of a failed list (src/scan/browser-list.mjs) is not a fetch attempt: it is left
    // out, so the fail streak, the cold start and the baseline describe the provider alone.
    const history = db.prepare(`SELECT rs.*,r.started_at FROM run_sources rs JOIN runs r ON r.run_id=rs.run_id
      WHERE rs.source=? AND rs.partition=? AND rs.run_id<>? AND NOT (json_valid(r.receipt_json) AND json_extract(r.receipt_json,'$.browserList') IS NOT NULL)
      ORDER BY r.started_at DESC`).all(item.source, item.partition, runId);
    const registry = db.prepare('SELECT first_expected FROM expected_partitions WHERE source=? AND partition=?').get(item.source, item.partition);
    const attempts = history.filter((row) => attempted(row.status)).length + Number(attempted(item.status));
    const coldStart = isExpected && attempts < COLD_START.censuses && Date.parse(now) - Date.parse(registry.first_expected) < COLD_START.days * 86_400_000;
    // A keyword search of a big board (detail "keyword search …") counts student hits, a whole-board
    // read counts every job: only censuses of the same kind form this one's baseline.
    const sameKind = (row) => KEYWORD_SEARCH.test(row.detail ?? '') === KEYWORD_SEARCH.test(item.detail ?? '');
    // An early-stopped read (plan 2026-11-14 v3.1) counts only the newest rows: it never feeds the baseline.
    const counts = history.filter((row) => ['ok', 'empty'].includes(row.status) && sameKind(row) && (row.collection_mode ?? 'full') === 'full' && Date.parse(row.started_at) >= Date.parse(now) - baselineDays * 86_400_000).map((row) => row.count).sort((a, b) => a - b);
    const earlyStopped = item.collectionMode === 'early_stopped';
    const baseline = counts.length ? Math.round((counts[Math.floor((counts.length - 1) / 2)] + counts[Math.ceil((counts.length - 1) / 2)]) / 2) : null;
    let status = item.status;
    let alert = item.alert ?? null;
    const count = item.count ?? 0;
    // A list read in part, for any reason (a real cap is still marked capDetected on the item).
    // Quarantined rows keep the list `partial`, so it earns no full-read mark or watermark, but they only warn.
    const openRows = openQuarantine(db, item.source, item.partition);
    if (isPlannedBrowser(item) && status === 'error') alert = 'browser_planned';
    else if (item.truncated || item.capDetected) { status = 'partial'; alert = 'incomplete'; }
    else if (status === 'error') alert = 'error';
    else if (status === 'partial') alert = 'partial';
    else if (['ok', 'empty'].includes(status) && (item.quarantined > 0 || openRows.length)) { status = 'partial'; alert = 'quarantined'; }
    else if (['disabled', 'skipped'].includes(status)) { if (isExpected) { status = 'disabled'; alert = 'disabled'; } }
    else if (status === 'stale') alert = history.some((row) => ['ok', 'empty'].includes(row.status)) ? 'missing' : 'never_reported';
    else if (['ok', 'empty'].includes(status) && earlyStopped) {
      // Read successfully up to a proven early stop: no zero/drop/sample comparison tonight.
      status = count === 0 ? 'empty' : 'ok';
    }
    else if (['ok', 'empty'].includes(status)) {
      status = count === 0 ? 'empty' : 'ok';
      // A big board can truly have no student roles; a keyword search reports zero without alarm
      // until a search of the same board has found some before.
      if (count === 0 && !coldStart && isExpected && (!KEYWORD_SEARCH.test(item.detail ?? '') || counts.some((value) => value > 0))) alert = 'zero';
      else if (baseline != null && count < 0.5 * baseline) alert = 'drop';
      const sample = db.prepare('SELECT status FROM source_samples WHERE partition=? AND sampled_at<=? ORDER BY sampled_at DESC LIMIT 1').get(item.partition, now);
      if (sample?.status === 'sample_mismatch') alert = 'sample_mismatch';
    }
    // Runs in a row (this one included) that ended in an error or a capped/partial list, so a
    // board that has failed for a week is not read as tonight's one-off.
    const failed = (row) => row.status === 'error' || (row.status === 'partial' && Boolean(row.truncated));
    let failStreak = 0;
    if (failed({ status, truncated: item.truncated || item.capDetected })) {
      failStreak = 1;
      for (const row of history) { if (!failed(row)) break; failStreak += 1; }
    }
    // Nights in a row for the alerts that only warn at first; the third makes them a problem.
    const tonight = nightOf({ run_id: runId, started_at: now });
    let alertNights = 1;
    if (alert === 'quarantined') alertNights = openRows.length ? Math.max(...openRows.map((row) => nightsSince(row.first_seen_at, now))) : 1;
    else if (['drop', 'zero'].includes(alert)) alertNights = consecutiveNights(history, tonight, (row) => ['drop', 'zero'].includes(row.alert));
    const severity = alertSeverity(alert, { nights: alertNights });
    const result = { ...item, status, count, rawCount: item.rawCount ?? count, baseline, alert, coldStart, failStreak, severity,
      ...(alert === 'quarantined' ? { quarantineNights: alertNights, quarantineOpen: openRows.length } : {}),
      ...(['drop', 'zero'].includes(alert) ? { alertNights } : {}) };
    if (result.detail) result.detail = redact(result.detail);
    db.prepare(`INSERT INTO run_sources (run_id,source,partition,status,count,errors,truncated,expected,detail,baseline,alert,raw_count,quarantined,collection_mode)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(run_id,source,partition) DO UPDATE SET status=excluded.status,count=excluded.count,
      errors=excluded.errors,truncated=excluded.truncated,expected=excluded.expected,detail=excluded.detail,baseline=excluded.baseline,
      alert=excluded.alert,raw_count=excluded.raw_count,quarantined=excluded.quarantined,collection_mode=excluded.collection_mode`)
      .run(runId, item.source, item.partition, status, count, Number(status === 'error'), Number(Boolean(item.truncated || item.capDetected)), Number(isExpected), result.detail ?? '', baseline, alert, result.rawCount, item.quarantined ?? 0,
        earlyStopped && ['ok', 'empty'].includes(status) ? 'early_stopped' : 'full');
    results.push(result);
  }
  return results;
}

export async function sampleOfficialBoards(db, { now, partitions, fetchImpl, sampleSize = 5, everyDays = 7 }) {
  const samples = [];
  for (const entry of partitions) {
    if (samples.length >= sampleSize) break;
    const ats = entry.ats ?? entry.partition.split(':')[0];
    if (!['greenhouse', 'lever', 'ashby'].includes(ats)) continue;
    const last = db.prepare('SELECT sampled_at FROM source_samples WHERE partition=? ORDER BY sampled_at DESC LIMIT 1').get(entry.partition);
    if (last && Date.parse(now) - Date.parse(last.sampled_at) < everyDays * 86_400_000) continue;
    const census = db.prepare(`SELECT rs.count FROM run_sources rs JOIN runs r ON rs.run_id=r.run_id
      WHERE rs.partition=? AND rs.status IN ('ok','empty','partial') AND rs.collection_mode='full' AND r.started_at<=? ORDER BY r.started_at DESC LIMIT 1`).get(entry.partition, now);
    let boardCount = null;
    let status = 'error';
    try {
      const result = await fetchAtsBoard({ ats, board: entry.board ?? entry.partition.slice(entry.partition.indexOf(':') + 1) }, fetchImpl);
      boardCount = result.roles.length;
      status = census && census.count < boardCount * 0.9 ? 'sample_mismatch' : 'ok';
    } catch { /* Failed samples are recorded, never counted as empty boards. */ }
    const result = { partition: entry.partition, boardCount, censusCount: census?.count ?? null, status };
    db.prepare('INSERT OR REPLACE INTO source_samples (partition,sampled_at,board_count,census_count,status) VALUES (?,?,?,?,?)')
      .run(result.partition, now, boardCount, result.censusCount, status);
    samples.push(result);
  }
  return samples;
}
