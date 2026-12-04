// Sorting/search deliberately use English in both host and browser (a narrowed locale contract).
const waitingStatuses = new Set(['applied', 'assessment']);
const interviewStatuses = new Set(['interview', 'offer']);
const closedStatuses = new Set(['rejected', 'withdrawn', 'accepted', 'declined']);
const preparingStatuses = new Set(['lead', 'prepared']);
const submittedStatuses = new Set(['applied', 'assessment', 'interview', 'offer', 'rejected', 'accepted', 'declined']);

export function applicationGroup(application) {
  const status = String(application?.status ?? '').toLowerCase();
  if (waitingStatuses.has(status)) return 'waiting';
  if (interviewStatuses.has(status)) return 'interview';
  // Closed is history of roles actually sent; a role that never went out
  // (screened out, duplicate, held) is listed under Screened out instead.
  if (closedStatuses.has(status)) return wasApplied(application) ? 'closed' : 'skipped';
  if (preparingStatuses.has(status) && application?.skipReason != null) return 'skipped';
  if (preparingStatuses.has(status)) return 'preparing';
  return 'unknown';
}

export function wasApplied(application) {
  if (application?.appliedAt) return true;
  if (submittedStatuses.has(String(application?.status ?? '').toLowerCase())) return true;
  if ((application?.events ?? []).some((event) => event.type === 'application_submitted')) return true;
  if ((application?.events ?? []).some((event) => submittedStatuses.has(String(event.statusAfter ?? '').toLowerCase()))) return true;
  return (application?.artifacts ?? []).some((artifact) => artifact.lifecycle === 'submitted');
}

export function applicationStats(applications) {
  const stats = { applied: 0, waiting: 0, interview: 0, closed: 0, preparing: 0, skipped: 0 };
  for (const application of applications ?? []) {
    // AI talent platforms are counted on their own line under the status flow, not in the cards.
    if (application?.aiPlatform) continue;
    const group = applicationGroup(application);
    if (group in stats && group !== 'applied') stats[group] += 1;
    if (wasApplied(application)) stats.applied += 1;
  }
  return stats;
}

function taskDueTime(task) {
  const value = Date.parse(task?.dueAt ?? '');
  return Number.isNaN(value) ? null : value;
}

export function compareTasksByDue(left, right) {
  const leftDue = taskDueTime(left);
  const rightDue = taskDueTime(right);
  if (leftDue !== rightDue) {
    if (leftDue === null) return 1;
    if (rightDue === null) return -1;
    return leftDue - rightDue;
  }
  return String(left.createdAt ?? '').localeCompare(String(right.createdAt ?? ''), 'en')
    || String(left.id ?? '').localeCompare(String(right.id ?? ''), 'en');
}

export function openTasks(application) {
  return (application?.tasks ?? []).filter((task) => task.status === 'open').sort(compareTasksByDue);
}

export function hasOpenTask(application) {
  return (application?.tasks ?? []).some((task) => task.status === 'open');
}

export function taskQueue(applications) {
  const open = [];
  const done = [];
  for (const application of applications ?? []) {
    for (const task of application.tasks ?? []) {
      const item = { ...task, applicationId: application.id, company: application.company, role: application.role };
      if (task.status === 'open') open.push(item);
      else if (task.status === 'done') done.push(item);
    }
  }
  open.sort(compareTasksByDue);
  done.sort((left, right) => (Date.parse(right.updatedAt ?? 0) || 0) - (Date.parse(left.updatedAt ?? 0) || 0) || compareTasksByDue(left, right));
  return { open, done };
}

function calendarDay(time, timeZone) {
  const options = { year: 'numeric', month: '2-digit', day: '2-digit' };
  let parts;
  try { parts = new Intl.DateTimeFormat('en-US', { ...options, timeZone }).formatToParts(new Date(time)); }
  catch { parts = new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).formatToParts(new Date(time)); }
  const value = (type) => Number(parts.find((part) => part.type === type)?.value);
  return Date.UTC(value('year'), value('month') - 1, value('day')) / 86_400_000;
}

export function taskDeadlineStatus(task, { now = Date.now(), timeZone = 'UTC' } = {}) {
  const due = taskDueTime(task);
  if (due === null) return { state: 'none', daysLeft: null, urgent: false };
  const current = typeof now === 'number' ? now : Date.parse(now);
  if (due < current) return { state: 'overdue', daysLeft: null, urgent: true };
  const daysLeft = Math.max(0, calendarDay(due, timeZone) - calendarDay(current, timeZone));
  return { state: daysLeft === 0 ? 'today' : 'upcoming', daysLeft, urgent: daysLeft < 3 };
}

const deadlineCopy = {
  en: { none: 'No deadline', overdue: 'Overdue', today: 'Due today', upcoming: (days) => (days === 1 ? '1 day left' : `${days} days left`) },
  'zh-CN': { none: '无截止时间', overdue: '已过期', today: '今天截止', upcoming: (days) => `还剩 ${days} 天` },
};

