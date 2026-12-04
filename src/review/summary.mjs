// One plain line for the nightly receipt (`review receipt --summary [zh]`, `review report`): status, counts
// fetched/stored, judged, eligible, due left, holds, stop reason. Works on a daily receipt (stages[].receipt),
// a review receipt or a scan receipt, and tolerates receipts written before these fields existed.
export const STOP_REASONS = Object.freeze({
  unfinished: { en: 'due work left with no external cause', zh: '有待审未做完且无外部原因' },
  external_failure: { en: 'an external service failed', zh: '外部服务故障' },
  jev_unavailable: { en: 'Jev unavailable', zh: 'Jev 不可用' },
  adapter_failure: { en: 'Codex adapter failed', zh: 'Codex 调用失败' },
  company_size_unavailable: { en: 'company size could not be decided', zh: '公司规模未能判定' },
  rate_limited: { en: 'judge API still rate-limited at concurrency 1', zh: '判定接口在并发 1 时仍持续限流' },
  network_unavailable: { en: 'judge API unreachable (network) for the stall budget', zh: '判定接口网络持续不可用，超过等待上限' },
  invalid_config: { en: 'invalid review-policy setting', zh: 'review-policy 配置无效' },
  budget: { en: 'budget', zh: '预算用完' },
  deadline: { en: 'deadline', zh: '到达截止时间' },
});

const stageReceipts = (receipt) => (receipt?.kind === 'daily' ? (receipt.stages ?? []).map((stage) => stage?.receipt).filter(Boolean) : [receipt].filter(Boolean));
const isScan = (item) => item?.kind === 'scan' || (item?.counts && Object.hasOwn(item.counts, 'raw')) || Array.isArray(item?.ingest);
const isReview = (item) => item?.kind === 'review';
const sum = (items, pick) => items.reduce((total, item) => total + (Number(pick(item)) || 0), 0);

export function nightlyCounts(receipt) {
  const parts = stageReceipts(receipt);
  const scans = parts.filter(isScan);
  const reviews = parts.filter(isReview);
  // Fetched comes from the per-batch census (ingest[]), else the scan totals; stored likewise.
  const scanned = scans.length > 0;
  const fetched = sum(scans, (scan) => (Array.isArray(scan.ingest) && scan.ingest.length ? sum(scan.ingest, (item) => item.fetched) : scan.counts?.raw));
  const stored = sum(scans, (scan) => (Array.isArray(scan.ingest) && scan.ingest.length ? sum(scan.ingest, (item) => item.stored) : scan.counts?.stored ?? scan.counts?.observed));
  const countedOnly = sum(scans, (scan) => scan.counts?.countedOnly);
  // Plan 2026-11-17: under incremental scanning stored rows are only the new or changed ones; these say why.
  // A receipt written before a field existed reports it as unknown, never as a measured zero.
  const measured = (pick) => (scans.some((scan) => Number.isFinite(Number(pick(scan))) && pick(scan) != null) ? sum(scans, pick) : null);
  const newIds = measured((scan) => scan.counts?.new);
  const newPostings = measured((scan) => scan.counts?.newPostings);
  const skippedKnown = measured((scan) => scan.counts?.skippedKnown);
  const rateLimitedLists = scans.reduce((total, scan) => total + (scan.sources ?? []).filter((item) => /\b429\b/.test(String(item?.detail ?? ''))).length, 0);
  const lastReview = reviews.at(-1);
  const stopReasons = [...new Set([receipt?.stop_reason, ...parts.map((item) => item.stop_reason)].filter(Boolean))];
  return {
    status: receipt?.status ?? 'unknown', fetched: scanned ? fetched : null, stored: scanned ? stored : null, countedOnly: scanned ? countedOnly : null,
    newIds: scanned ? newIds : null, newPostings: scanned ? newPostings : null, skippedKnown: scanned ? skippedKnown : null, rateLimitedLists: scanned ? rateLimitedLists : null,
    judged: sum(reviews, (item) => item.counts?.judged), eligible: sum(reviews, (item) => item.counts?.eligible),
    // Same-title grouping: reviews settled from another member's decision, with no fetch or model call.
    groupCopied: sum(reviews, (item) => item.counts?.group_copied), groupLocationRule: sum(reviews, (item) => item.counts?.group_location_rule),
    groupTextMismatch: sum(reviews, (item) => item.counts?.group_text_mismatch),
    // Amendment G: pre-fetch rule gates, re-queued rule settlements, final primary rejections and the escalation sample.
    gateTitle: sum(reviews, (item) => item.counts?.gate_title), gateLocation: sum(reviews, (item) => item.counts?.gate_location), gateTerm: sum(reviews, (item) => item.counts?.gate_term),
    gateReopened: sum(reviews, (item) => item.counts?.gate_reopened), primaryFinal: sum(reviews, (item) => item.counts?.primary_final),
    sampleAsked: sum(reviews, (item) => item.counts?.escalation_sample?.asked), sampleOverturned: sum(reviews, (item) => item.counts?.escalation_sample?.overturned),
    dueTotal: lastReview?.backlog?.due ?? null,
    dueLeft: lastReview?.backlog?.actionable_due ?? null, holds: lastReview?.backlog?.held ?? null,
    stopReasons, wallStarted: parts.find((item) => item.wallStarted)?.wallStarted ?? null, wallFinished: [...parts].reverse().find((item) => item.wallFinished)?.wallFinished ?? null,
  };
}

const known = (value) => (value === null || value === undefined ? '?' : value);

