// Scan time split by site group, so a slow, rate-limited family (Workday) is reported apart from every other list.
// endMs is when the group's last list finished, measured from the start of the scan (wall time, lists run in
// parallel); fetchMs and ingestMs are summed per list, so they can exceed the wall time.
const WORKDAY = /myworkdayjobs|workday/i;

export function scanGroupOf(item) {
  const family = String(item?.family ?? '');
  if (family) return WORKDAY.test(family) ? 'workday' : 'other';
  return [item?.url, item?.careersUrl, item?.board].some((value) => typeof value === 'string' && WORKDAY.test(value)) ? 'workday' : 'other';
}

export function scanThroughputGroups(reported) {
  const groups = {};
  for (const item of reported ?? []) {
    const name = scanGroupOf(item);
    const group = groups[name] ??= { lists: 0, endMs: null, fetchMs: 0, ingestMs: 0, rateWaitMs: 0, slowestMs: 0 };
    const elapsed = Number.isFinite(item.elapsedMs) ? item.elapsedMs : 0;
    group.lists += 1;
    group.fetchMs += elapsed;
    group.ingestMs += Number.isFinite(item.ingestElapsedMs) ? item.ingestElapsedMs : 0;
    group.rateWaitMs += Number.isFinite(item.rateWaitMs) ? item.rateWaitMs : 0;
    group.slowestMs = Math.max(group.slowestMs, elapsed);
    if (Number.isFinite(item.startedMs)) group.endMs = Math.max(group.endMs ?? 0, item.startedMs + elapsed);
  }
  for (const group of Object.values(groups)) for (const key of ['endMs', 'fetchMs', 'ingestMs', 'rateWaitMs', 'slowestMs']) {
    if (group[key] != null) group[key] = Math.round(group[key]);
  }
  return groups;
}