export function taskDeadlineLabel(status, locale = 'en') {
  const labels = deadlineCopy[locale === 'zh-CN' ? 'zh-CN' : 'en'];
  return status.state === 'upcoming' ? labels.upcoming(status.daysLeft) : labels[status.state];
}

// The Assessments & interviews summary card. "Due soon" is the amber badge
// window: due within 2 workspace calendar days and not yet past. Past-due open
// steps are counted apart, and `nextDueAt` is the soonest deadline still ahead.
export function taskCardSummary(applications, { now = Date.now(), timeZone = 'UTC' } = {}) {
  const { open } = taskQueue(applications);
  const summary = { open: open.length, dueSoon: 0, overdue: 0, nextDueAt: null, urgent: false };
  for (const task of open) {
    const status = taskDeadlineStatus(task, { now, timeZone });
    if (status.state === 'none') continue;
    if (status.state === 'overdue') { summary.overdue += 1; continue; }
    if (status.urgent) summary.dueSoon += 1;
    summary.nextDueAt ??= task.dueAt;
  }
  summary.urgent = summary.dueSoon + summary.overdue > 0;
  return summary;
}

const taskCardCopy = {
  en: {
    empty: 'Nothing open', undated: 'No deadlines set', overdue: (count) => `${count} overdue`,
    soon: (count) => `${count} due within 2 days`, next: (date) => `Next due ${date}`,
  },
  'zh-CN': {
    empty: '暂无待办', undated: '暂无截止时间', overdue: (count) => `${count} 个已过期`,
    soon: (count) => `${count} 个两天内截止`, next: (date) => `最近截止 ${date}`,
  },
};

function shortDate(value, locale, timeZone) {
  const options = { month: 'short', day: 'numeric' };
  try { return new Intl.DateTimeFormat(locale, { ...options, timeZone }).format(new Date(value)); }
  catch { return new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(new Date(value)); }
}

// The card's hint line: past-due steps first, then how many are due within 2
// days, or the soonest deadline ahead when none are; "Nothing open" without
// open steps and "No deadlines set" when no open step has a deadline.
export function taskCardHint(summary, { locale = 'en', timeZone = 'UTC' } = {}) {
  const language = locale === 'zh-CN' ? 'zh-CN' : 'en';
  const labels = taskCardCopy[language];
  if (!summary?.open) return labels.empty;
  const parts = [];
  if (summary.overdue) parts.push(labels.overdue(summary.overdue));
  if (summary.dueSoon) parts.push(labels.soon(summary.dueSoon));
  else if (summary.nextDueAt) parts.push(labels.next(shortDate(summary.nextDueAt, language, timeZone)));
  return parts.length ? parts.join(' · ') : labels.undated;
}

// The apply queue is the same set `career-journal queue list` shows: leads that
// have not been skipped.
export function isQueued(application) {
  return String(application?.status ?? '').toLowerCase() === 'lead' && application?.skipReason == null;
}

const FIT_ORDER = Object.freeze({ high: 0, medium: 1, low: 2 });

function timeOrNull(value) {
  const parsed = Date.parse(value ?? '');
  return Number.isNaN(parsed) ? null : parsed;
}

function lastIfMissing(value) {
  return value == null ? Number.POSITIVE_INFINITY : value;
}

// Mirrors compareQueueItems in src/commands/queue.mjs: fit (high, medium, low,
// then unrated), the earliest deadline, then the most recently posted role.
// `queue list` also breaks ties by the profile's location rank. The dashboard
// API does not send the search profile to the browser, so that tiebreak is
// skipped here; roles that differ only by location rank fall through to the
// posting date, as they do in `queue list` when no profile exists.
export function compareQueueApplications(left, right) {
  return lastIfMissing(FIT_ORDER[left.fit]) - lastIfMissing(FIT_ORDER[right.fit])
    || lastIfMissing(timeOrNull(left.deadlineAt)) - lastIfMissing(timeOrNull(right.deadlineAt))
    || (timeOrNull(right.postedAt) ?? Number.NEGATIVE_INFINITY) - (timeOrNull(left.postedAt) ?? Number.NEGATIVE_INFINITY)
    || String(left.createdAt).localeCompare(String(right.createdAt), 'en')
    || String(left.id).localeCompare(String(right.id), 'en');
}

export function queueApplications(applications) {
  return (applications ?? []).filter(isQueued).sort(compareQueueApplications);
}

// The Preparing and Queue views get a sort control and fit filter chips.
export const ROLE_SORTS = Object.freeze(['deadline', 'fit', 'newest']);
export const FIT_FILTERS = Object.freeze(['all', 'high', 'medium', 'low', 'none']);