// Nightly health flags (plan 2026-11-17), written at the start of the receipt line so the coordinator sees them first.
export const HEALTH_THRESHOLDS = Object.freeze({ actionableDue: 200, rateLimitedLists: 50 });
const FLAG_TEXT = {
  no_new_postings: { zh: () => '新岗位 0', en: () => 'new postings 0' },
  no_eligible_twice: { zh: () => '合格连续 2 次为 0', en: () => 'eligible 0 two runs in a row' },
  backlog: { zh: (f) => `待审积压 ${f.value}（>${f.limit}）`, en: (f) => `review backlog ${f.value} (>${f.limit})` },
  rate_limited_lists: { zh: (f) => `429 限流列表 ${f.value}（>${f.limit}）`, en: (f) => `HTTP 429 lists ${f.value} (>${f.limit})` },
};
// `previous`: the earlier daily receipt of the same schedule (same daily tag; see `review receipt --summary`) for the
// two-run eligible rule; without it that rule is not checked. Eligible 0 counts only when postings were judged in both
// runs: a run that judged nothing (e.g. stopped before judging) says nothing about eligibility.
export function nightlyFlags(receipt, { previous = null, thresholds = HEALTH_THRESHOLDS } = {}) {
  const c = nightlyCounts(receipt);
  const flags = [];
  if (c.newPostings === 0) flags.push({ code: 'no_new_postings' });
  // Only runs that had a review stage count for the eligible rule.
  const reviewed = (item) => stageReceipts(item).some(isReview);
  const before = previous ? nightlyCounts(previous) : null;
  if (before && reviewed(receipt) && reviewed(previous) && c.judged > 0 && before.judged > 0 && c.eligible === 0 && before.eligible === 0) flags.push({ code: 'no_eligible_twice' });
  if (c.dueLeft != null && c.dueLeft > thresholds.actionableDue) flags.push({ code: 'backlog', value: c.dueLeft, limit: thresholds.actionableDue });
  if (c.rateLimitedLists != null && c.rateLimitedLists > thresholds.rateLimitedLists) flags.push({ code: 'rate_limited_lists', value: c.rateLimitedLists, limit: thresholds.rateLimitedLists });
  return flags;
}

export function nightlySummary(receipt, { lang = 'en', previous = null, thresholds } = {}) {
  const c = nightlyCounts(receipt);
  const zh = lang === 'zh';
  const flags = nightlyFlags(receipt, { previous, ...(thresholds ? { thresholds } : {}) });
  // New ids, new postings and skipped known rows (plan 2026-11-17); left out for a receipt written before they existed.
  const intake = [[c.newIds, '新 id', 'new ids'], [c.newPostings, '新岗位', 'new postings'], [c.skippedKnown, '跳过已知', 'skipped known']]
    .filter(([value]) => value != null).map(([value, zhLabel, enLabel]) => `${zh ? '，' : ', '}${zh ? zhLabel : enLabel} ${value}`).join('');
  const prefix = flags.length ?`⚠ ${flags.map((flag) => FLAG_TEXT[flag.code][zh ? 'zh' : 'en'](flag)).join(zh ? '；' : '; ')} ${zh ? '｜' : '|'} ` : '';
  const reasons = c.stopReasons.length
    ? c.stopReasons.map((code) => `${code}${STOP_REASONS[code] ? (zh ? `（${STOP_REASONS[code].zh}）` : ` (${STOP_REASONS[code].en})`) : ''}`).join(zh ? '、' : ', ')
    : (zh ? '无' : 'none');
  const id = receipt?.run_id ?? receipt?.runId ?? '';
  const group = c.groupCopied || c.groupTextMismatch
    ? (zh ? `，同岗复用 ${c.groupCopied}（其中按地点规则 ${c.groupLocationRule}；正文不同另判 ${c.groupTextMismatch}）`
      : `, group copies ${c.groupCopied} (location rule ${c.groupLocationRule}; text differs, judged ${c.groupTextMismatch})`) : '';
  const gated = c.gateTitle || c.gateLocation || c.gateTerm || c.gateReopened || c.primaryFinal || c.sampleAsked
    ? (zh ? `，代码门结案 标题 ${c.gateTitle}、地点 ${c.gateLocation}${c.gateTerm ? `、学期地点 ${c.gateTerm}` : ''}（规则变更重排 ${c.gateReopened}），初审拒绝直接定案 ${c.primaryFinal}，抽检升级 ${c.sampleAsked}（推翻 ${c.sampleOverturned}）`
      : `, rule gates title ${c.gateTitle}, location ${c.gateLocation}${c.gateTerm ? `, term and place ${c.gateTerm}` : ''} (re-queued on rule change ${c.gateReopened}), final primary rejections ${c.primaryFinal}, sampled escalations ${c.sampleAsked} (overturned ${c.sampleOverturned})`) : '';
  if (zh) {
    return `${prefix}${id}：状态 ${c.status}；抓取 ${known(c.fetched)}${intake}，入库 ${known(c.stored)}（只计数 ${known(c.countedOnly)}）；判定 ${c.judged}，合格 ${c.eligible}${group}${gated}；剩余待审 ${known(c.dueLeft)}；挂起 ${known(c.holds)}；停止原因 ${reasons}`;
  }
  return `${prefix}${id}: status ${c.status}; fetched ${known(c.fetched)}${intake}, stored ${known(c.stored)} (counted only ${known(c.countedOnly)}); judged ${c.judged}, eligible ${c.eligible}${group}${gated}; due left ${known(c.dueLeft)}; holds ${known(c.holds)}; stop reason ${reasons}`;
}