// The user's review of a queued role (12/04 ruling): every lead gets Apply / Skip buttons until the user decides.
// `review: 'pending'` keeps the leads with no decision yet. userReview comes from the server: 'approved', 'declined' or null.
export const REVIEW_FILTERS = Object.freeze(['all', 'pending']);

export function needsUserReview(application) {
  return String(application?.status ?? '').toLowerCase() === 'lead' && application?.skipReason == null && !application?.userReview;
}

export function reviewCounts(applications) {
  return { pending: (applications ?? []).filter(needsUserReview).length };
}

const reviewCopy = {
  en: { approved: 'Approved to apply', declined: 'Skipped by you' },
  'zh-CN': { approved: '已同意投', declined: '已不投' },
};

export function reviewLabel(state, locale = 'en') {
  return reviewCopy[locale === 'zh-CN' ? 'zh-CN' : 'en'][state] ?? null;
}

// What the card offers: Apply / Skip while pending, a chip and Undo once decided. A skip the user made elsewhere has none.
function reviewState(application, locale) {
  const status = String(application?.status ?? '').toLowerCase();
  let state = null;
  if (application?.userReview === 'approved' && preparingStatuses.has(status) && application?.skipReason == null) state = 'approved';
  else if (application?.userReview === 'declined' && status === 'withdrawn') state = 'declined';
  else if (needsUserReview(application)) state = 'pending';
  return { state, label: state === 'pending' ? null : reviewLabel(state, locale), canDecide: state === 'pending', canReset: state === 'approved' || state === 'declined' };
}

export function hasRoleControls(group) {
  return group === 'preparing' || group === 'queue';
}

function addedTime(application) {
  return timeOrNull(application.postedAt) ?? timeOrNull(application.createdAt);
}

// Newest first by posting date, or by the date the role was added when the
// posting date is unknown; ties fall back to the deadline order.
export function compareNewest(left, right) {
  const leftTime = addedTime(left);
  const rightTime = addedTime(right);
  if (leftTime !== rightTime) {
    if (leftTime === null) return 1;
    if (rightTime === null) return -1;
    return rightTime - leftTime;
  }
  return compareToApply(left, right);
}

// deadline: soonest first, then roles without one in queue order.
// fit: high, medium, low, unrated, then deadline (the `queue list` order).
// newest: posted or added date, newest first.
const roleComparators = { deadline: compareToApply, fit: compareQueueApplications, newest: compareNewest };

// Under the deadline sort, roles whose deadline passed more than a day ago can no longer be applied to,
// so they go after the roles without a deadline instead of to the top of the list.
function deadlineBucket(application, now) {
  const due = timeOrNull(application?.deadlineAt);
  if (due === null) return 1;
  return due < now - PAST_DEADLINE_GRACE_MS ? 2 : 0;
}

export function sortRoles(applications, sort = 'deadline', { now = Date.now() } = {}) {
  const compare = roleComparators[sort] ?? roleComparators.deadline;
  const byDeadline = compare === compareToApply;
  return [...(applications ?? [])].sort((left, right) => (byDeadline ? deadlineBucket(left, now) - deadlineBucket(right, now) : 0)
    || compare(left, right));
}

export function matchesFit(application, fit = 'all') {
  return fit === 'all' || !FIT_FILTERS.includes(fit) || fitLevel(application?.fit) === fit;
}

export function fitCounts(applications) {
  const counts = { all: 0, high: 0, medium: 0, low: 0, none: 0 };
  for (const application of applications ?? []) {
    counts.all += 1;
    counts[fitLevel(application.fit)] += 1;
  }
  return counts;
}

// Each summary card opens the list filter that shows the applications it counts.
export const STAT_FILTERS = Object.freeze({ applied: 'sent', waiting: 'waiting', interview: 'interview', closed: 'closed', preparing: 'preparing' });

export function statFilter(stat) {
  return STAT_FILTERS[stat] ?? 'all';
}

// Status flow: the junction diagram on the home page. Population is every
// submitted application that was not withdrawn. Interview is reached by an
// interview task or a current interview/offer status only: historical events
// that once said "interview" were sometimes corrected and are not trusted.
// Index rows carry the reached*/open* flags from SQL; full records derive them.
// Stages (assessment, interview) are junction points; leaves are outcomes.
export const STATUS_FLOW_STAGES = Object.freeze(['submitted', 'assessment', 'interview']);
export const STATUS_FLOW_TERMINALS = Object.freeze(['noReply', 'rejected', 'assessmentTodo', 'assessmentWaiting',
  'assessmentRejected', 'offer', 'interviewScheduled', 'interviewAwaitingSchedule', 'interviewAwaitingResult', 'interviewRejected']);
export const STATUS_FLOW_NODES = Object.freeze([...STATUS_FLOW_STAGES, ...STATUS_FLOW_TERMINALS]);
export const STATUS_FLOW_EDGES = Object.freeze([
  ['submitted', 'interview'], ['submitted', 'assessment'], ['submitted', 'noReply'], ['submitted', 'rejected'],
  ['assessment', 'interview'], ['assessment', 'assessmentTodo'], ['assessment', 'assessmentWaiting'], ['assessment', 'assessmentRejected'],
  ['interview', 'offer'], ['interview', 'interviewScheduled'], ['interview', 'interviewAwaitingSchedule'],
  ['interview', 'interviewAwaitingResult'], ['interview', 'interviewRejected'],
].map((edge) => Object.freeze(edge)));
const flowInterviewStatuses = new Set(['interview', 'offer', 'accepted', 'declined']);
const flowOfferStatuses = new Set(['offer', 'accepted', 'declined']);

function flowFlag(application, name, derive) {
  return application[name] != null ? Boolean(application[name]) : derive(application.tasks ?? [], application.events ?? []);
}

function isOpenTask(task, kind) {
  return task.kind === kind && task.status === 'open';
}

function inFlowPopulation(application) {
  return Boolean(application) && String(application.status ?? '').toLowerCase() !== 'withdrawn' && wasApplied(application);
}

// Submitted, not withdrawn, but at an AI talent platform (the server flags
// these from the configured company list): counted apart, not in the flow.
export function isFlowAiPlatform(application) {
  return inFlowPopulation(application) && Boolean(application.aiPlatform);
}

// Every node one application passes through, from Submitted to its leaf;
// [] when it is outside the population.
export function statusFlowNodes(application) {
  const status = String(application?.status ?? '').toLowerCase();
  if (!inFlowPopulation(application) || application.aiPlatform) return [];
  const assessment = status === 'assessment' || flowFlag(application, 'reachedAssessment', (tasks, events) =>
    tasks.some((task) => task.kind === 'assessment')
    || events.some((event) => String(event.statusAfter ?? '').toLowerCase() === 'assessment'));
  const interview = flowInterviewStatuses.has(status)
    || flowFlag(application, 'reachedInterview', (tasks) => tasks.some((task) => task.kind === 'interview'));
  const nodes = ['submitted'];
  if (assessment) nodes.push('assessment');
  if (interview) {
    nodes.push('interview');
    if (flowOfferStatuses.has(status)) nodes.push('offer');
    else if (status === 'rejected') nodes.push('interviewRejected');
    else if (flowFlag(application, 'openInterviewDated', (tasks) => tasks.some((task) => isOpenTask(task, 'interview') && task.dueAt))) nodes.push('interviewScheduled');
    else if (flowFlag(application, 'openInterviewUndated', (tasks) => tasks.some((task) => isOpenTask(task, 'interview') && !task.dueAt))) nodes.push('interviewAwaitingSchedule');
    else nodes.push('interviewAwaitingResult');
  } else if (assessment) {
    if (status === 'rejected') nodes.push('assessmentRejected');
    else if (flowFlag(application, 'openAssessment', (tasks) => tasks.some((task) => isOpenTask(task, 'assessment')))) nodes.push('assessmentTodo');
    else nodes.push('assessmentWaiting');
  } else nodes.push(status === 'rejected' ? 'rejected' : 'noReply');
  return nodes;
}

export function statusFlowGroup(application) {
  return statusFlowNodes(application).at(-1) ?? null;
}

export function statusFlow(applications) {
  const counts = Object.fromEntries(STATUS_FLOW_NODES.map((node) => [node, 0]));
  const edgeCounts = new Map(STATUS_FLOW_EDGES.map(([from, to]) => [`${from}>${to}`, 0]));
  let aiPlatform = 0;
  for (const application of applications ?? []) {
    if (isFlowAiPlatform(application)) aiPlatform += 1;
    const nodes = statusFlowNodes(application);
    nodes.forEach((node, index) => {
      counts[node] += 1;
      if (index) edgeCounts.set(`${nodes[index - 1]}>${node}`, edgeCounts.get(`${nodes[index - 1]}>${node}`) + 1);
    });
  }
  return { total: counts.submitted, counts, aiPlatform,
    edges: STATUS_FLOW_EDGES.map(([from, to]) => ({ from, to, count: edgeCounts.get(`${from}>${to}`) })) };
}

// The flow per fit level. `all` is the unfiltered flow; the
// levels split the same population, so they add up to `all` node by node.
export const FLOW_FIT_LEVELS = Object.freeze(['high', 'medium', 'low', 'none']);
export function statusFlowByFit(applications) {
  const list = applications ?? [];
  return { all: statusFlow(list), ...Object.fromEntries(FLOW_FIT_LEVELS.map((level) =>
    [level, statusFlow(list.filter((application) => fitLevel(application?.fit) === level))])) };
}

// Outcomes per fit level, so the user can compare which fit level works best,, counted only over applications
// submitted at least `matureDays` ago (a fresh application has not had time to get an answer, and fit judging started
// later than the first applications, so raw shares would favour older levels). `progressed` = reached an assessment
// or an interview. Many assessments are sent to every applicant, so `best` ranks by interview rate: the level with
// the highest interview rate among levels with at least `minSample` comparable applications; null when none has one.
// Each row also says whether its numbers are enough evidence to act on: `too_few` below `minSample` comparable
// applications, `awaiting` when more than `maxAwaitingShare` of its applications have no answer yet (no reply, or
// too recent to have one), else `enough`. `bestReliable` is true only when the best level and at least one other
// level with submissions are both `enough`; rules should not change on a comparison that is not reliable.
export function fitOutcomes(applications, { now = Date.now(), matureDays = 21, minSample = 20, maxAwaitingShare = 0.6 } = {}) {
  const cutoff = (typeof now === 'number' ? now : Date.parse(now)) - matureDays * 86_400_000;
  const rows = FLOW_FIT_LEVELS.map((level) => ({ level, submitted: 0, progressed: 0, interview: 0, rejected: 0, noReply: 0, recent: 0 }));
  const byLevel = new Map(rows.map((row) => [row.level, row]));
  for (const application of applications ?? []) {
    const nodes = statusFlowNodes(application);
    if (!nodes.length) continue;
    const row = byLevel.get(fitLevel(application.fit));
    // Submission date: appliedAt, else the earliest submission event (`submittedTime`, ms). An application with
    // neither cannot be shown to be old enough, so it is not comparable.
    const parsed = Date.parse(application.appliedAt ?? '');
    const applied = Number.isFinite(parsed) ? parsed : Number(application.submittedTime ?? NaN);
    if (!Number.isFinite(applied) || applied > cutoff) { row.recent += 1; continue; }
    row.submitted += 1;
    if (nodes.includes('assessment') || nodes.includes('interview')) row.progressed += 1;
    if (nodes.includes('interview')) row.interview += 1;
    if (['rejected', 'assessmentRejected', 'interviewRejected'].includes(nodes.at(-1))) row.rejected += 1;
    if (nodes.at(-1) === 'noReply') row.noReply += 1;
  }
  const rate = (row) => (row.submitted ? row.interview / row.submitted : 0);
  const eligible = rows.filter((row) => row.submitted >= minSample && row.interview > 0);
  const top = eligible.sort((left, right) => rate(right) - rate(left))[0] ?? null;
  for (const row of rows) {
    row.awaiting = row.noReply + row.recent;
    const total = row.submitted + row.recent;
    row.awaitingShare = total ? row.awaiting / total : 0;
    row.evidence = row.submitted < minSample ? 'too_few' : row.awaitingShare > maxAwaitingShare ? 'awaiting' : 'enough';
  }
  const best = top?.level ?? null;
  const enough = (row) => row.evidence === 'enough';
  const bestReliable = Boolean(best) && enough(byLevel.get(best))
    && rows.some((row) => row.level !== best && row.submitted > 0 && enough(row));
  return { matureDays, minSample, maxAwaitingShare, rows, best, bestReliable };
}

// "78%", "7.5%": one decimal below 10%; empty when there is nothing to divide by.
export function flowPercent(count, total) {
  if (!total) return '';
  const value = (count / total) * 100;
  return `${value > 0 && value < 9.95 ? value.toFixed(1) : Math.round(value)}%`;
}

function matchesFilter(application, group) {
  if (group === 'all') return application?.skipReason == null || wasApplied(application);
  if (group === 'tasks') return hasOpenTask(application);
  if (group === 'queue') return isQueued(application);
  if (group === 'flow-aiPlatform') return isFlowAiPlatform(application);
  if (String(group).startsWith('flow-')) return statusFlowNodes(application).includes(group.slice(5));
  // The card filters match the cards, so AI talent platforms stay out of them too.
  if (application?.aiPlatform) return false;
  if (group === 'sent') return wasApplied(application);
  return applicationGroup(application) === group;
}

// In the Preparing and Queue views and on a flow node, `fit` keeps one fit level and `sort` picks
// the order. Without `sort`, the Queue view keeps the `queue list` order.
export function filterApplications(applications, { group = 'all', query = '', sort = null, fit = 'all', review = 'all', now = Date.now() } = {}) {
  const normalized = String(query).trim().toLocaleLowerCase('en');
  const visible = (applications ?? []).filter((application) => {
    const matchesGroup = matchesFilter(application, group);
    const displayedExternalId = application.externalId ? `#${application.externalId}` : null;
    const haystack = [application.company, application.role, application.externalId, displayedExternalId, application.id]
      .filter(Boolean).join(' ').toLocaleLowerCase('en');
    return matchesGroup && (!normalized || haystack.includes(normalized));
  });
  // A flow node keeps the flow's fit level (2026-12-03); its order is unchanged.
  if (String(group).startsWith('flow-')) return visible.filter((application) => matchesFit(application, fit));
  if (!hasRoleControls(group)) return visible;
  const fitted = visible.filter((application) => matchesFit(application, fit) && (review !== 'pending' || needsUserReview(application)));
  if (sort) return sortRoles(fitted, sort, { now });
  return group === 'queue' ? fitted.sort(compareQueueApplications) : fitted;
}

const fitCopy = {
  en: { high: 'High fit', medium: 'Medium fit', low: 'Low fit', none: 'Fit not rated' },
  'zh-CN': { high: '高匹配', medium: '中匹配', low: '低匹配', none: '未评匹配度' },
};

export function fitLevel(fit) {
  const normalized = String(fit ?? '').toLowerCase();
  return normalized in FIT_ORDER ? normalized : 'none';
}

export function fitLabel(fit, locale = 'en') {
  return fitCopy[locale === 'zh-CN' ? 'zh-CN' : 'en'][fitLevel(fit)];
}

const postingCheckCopy = {
  en: { verified: 'Verified', unverified: 'Not yet verified' },
  'zh-CN': { verified: '已核实', unverified: '尚未核实' },
};

export function postingCheckLabel(application, locale = 'en') {
  return postingCheckCopy[locale === 'zh-CN' ? 'zh-CN' : 'en'][application?.verifiedAt ? 'verified' : 'unverified'];
}

const sourceNames = { greenhouse: 'Greenhouse', lever: 'Lever', ashby: 'Ashby', careerops: 'CareerOps', simplify: 'SimplifyJobs' };

export function sourceName(source) {
  if (source == null || source === '') return null;
  return sourceNames[String(source).toLowerCase()] ?? String(source);
}

function skipReasonOf(application) {
  const reason = application?.skipReason;
  return reason == null || !String(reason).trim() ? null : String(reason).trim();
}

// A review can explain a deadline without inventing a timestamp for it.
function deadlineReview(application, locale) {
  const event = [...(application?.events ?? [])].filter((item) => item.type === 'deadline_review')
    .sort(compareEventsNewestFirst)[0];
  if (!event) return null;
  const note = String(event.note ?? '');
  const zh = note.match(/^截止说明：([^\r\n]+)/m)?.[1]?.trim();
  const en = note.match(/^Deadline: ([^\r\n]+)/m)?.[1]?.trim();
  const label = locale === 'zh-CN' ? zh ?? en : en ?? zh;
  if (!label) return null;
  return { label, sourceUrl: safeHttpUrl(note.match(/^来源：([^\r\n]+)/m)?.[1]), checkedAt: event.observedAt ?? event.recordedAt };
}

// What a card shows about a queued role, as data so it can be tested without a
// DOM. Returns null for applications past the preparing stage that were not
// skipped from the queue. The deadline time-left hint only applies while the
// role is still being prepared; a skipped role keeps its deadline date only.
// The hint uses the posting wording: "Deadline passed", "No deadline listed".
export function queueSummary(application, { locale = 'en', now = Date.now(), timeZone = 'UTC' } = {}) {
  const preparing = applicationGroup(application) === 'preparing';
  const skipReason = skipReasonOf(application);
  if (!preparing && !skipReason) return null;
  const level = fitLevel(application.fit);
  const deadlineAt = timeOrNull(application.deadlineAt) === null ? null : application.deadlineAt;
  const deadline = preparing ? taskDeadlineStatus({ dueAt: deadlineAt }, { now, timeZone }) : null;
  const review = deadlineReview(application, locale);
  return {
    queued: isQueued(application),
    fit: { level, label: fitLabel(level, locale), note: application.fitNote || null },
    deadline: { at: deadlineAt, status: deadline, hint: deadline ? roleDeadlineLabel(deadline, locale) : null, ...(review ? { review } : {}) },
    location: application.location || null,
    source: sourceName(application.source),
    check: { state: application.verifiedAt ? 'verified' : 'unverified', at: application.verifiedAt || null, label: postingCheckLabel(application, locale) },
    skipReason,
    review: reviewState(application, locale),
  };
}

// The "To apply" section: every role still waiting for the user to apply, which
// is a lead or a prepared application that was not skipped. It is the Queue
// filter's set plus prepared roles.
export function isWaitingToApply(application) {
  return preparingStatuses.has(String(application?.status ?? '').toLowerCase()) && application?.skipReason == null;
}

// Soonest deadline first; roles without a deadline go last, and any tie falls
// back to queue order (fit, then the most recently posted role).
export function compareToApply(left, right) {
  return lastIfMissing(timeOrNull(left.deadlineAt)) - lastIfMissing(timeOrNull(right.deadlineAt))
    || compareQueueApplications(left, right);
}

export const TO_APPLY_GROUPS = Object.freeze(['today', 'week', 'later', 'none']);
const APPLY_TODAY_DAYS = 2;
const APPLY_WEEK_DAYS = 7;
const PAST_DEADLINE_GRACE_MS = 86_400_000;

// Days are workspace calendar days, the same count as the deadline badge.
// "today": due within 2 days, or past the deadline by at most 24 hours;
// "week": 3-7 days; "later": more than 7 days; "none": no valid deadline.
// A deadline more than 24 hours past returns null and the role is not listed.
export function toApplyGroup(application, { now = Date.now(), timeZone = 'UTC' } = {}) {
  const status = taskDeadlineStatus({ dueAt: application?.deadlineAt }, { now, timeZone });
  if (status.state === 'none') return 'none';
  if (status.state === 'overdue') {
    const current = typeof now === 'number' ? now : Date.parse(now);
    return current - timeOrNull(application.deadlineAt) <= PAST_DEADLINE_GRACE_MS ? 'today' : null;
  }
  if (status.daysLeft <= APPLY_TODAY_DAYS) return 'today';
  if (status.daysLeft <= APPLY_WEEK_DAYS) return 'week';
  return 'later';
}

export function toApplyQueue(applications, { now = Date.now(), timeZone = 'UTC' } = {}) {
  const groups = { today: [], week: [], later: [], none: [] };
  for (const application of (applications ?? []).filter(isWaitingToApply).sort(compareToApply)) {
    const group = toApplyGroup(application, { now, timeZone });
    if (group) groups[group].push(application);
  }
  return groups;
}

const toApplyCopy = {
  en: {
    passed: 'Deadline passed',
    unlisted: 'No deadline listed',
    summary: (today, week, more) => [`${today} to apply today`, `${week} this week`, more ? `${more} more` : null],
  },
  'zh-CN': {
    passed: '已过截止',
    unlisted: '未写截止日期',
    summary: (today, week, more) => [`今天要投 ${today} 个`, `本周截止 ${week} 个`, more ? `其余 ${more} 个` : null],
  },
};

function toApplyLanguage(locale) {
  return toApplyCopy[locale === 'zh-CN' ? 'zh-CN' : 'en'];
}

// Deadline wording for a role's application deadline, as opposed to a task.
export function roleDeadlineLabel(status, locale = 'en') {
  if (status.state === 'overdue') return toApplyLanguage(locale).passed;
  if (status.state === 'none') return toApplyLanguage(locale).unlisted;
  return taskDeadlineLabel(status, locale);
}

// "2 to apply today · 5 this week · 140 more"; the last part is left out when
// nothing is due later, and the whole line is empty when nothing is waiting.
export function toApplySummaryLine(groups, locale = 'en') {
  const count = (key) => groups?.[key]?.length ?? 0;
  const more = count('later') + count('none');
  if (count('today') + count('week') + more === 0) return '';
  return toApplyLanguage(locale).summary(count('today'), count('week'), more).filter(Boolean).join(' · ');
}

export function safeHttpUrl(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value.trim())) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch { return null; }
}

// What one "To apply" row shows, as data so it can be tested without a DOM.
export function toApplyRow(application, { locale = 'en', now = Date.now(), timeZone = 'UTC' } = {}) {
  const level = fitLevel(application.fit);
  const deadlineAt = timeOrNull(application.deadlineAt) === null ? null : application.deadlineAt;
  const status = taskDeadlineStatus({ dueAt: deadlineAt }, { now, timeZone });
  const review = deadlineReview(application, locale);
  return {
    id: application.id,
    company: application.company,
    role: application.role,
    fit: { level, label: fitLabel(level, locale), note: application.fitNote || null },
    location: application.location || null,
    deadline: { at: deadlineAt, status, label: deadlineAt ? roleDeadlineLabel(status, locale) : null, ...(review ? { review } : {}) },
    check: { state: application.verifiedAt ? 'verified' : 'unverified', label: postingCheckLabel(application, locale) },
    jobUrl: safeHttpUrl(application.jobUrl),
  };
}

export function compareEventsNewestFirst(left, right) {
  const leftTime = Date.parse(left.recordedAt ?? left.observedAt ?? left.occurredAt ?? 0) || 0;
  const rightTime = Date.parse(right.recordedAt ?? right.observedAt ?? right.occurredAt ?? 0) || 0;
  return rightTime - leftTime || String(left.id ?? '').localeCompare(String(right.id ?? ''), 'en');
}

export function latestEvent(application) {
  return [...(application?.events ?? [])].sort(compareEventsNewestFirst)[0] ?? null;
}

const materialKinds = {
  en: { resume: 'Resume', 'cover-letter': 'Cover letter', cover_letter: 'Cover letter', cv: 'CV', portfolio: 'Portfolio' },
  'zh-CN': { resume: '简历', 'cover-letter': '求职信', cover_letter: '求职信', cv: '履历', portfolio: '作品集' },
};

const taskKinds = {
  en: { assessment: 'Assessment', interview: 'Interview', other: 'Other step' },
  'zh-CN': { assessment: '测评', interview: '面试', other: '其他步骤' },
};

const verificationStates = {
  en: { passed: 'Passed', failed: 'Failed', pending: 'Pending' },
  'zh-CN': { passed: '通过', failed: '未通过', pending: '待验证' },
};

function localizedEnum(value, locale, translations) {
  const language = locale === 'zh-CN' ? 'zh-CN' : 'en';
  const normalized = String(value ?? '').toLowerCase();
  return translations[language][normalized] ?? String(value ?? '');
}

export function materialKindLabel(kind, locale = 'en') {
  return localizedEnum(kind, locale, materialKinds);
}

export function verificationLabel(verification, locale = 'en') {
  return localizedEnum(verification, locale, verificationStates);
}

export function taskKindLabel(kind, locale = 'en') {
  return localizedEnum(kind, locale, taskKinds);
}

const nextActions = {
  en: {
    lead: 'Review the role and decide whether to apply',
    prepared: 'Confirm the application materials before submitting',
    applied: 'Monitor for a recruiting update',
    assessment: 'Review the assessment instructions and deadline',
    interview: 'Prepare examples and questions for the next interview',
    offer: 'Review the offer details and decision timeline',
    rejected: 'Archive the outcome and capture useful feedback',
    withdrawn: 'Keep the reason for withdrawal with the record',
    accepted: 'Record onboarding milestones and close the search loop',
    declined: 'Record the decision and any useful context',
    unknown: 'Review this application status',
  },
  'zh-CN': {
    lead: '评估岗位并决定是否投递',
    prepared: '确认申请材料后再提交',
    applied: '留意招聘方后续通知',
    assessment: '查看测评要求和截止时间',
    interview: '准备下一轮面试案例和问题',
    offer: '核对录用信息和决定期限',
    rejected: '归档结果并记录有用反馈',
    withdrawn: '在记录中保留撤回原因',
    accepted: '记录入职节点并完成求职闭环',
    declined: '记录决定及相关背景',
    unknown: '核对这条申请的状态',
  },
};

export function suggestedNextAction(application, locale = 'en') {
  const language = locale === 'zh-CN' ? 'zh-CN' : 'en';
  const status = String(application?.status ?? 'unknown').toLowerCase();
  return nextActions[language][status] ?? nextActions[language].unknown;
}

// "Needs your decision": one pending proposal as the dashboard card shows it. Missing parts read as unknown
// rather than failing, so an older or newer backend still renders. `targeted` is the roles the proposal is
// expected to affect; `broad` is everything today's re-check would re-judge. The user picks one when accepting.
export const DECISION_SCOPE_KEYS = Object.freeze(['company', 'location_key', 'reason_code', 'hold_code', 'function_value']);
export function decisionCard(proposal) {
  const preview = proposal?.preview ?? {};
  const counts = preview.counts ?? {};
  const set = (value, fallback) => (value && typeof value === 'object'
    ? { count: Number(value.count ?? value.wouldChange ?? 0), judgeCalls: Number(value.estimatedJudgeCalls ?? 0) }
    : fallback);
  const targeted = set(counts.targeted, { count: Number(counts.wouldChange ?? 0), judgeCalls: Number(counts.estimatedJudgeCalls ?? 0) });
  const broad = set(counts.broad, null);
  // The "all" choice re-checks broad plus targeted; older previews without counts.all fall back to broad.
  const all = set(counts.all, broad);
  // Past rejections citing a fact: reopened only when the user also ticks that choice at Confirm.
  const settled = set(counts.settledReopened, null);
  const examples = Array.isArray(proposal?.examples) ? proposal.examples.length
    : Number.isFinite(Number(proposal?.examples)) ? Number(proposal.examples)
      : Array.isArray(proposal?.answerIds) ? proposal.answerIds.length : 0;
  const scope = proposal?.scope && typeof proposal.scope === 'object'
    ? DECISION_SCOPE_KEYS.filter((key) => proposal.scope[key] != null && proposal.scope[key] !== '').map((key) => [key, String(proposal.scope[key])])
    : [];
  const payload = proposal?.payload ?? {};
  const change = typeof proposal?.change === 'string' ? proposal.change
    : payload.statement ?? payload.ruleText ?? (Array.isArray(payload.excludedCompanies) ? payload.excludedCompanies.join(', ') : '');
  return { id: String(proposal?.id ?? ''), kind: proposal?.kind ?? 'other', examples, scope, change: String(change ?? ''),
    exact: preview.exact === true, previewHash: preview.previewHash ?? proposal?.previewHash ?? null, targeted, broad, all,
    settled, settledReopened: settled ? settled.count : Number(counts.settledReopened ?? counts.targeted?.settledReopened ?? 0) };
}
