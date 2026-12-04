import { createDashboardLoader } from './dashboard-loader.js';
import {
  applicationGroup,
  applicationStats,
  compareEventsNewestFirst,
  decisionCard,
  FIT_FILTERS,
  fitLabel,
  flowPercent,
  hasRoleControls,
  latestEvent,
  materialKindLabel,
  openTasks,
  queueSummary,
  REVIEW_FILTERS,
  ROLE_SORTS,
  statFilter,
  STATUS_FLOW_TERMINALS,
  statusFlow,
  suggestedNextAction,
  taskCardHint,
  taskCardSummary,
  taskDeadlineLabel,
  taskDeadlineStatus,
  taskKindLabel,
  toApplyQueue,
  toApplyRow,
  toApplySummaryLine,
  verificationLabel,
} from './dashboard-model.js';

const copy = {
  en: {
    localWorkspace: 'Local workspace', heroEyebrow: 'EVERY STEP, ON RECORD', heroTitle: 'Your job search, at a glance',
    heroBody: 'Applications, submitted materials, and interview updates in one place.',
    reminderTitle: 'Keep progress moving', reminderBody: "When enabled, daily checks follow this workspace's local time zone.",
    statApplied: 'Applications sent', statAppliedNote: 'Confirmed submissions', statWaiting: 'Waiting',
    statWaitingNote: 'Submitted or in assessment', statInterview: 'Interview / Offer', statInterviewNote: 'Active interview or decision',
    statClosed: 'Closed', statClosedNote: 'Sent, then finished, withdrawn, or rejected', statPreparing: 'Preparing',
    statPreparingNote: 'Not yet confirmed as submitted', applicationsTitle: 'All applications',
    applicationsBody: 'Different roles at the same company stay separate.', searchLabel: 'Search applications',
    searchPlaceholder: 'Search company, role, or ID', filterAll: 'All', filterWaiting: 'Waiting',
    filterInterview: 'Interview / Offer', filterClosed: 'Closed', filterPreparing: 'Preparing',
    previousPage: 'Previous page', nextPage: 'Next page', pageLabel: (page, pages, total) => `Page ${page} / ${pages}, ${total} records`,
    loading: 'Loading applications…', emptyTitle: 'No applications found', emptyBody: 'Try a different search or status filter.',
    errorTitle: 'The dashboard could not load', retry: 'Try again', footerPrivacy: 'Local-first · SQLite · Your records stay on this computer',
    currentStage: 'Current stage', appliedDate: 'Applied date', latestUpdate: 'Latest update', suggestedNext: 'Suggested next step',
    details: 'View history and materials', history: 'Application timeline', historyNote: 'Evidence-backed updates, newest first.',
    materials: 'Application materials', materialsNote: 'Draft and submitted files remain distinct.', noHistory: 'No events recorded yet',
    noMaterials: 'No materials recorded yet', noStage: 'No stage recorded', noDate: 'Not provided', noUpdate: 'No update recorded',
    recorded: 'Recorded', source: 'Source', updated: 'Updated', record: 'Record', openJob: 'Open job posting',
    submitted: 'Submitted', draft: 'Draft', verified: 'Verification', checksum: 'SHA-256', openMaterial: 'Open file', openFolder: 'Show in folder', folderOpened: 'Shown in folder', folderError: 'Could not open folder', results: (visible, total) => `${visible} of ${total}`,
    generated: (value) => `Dashboard updated ${value}`, languageLabel: 'Switch dashboard language to Chinese',
    tasksTitle: 'Assessments & interviews', tasksBody: 'Open steps across all applications, soonest deadline first.',
    tasksEmptyTitle: 'No open assessments or interviews', tasksEmptyBody: 'Online assessments, coding tests, and interview steps with deadlines appear here.',
    filterTasks: 'Assessments / interviews', markDone: 'Mark done', undo: 'Undo', taskUpdateError: 'Could not update',
    completedTasks: (count) => `Completed (${count})`, taskCompleted: 'Completed', platform: 'Platform', openLink: 'Open link', deadline: 'Deadline',
    openSteps: 'Open steps', cardTasks: 'Assessment and interview steps', cardTasksNote: 'Deadlines use the workspace time zone.',
    filterQueue: 'Queue', filterSkipped: 'Screened out', queueFacts: 'Role queue details', location: 'Location', skipReason: 'Skip reason',
    sortLabel: 'Sort by', sortDeadline: 'Deadline (soonest first)', sortFit: 'Fit', sortNewest: 'Newest',
    fitFilterLabel: 'Fit', fitAll: 'All', fitHigh: 'High', fitMedium: 'Medium', fitLow: 'Low', fitNone: 'Unrated',
    filterSent: 'Sent', statCardLabel: (stat, count) => `${{
      applied: 'Show sent applications', waiting: 'Show Waiting applications', interview: 'Show Interview / Offer applications',
      closed: 'Show Closed applications', preparing: 'Show Preparing applications',
    }[stat]} (${count})`,
    statTasks: 'Assessments & interviews', statTasksLabel: (count, hint) => `Go to Assessments & interviews (${count}): ${hint}`,
    decisionsTitle: 'Needs your decision', decisionsBody: 'Suggestions drawn from your recent answers. Nothing changes until you accept one.',
    decisionKinds: { fact: 'New fact about you', company_exclusion: 'Company exclusion', screening_rule: 'Screening rule', other: 'Suggestion' },
    decisionExamples: (count) => `From ${count} answer${count === 1 ? '' : 's'}`, decisionScope: 'Applies to', decisionChange: 'Change',
    decisionScopeKeys: { company: 'Company', location_key: 'Location', reason_code: 'Reason', hold_code: 'Hold', function_value: 'Function' },
    decisionPreview: (count) => `${count} role${count === 1 ? '' : 's'} affected`, decisionExact: 'Exact', decisionEstimate: 'Estimate',
    decisionSettled: (count) => `${count} past rejection${count === 1 ? '' : 's'} cite${count === 1 ? 's' : ''} this; re-checked only if you choose`,
    decisionReopenSettled: (count, calls) => `Also re-check ${count} past rejection${count === 1 ? '' : 's'} that cited this fact (about ${calls} re-check${calls === 1 ? '' : 's'})`,
    decisionAccept: 'Accept', decisionReject: 'Reject', decisionCancel: 'Cancel', decisionNote: 'Note (optional)',
    decisionConfirmTargeted: (count) => `Re-check only these ${count}`,
    decisionConfirmAll: (count) => (count == null ? 'Re-check all, as today' : `Re-check all ${count}, as today`),
    decisionCalls: (count) => `about ${count} re-check${count === 1 ? '' : 's'}`,
    decisionConfirmExplain: 'Pick how to re-check. With "only these", the other roles keep their earlier verdict until something else changes them. "All" re-checks every role the change could touch, as today, and costs more.',
    decisionAccepted: 'Accepted.', decisionRejected: 'Rejected. It comes back only if new answers point the same way.',
    decisionChanged: 'This changed since you looked, or a run is active. Look at the new numbers and decide again.',
    decisionFailed: (message) => `Could not save the decision: ${message}`,
    toApplyTitle: 'To apply', toApplyBody: 'Roles waiting for you to apply, soonest deadline first.',
    toApplyToday: 'Apply today', toApplyWeek: 'Due this week', toApplyLater: (count) => `Later (${count})`,
    toApplyNone: (count) => `No confirmed cutoff time (${count})`, openPosting: 'Open posting', deadlineSource: 'Source',
    toApplyEmptyTitle: 'Nothing waiting to apply', toApplyEmptyBody: 'Leads you have not applied to or skipped appear here, soonest deadline first.',
    flowTitle: 'Where applications went',
    flowBody: 'Every submitted application, withdrawn ones left out. Arrows show the share of the step they leave; each outcome also shows its share of all submitted.',
    flowEmpty: 'No submitted applications yet', flowAria: 'Application status flow', flowFilterClear: 'Show all',
    flowFitLabel: 'Fit', flowCompareTitle: 'Which fit level works better', flowCompareSubmitted: 'Comparable', flowCompareProgress: 'Assessment or interview',
    flowCompareInterview: 'Interview', flowCompareRejected: 'Rejected', flowCompareNoReply: 'No reply', flowCompareRecent: 'Too recent',
    flowCompareBest: (level, rate, count) => `${level} leads on interviews so far: ${rate} reached an interview (${count}). Few interviews means this can still change.`,
    flowCompareNoBest: (min) => `No level with ${min} or more comparable applications has an interview yet, so there is no winner yet.`,
    flowCompareBestTag: 'Best', flowCompareSmallTag: 'Small sample', flowCompareAwaitingTag: 'Mostly awaiting a reply',
    flowCompareNotEnough: 'Not enough evidence to change rules yet.',
    flowCompareNote: (days, min) => `Only applications submitted at least ${days} days ago are compared; newer ones have not had time to get an answer (Too recent). Levels are ranked by interview rate: many assessments are sent to every applicant. A level with fewer than ${min} comparable applications is not ranked.`,
    flowShort: { submitted: 'Submitted', assessment: 'Assessment', interview: 'Interview', noReply: 'No reply', rejected: 'Rejected',
      assessmentTodo: 'To do', assessmentWaiting: 'Waiting', assessmentRejected: 'Rejected', offer: 'Offer',
      interviewScheduled: 'Scheduled', interviewAwaitingSchedule: 'Awaiting schedule', interviewAwaitingResult: 'Awaiting result',
      interviewRejected: 'Rejected' },
    flowNames: { submitted: 'Submitted', assessment: 'Assessment / recorded video', interview: 'Live interview', noReply: 'No reply',
      rejected: 'Rejected', assessmentTodo: 'Assessment to do', assessmentWaiting: 'Waiting after assessment',
      assessmentRejected: 'Rejected after assessment', offer: 'Offer', interviewScheduled: 'Interview scheduled',
      interviewAwaitingSchedule: 'Interview awaiting schedule', interviewAwaitingResult: 'Awaiting interview result',
      interviewRejected: 'Rejected after interview', aiPlatform: 'AI platforms (not counted)' },
    flowTotal: (percent) => `total ${percent}`,
    flowEdgeTip: (from, to, count, parent, percent) => `${from} → ${to}: ${count} of ${parent} (${percent})`,
    flowNodeTip: (name, count, percent) => (percent ? `${name}: ${count} · ${percent} of all submitted` : `${name}: ${count}`),
    flowNodeLabel: (tip) => `${tip}. Show these applications`, flowFilterActive: (name, fit) => `Status flow: ${name}${fit ? ` · ${fit}` : ''}`,
    flowAiPlatforms: (count) => `AI platforms: ${count} ${count === 1 ? 'application' : 'applications'}, not counted`,
    reviewFilterLabel: 'Your review', reviewAll: 'All', reviewPending: 'To review', reviewGroup: 'Apply to this role?',
    reviewApply: 'Apply', reviewSkip: 'Skip', reviewSkipConfirm: 'Confirm skip', reviewCancel: 'Cancel', reviewUndo: 'Undo',
    reviewReason: 'Why skip? (optional)',
    reviewDone: { approved: (name) => `Approved to apply: ${name}`, declined: (name) => `Skipped: ${name}. It is under Screened out.`, reset: (name) => `Back to review: ${name}` },
    reviewFailed: (message) => `Could not save: ${message}`,
  },
  'zh-CN': {
    localWorkspace: '本地档案', heroEyebrow: '让每一步都有记录', heroTitle: '求职进度总览',
    heroBody: '申请进展、实际提交的材料与面试记录，放在一起查看。',
    reminderTitle: '每天，留一点时间看进展', reminderBody: '启用后，每日检查会按照当前工作区保存的本地时区运行。',
    statApplied: '实际已投', statAppliedNote: '已确认投递的申请', statWaiting: '等待进展', statWaitingNote: '已投递或正在测评',
    statInterview: '面试 / Offer', statInterviewNote: '面试推进或等待决定', statClosed: '已结束', statClosedNote: '投递后结束、撤回、拒绝或录用',
    statPreparing: '准备中', statPreparingNote: '尚未确认投递', applicationsTitle: '全部申请', applicationsBody: '同一家公司的不同职位，分别记录。',
    searchLabel: '搜索申请', searchPlaceholder: '搜索公司、职位或编号', filterAll: '全部', filterWaiting: '等待进展',
    filterInterview: '面试 / Offer', filterClosed: '已结束', filterPreparing: '准备中', loading: '正在加载申请…',
    previousPage: '上一页', nextPage: '下一页', pageLabel: (page, pages, total) => `第 ${page} / ${pages} 页，共 ${total} 条`,
    emptyTitle: '没有找到申请', emptyBody: '请尝试其他搜索词或状态筛选。', errorTitle: '看板加载失败', retry: '重新加载',
    footerPrivacy: '本地优先 · SQLite · 求职记录保存在这台电脑上', currentStage: '当前阶段', appliedDate: '实际投递日期',
    latestUpdate: '最近进展', suggestedNext: '建议下一步', details: '查看档案与时间线', history: '申请时间线',
    historyNote: '按记录时间从新到旧展示有证据的进展。', materials: '申请材料', materialsNote: '草稿与实际提交文件分别记录。',
    noHistory: '还没有事件记录', noMaterials: '还没有材料记录', noStage: '未记录阶段', noDate: '未提供', noUpdate: '暂无进展记录',
    recorded: '记录时间', source: '来源', updated: '更新', record: '记录', openJob: '打开职位页面', submitted: '已提交', draft: '草稿',
    verified: '验证状态', checksum: 'SHA-256', openMaterial: '打开文件', openFolder: '打开所在文件夹', folderOpened: '已在文件夹中显示', folderError: '无法打开文件夹', results: (visible, total) => `显示 ${visible} / ${total} 条`,
    generated: (value) => `看板更新于 ${value}`, languageLabel: '将看板语言切换为英文',
    tasksTitle: '测评与面试准备', tasksBody: '汇总所有申请中待完成的步骤，截止时间最近的排在前面。',
    tasksEmptyTitle: '暂无待完成的测评或面试', tasksEmptyBody: '在线测评、编程测试和面试等带截止时间的步骤会显示在这里。',
    filterTasks: '测评 / 面试', markDone: '标记完成', undo: '撤销', taskUpdateError: '更新失败',
    completedTasks: (count) => `已完成（${count}）`, taskCompleted: '已完成', platform: '平台', openLink: '打开链接', deadline: '截止时间',
    openSteps: '待完成步骤', cardTasks: '测评与面试步骤', cardTasksNote: '截止时间按工作区时区显示。',
    filterQueue: '投递队列', filterSkipped: '已筛掉', queueFacts: '待投岗位信息', location: '地点', skipReason: '跳过原因',
    sortLabel: '排序', sortDeadline: '截止时间（最近的在前）', sortFit: '匹配度', sortNewest: '最新加入',
    fitFilterLabel: '匹配度', fitAll: '全部', fitHigh: '高', fitMedium: '中', fitLow: '低', fitNone: '未评',
    filterSent: '已投递', statCardLabel: (stat, count) => `${{
      applied: '查看已投递的申请', waiting: '查看等待进展的申请', interview: '查看面试 / Offer 的申请',
      closed: '查看已结束的申请', preparing: '查看准备中的申请',
    }[stat]}（${count}）`,
    statTasks: '测评与面试准备', statTasksLabel: (count, hint) => `前往测评与面试准备（${count}）：${hint}`,
    decisionsTitle: '需要你决定', decisionsBody: '根据你最近的回答提出的建议。你接受之前，什么都不会改。',
    decisionKinds: { fact: '关于你的新事实', company_exclusion: '排除公司', screening_rule: '筛选规则', other: '建议' },
    decisionExamples: (count) => `来自 ${count} 条回答`, decisionScope: '适用范围', decisionChange: '改动',
    decisionScopeKeys: { company: '公司', location_key: '地点', reason_code: '原因', hold_code: '搁置原因', function_value: '职能' },
    decisionPreview: (count) => `影响 ${count} 个岗位`, decisionExact: '精确', decisionEstimate: '估算',
    decisionSettled: (count) => `${count} 个过去的拒绝引用了这条；只有你选择时才重查`,
    decisionReopenSettled: (count, calls) => `同时重查引用这条事实的 ${count} 个过去的拒绝（约 ${calls} 次重新判断）`,
    decisionAccept: '接受', decisionReject: '拒绝', decisionCancel: '取消', decisionNote: '备注（可选）',
    decisionConfirmTargeted: (count) => `只重查这 ${count} 个`,
    decisionConfirmAll: (count) => (count == null ? '全部重查（和现在一样）' : `全部重查 ${count} 个（和现在一样）`),
    decisionCalls: (count) => `约 ${count} 次重新判断`,
    decisionConfirmExplain: '请选择重查范围。选“只重查这些”，其他岗位保留之前的判定，直到别的变化让它们重查；选“全部”，会像现在一样重查所有可能受影响的岗位，花费更多。',
    decisionAccepted: '已接受。', decisionRejected: '已拒绝。只有新的回答再指向同一方向时才会再提。',
    decisionChanged: '你看过之后内容变了，或者有任务正在运行。请看新的数字后再决定。',
    decisionFailed: (message) => `保存失败：${message}`,
    toApplyTitle: '等待我投递', toApplyBody: '等你投递的岗位，截止时间最近的排在前面。',
    toApplyToday: '今天要投', toApplyWeek: '本周截止', toApplyLater: (count) => `稍后（${count}）`,
    toApplyNone: (count) => `无明确截止时间（${count}）`, openPosting: '打开官网', deadlineSource: '截止来源',
    toApplyEmptyTitle: '暂无等待投递的岗位', toApplyEmptyBody: '尚未投递、也没有跳过的线索会显示在这里，截止时间最近的排在前面。',
    flowTitle: '申请去向', flowBody: '所有已投递的申请（不含撤回）。箭头上是占出发那一步的比例，每个结果另附占全部已投的比例。',
    flowEmpty: '还没有已投递的申请', flowAria: '申请状态流向图', flowFilterClear: '查看全部',
    flowFitLabel: '匹配度', flowCompareTitle: '哪种匹配度效果更好', flowCompareSubmitted: '可比申请', flowCompareProgress: '测评或面试',
    flowCompareInterview: '面试', flowCompareRejected: '被拒', flowCompareNoReply: '无回复', flowCompareRecent: '太新未计',
    flowCompareBest: (level, rate, count) => `目前${level}进面试的比例最高：${rate}（${count} 次）。面试次数少，结论还可能变。`,
    flowCompareNoBest: (min) => `可比申请满 ${min} 条的档里还没有人进到面试，暂时分不出高下。`,
    flowCompareBestTag: '最好', flowCompareSmallTag: '样本少', flowCompareAwaitingTag: '多数还在等回复',
    flowCompareNotEnough: '证据还不够，暂时不要据此改规则。',
    flowCompareNote: (days, min) => `只比较投递满 ${days} 天的申请，更新的还没到回复期（太新未计）。按面试率排名：很多测评是投了就自动发的。可比申请少于 ${min} 条的档不参与排名。`,
    flowShort: { submitted: '已投递', assessment: '测评', interview: '面试', noReply: '无回复', rejected: '被拒',
      assessmentTodo: '待完成', assessmentWaiting: '等待结果', assessmentRejected: '测评后被拒', offer: 'Offer',
      interviewScheduled: '已约时间', interviewAwaitingSchedule: '等待约时间', interviewAwaitingResult: '等待面试结果',
      interviewRejected: '面试后被拒' },
    flowNames: { submitted: '已投递', assessment: '测评 / 录屏面试', interview: '真人面试', noReply: '无回复', rejected: '直接被拒',
      assessmentTodo: '测评待完成', assessmentWaiting: '测评后等待结果', assessmentRejected: '测评后被拒', offer: 'Offer',
      interviewScheduled: '面试已约时间', interviewAwaitingSchedule: '面试等待约时间', interviewAwaitingResult: '等待面试结果',
      interviewRejected: '面试后被拒', aiPlatform: 'AI 人才平台（未计入）' },
    flowTotal: (percent) => `占总数 ${percent}`,
    flowEdgeTip: (from, to, count, parent, percent) => `${from} → ${to}：${parent} 个中 ${count} 个（${percent}）`,
    flowNodeTip: (name, count, percent) => (percent ? `${name}：${count} 个，占全部已投 ${percent}` : `${name}：${count} 个`),
    flowNodeLabel: (tip) => `${tip}。查看这些申请`, flowFilterActive: (name, fit) => `状态流向：${name}${fit ? ` · ${fit}` : ''}`,
    flowAiPlatforms: (count) => `AI 人才平台：${count} 个申请，未计入`,
    reviewFilterLabel: '我的审核', reviewAll: '全部', reviewPending: '待审核', reviewGroup: '投不投这个岗位？',
    reviewApply: '投', reviewSkip: '不投', reviewSkipConfirm: '确认不投', reviewCancel: '取消', reviewUndo: '撤销',
    reviewReason: '不投原因（可选）',
    reviewDone: { approved: (name) => `已同意投：${name}`, declined: (name) => `已不投：${name}，可在「已筛掉」里找到`, reset: (name) => `已改回待审核：${name}` },
    reviewFailed: (message) => `保存失败：${message}`,
  },
};

const statusCopy = {
  en: { lead: 'Lead', prepared: 'Prepared', applied: 'Applied', assessment: 'Assessment', interview: 'Interview', offer: 'Offer', rejected: 'Rejected', withdrawn: 'Withdrawn', accepted: 'Accepted', declined: 'Declined' },
  'zh-CN': { lead: '待评估', prepared: '材料已准备', applied: '已投递', assessment: '测评中', interview: '面试中', offer: '已获 Offer', rejected: '被拒绝', withdrawn: '已撤回', accepted: '已接受', declined: '已婉拒' },
};

const sourceCopy = {
  en: { api: 'API', cli: 'CLI', email: 'Email', import: 'Import', manual: 'Manual', system: 'System', 'role-scan': 'Role scan', 'queue-verify': 'Posting check', other: 'Other' },
  'zh-CN': { api: 'API', cli: '命令行', email: '邮件', import: '导入', manual: '手动记录', system: '系统', 'role-scan': '岗位扫描', 'queue-verify': '岗位核对', other: '其他' },
};

const state = {
  summary: null, page: 1, requestedPage: 1, pageSize: 50, total: 0, fitCounts: {}, loading: false, failed: false,
  applications: [], group: 'all', locale: initialLocale(), timezone: 'UTC', generatedAt: null,
  sort: savedChoice('career-journal-role-sort', ROLE_SORTS, 'deadline'), fit: savedChoice('career-journal-role-fit', FIT_FILTERS, 'all'),
  flowFit: savedChoice('career-journal-flow-fit', FIT_FILTERS, 'all'),
  review: savedChoice('career-journal-role-review', REVIEW_FILTERS, 'all'), reviewCounts: {},
  // The card whose Skip reason box is open, the request in flight, and the last outcome (with Undo).
  declining: null, reviewBusy: null, reviewStatus: null,
  // The proposal whose Confirm step is showing, with the preview hash the user saw; only that hash is posted.
  confirming: null, decisionStatus: null,
};
const elements = {
  previous: document.querySelector('#previous-page'), next: document.querySelector('#next-page'), pageLabel: document.querySelector('#page-label'),
  search: document.querySelector('#search'), list: document.querySelector('#applications'), empty: document.querySelector('#empty'),
  loading: document.querySelector('#loading'), error: document.querySelector('#error'), errorMessage: document.querySelector('#error-message'),
  resultCount: document.querySelector('#result-count'), template: document.querySelector('#application-template'),
  languageToggle: document.querySelector('#language-toggle'), generatedAt: document.querySelector('#generated-at'),
  openTasks: document.querySelector('#open-tasks'), doneTasks: document.querySelector('#done-tasks'),
  tasksEmpty: document.querySelector('#tasks-empty'), completedTasks: document.querySelector('#completed-tasks'),
  completedTasksLabel: document.querySelector('#completed-tasks-label'), taskTemplate: document.querySelector('#task-template'),
  applyTemplate: document.querySelector('#apply-template'), applySummary: document.querySelector('#to-apply-summary'),
  applyEmpty: document.querySelector('#to-apply-empty'),
  applyLaterLabel: document.querySelector('#apply-later-label'), applyNoneLabel: document.querySelector('#apply-none-label'),
  roleControls: document.querySelector('#role-controls'),
  reviewStatus: document.querySelector('#review-status'), reviewStatusText: document.querySelector('#review-status-text'),
  reviewStatusUndo: document.querySelector('#review-status-undo'),
  decisionsSection: document.querySelector('#decisions-section'), decisionList: document.querySelector('#decision-list'),
  decisionsStatus: document.querySelector('#decisions-status'),
  tasksCard: document.querySelector('[data-testid="stat-card-tasks"]'), tasksCount: document.querySelector('#stat-tasks'),
  tasksHint: document.querySelector('#stat-tasks-hint'),
  statusTree: document.querySelector('#status-tree'), statusTreeEmpty: document.querySelector('#status-tree-empty'),
  statusTreeTip: document.querySelector('#status-tree-tip'),
  flowFit: document.querySelector('#flow-fit'), flowCompare: document.querySelector('#flow-compare'), flowCompareBody: document.querySelector('#flow-compare-body'), flowCompareLead: document.querySelector('#flow-compare-lead'), flowCompareNote: document.querySelector('#flow-compare-note'),
  flowExcluded: document.querySelector('#flow-excluded'), flowFilter: document.querySelector('#flow-filter'), flowFilterLabel: document.querySelector('#flow-filter-label'),
};

// Remembered view choices are a convenience: without storage the defaults apply.
function savedChoice(key, allowed, fallback) {
  try {
    const saved = localStorage.getItem(key);
    if (allowed.includes(saved)) return saved;
  } catch {}
  return fallback;
}

function saveChoice(key, value) {
  try { localStorage.setItem(key, value); } catch {}
}

function initialLocale() {
  try {
    const saved = localStorage.getItem('career-journal-locale');
    if (saved === 'en' || saved === 'zh-CN') return saved;
  } catch {}
  return navigator.language?.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}

function t(key) { return copy[state.locale][key]; }
function statusLabel(status) { return statusCopy[state.locale][String(status ?? '').toLowerCase()] ?? String(status ?? t('noStage')); }

function formatDate(value, { includeTime = false } = {}) {
  if (!value) return t('noDate');
  if (!includeTime && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return String(value);
  const options = includeTime
    ? { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: state.timezone }
    : { year: 'numeric', month: 'short', day: 'numeric', timeZone: state.timezone };
  try { return new Intl.DateTimeFormat(state.locale, options).format(date); }
  catch { return new Intl.DateTimeFormat(state.locale, { year: 'numeric', month: 'short', day: 'numeric' }).format(date); }
}

function formatDeadline(value, { compact = false, zone = false } = {}) {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return String(value);
  const options = compact
    ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', ...(zone ? { timeZoneName: 'short' } : {}) }
    : { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' };
  try { return new Intl.DateTimeFormat(state.locale, { ...options, timeZone: state.timezone }).format(date); }
  catch { return new Intl.DateTimeFormat(state.locale, options).format(date); }
}

function deadlineBadge(deadline, label = taskDeadlineLabel(deadline, state.locale)) {
  const badge = document.createElement('span');
  badge.className = `task-badge is-${deadline.state}${deadline.urgent && deadline.state !== 'overdue' ? ' is-urgent' : ''}`;
  badge.textContent = label;
  return badge;
}

function taskBadge(task) {
  if (task.status === 'done') {
    const badge = document.createElement('span');
    badge.className = 'task-badge is-done';
    badge.textContent = t('taskCompleted');
    return badge;
  }
  return deadlineBadge(taskDeadlineStatus(task, { timeZone: state.timezone }));
}

const knownTaskKinds = new Set(['assessment', 'interview', 'other']);
function taskKindClass(kind) { return `task-kind task-kind-${knownTaskKinds.has(kind) ? kind : 'other'}`; }

function initials(company) {
  const words = String(company ?? '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  if (words.length === 1) return [...words[0]].slice(0, 2).join('').toUpperCase();
  return `${[...words[0]][0] ?? ''}${[...words[1]][0] ?? ''}`.toUpperCase();
}

function setText(root, selector, value) { root.querySelector(selector).textContent = value; }

function renderTimeline(container, application) {
  const events = [...(application.events ?? [])].sort(compareEventsNewestFirst);
  if (!events.length) {
    const empty = document.createElement('p'); empty.className = 'missing'; empty.textContent = t('noHistory'); container.append(empty); return;
  }
  for (const event of events) {
    const item = document.createElement('li');
    const top = document.createElement('div'); top.className = 'event-top';
    const title = document.createElement('strong'); title.textContent = event.title;
    const time = document.createElement('time'); time.textContent = formatDate(event.occurredAt);
    top.append(title, time); item.append(top);
    if (event.statusAfter) { const stage = document.createElement('div'); stage.className = 'event-stage'; stage.textContent = statusLabel(event.statusAfter); item.append(stage); }
    if (event.note) { const note = document.createElement('p'); note.className = 'event-note'; note.textContent = event.note; item.append(note); }
    const meta = document.createElement('p'); meta.className = 'micro';
    meta.textContent = `${t('recorded')}: ${formatDate(event.recordedAt, { includeTime: true })} · ${t('source')}: ${sourceCopy[state.locale][event.sourceKind] ?? sourceCopy[state.locale].other}`;
    item.append(meta); container.append(item);
  }
}

function renderMaterials(container, application) {
  const artifacts = [...(application.artifacts ?? [])].sort((left, right) => {
    if (left.lifecycle !== right.lifecycle) return left.lifecycle === 'submitted' ? -1 : 1;
    return (Date.parse(right.recordedAt) || 0) - (Date.parse(left.recordedAt) || 0);
  });
  if (!artifacts.length) {
    const empty = document.createElement('p'); empty.className = 'missing'; empty.textContent = t('noMaterials'); container.append(empty); return;
  }
  for (const artifact of artifacts) {
    const card = document.createElement('article'); card.className = `material-card ${artifact.lifecycle === 'submitted' ? 'submitted' : ''}`;
    card.dataset.artifactId = artifact.id;
    const lifecycle = document.createElement('p'); lifecycle.className = 'eyebrow'; lifecycle.textContent = artifact.lifecycle === 'submitted' ? t('submitted') : t('draft');
    const name = document.createElement('div'); name.className = 'file-name'; name.textContent = artifact.fileName;
    const meta = document.createElement('p'); meta.className = 'material-meta';
    const materialDate = artifact.lifecycle === 'submitted' ? artifact.submittedAt : artifact.recordedAt;
    meta.textContent = `${materialKindLabel(artifact.kind, state.locale)} · ${formatDate(materialDate)} · ${t('verified')}: ${verificationLabel(artifact.verification, state.locale)}`;
    card.append(lifecycle, name, meta);
    if (artifact.sha256) { const checksum = document.createElement('div'); checksum.className = 'material-checksum'; checksum.textContent = `${t('checksum')}: ${artifact.sha256}`; card.append(checksum); }
    const openLink = document.createElement('a');
    openLink.className = 'material-open';
    openLink.href = `/api/artifacts/${encodeURIComponent(artifact.id)}/file`;
    openLink.target = '_blank';
    openLink.rel = 'noreferrer';
    openLink.textContent = t('openMaterial');
    openLink.setAttribute('aria-label', `${t('openMaterial')}: ${artifact.fileName}`);
    const revealButton = document.createElement('button');
    revealButton.className = 'material-reveal';
    revealButton.type = 'button';
    revealButton.textContent = t('openFolder');
    revealButton.setAttribute('aria-label', `${t('openFolder')}: ${artifact.fileName}`);
    revealButton.addEventListener('click', async () => {
      revealButton.disabled = true;
      try {
        const response = await fetch(`/api/artifacts/${encodeURIComponent(artifact.id)}/reveal`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
        });
        if (!response.ok) throw new Error('Reveal failed');
        revealButton.textContent = t('folderOpened');
      } catch {
        revealButton.textContent = t('folderError');
      } finally {
        window.setTimeout(() => { revealButton.textContent = t('openFolder'); revealButton.disabled = false; }, 1800);
      }
    });
    const actions = document.createElement('div'); actions.className = 'material-actions'; actions.append(openLink, revealButton);
    card.append(actions);
    container.append(card);
  }
}

async function updateTaskStatus(task, status, button) {
  button.disabled = true;
  try {
    const response = await fetch(`/api/tasks/${encodeURIComponent(task.id)}/status`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status }),
    });
    if (!response.ok) throw new Error('Task update failed');
    await load(state.requestedPage);
  } catch {
    button.textContent = t('taskUpdateError');
    window.setTimeout(() => { button.textContent = status === 'done' ? t('markDone') : t('undo'); button.disabled = false; }, 1800);
  }
}

function renderTaskRow(task) {
  const fragment = elements.taskTemplate.content.cloneNode(true);
  const row = fragment.querySelector('.task-row');
  const completed = task.status === 'done';
  row.dataset.taskId = task.id;
  row.classList.toggle('is-completed', completed);
  setText(row, '.task-company', task.company);
  setText(row, '.task-role', task.role);
  setText(row, '.task-title', task.title);
  const kind = row.querySelector('.task-kind'); kind.className = taskKindClass(task.kind); kind.textContent = taskKindLabel(task.kind, state.locale);
  const platform = row.querySelector('.task-platform');
  platform.textContent = task.platform ? `${t('platform')}: ${task.platform}` : '';
  platform.hidden = !task.platform;
  const link = row.querySelector('.task-link');
  const safeLink = /^https?:\/\//i.test(task.link ?? '') ? task.link : '';
  link.textContent = safeLink ? t('openLink') : '';
  if (safeLink) link.href = safeLink; else link.removeAttribute('href');
  link.setAttribute('aria-label', safeLink ? `${t('openLink')}: ${task.title}` : '');
  link.hidden = !safeLink;
  const dueNote = row.querySelector('.task-due-note');
  dueNote.textContent = task.dueNote ?? '';
  dueNote.hidden = !task.dueNote;
  const deadline = row.querySelector('.task-deadline');
  if (task.dueAt) { deadline.dateTime = task.dueAt; deadline.textContent = formatDeadline(task.dueAt); }
  deadline.hidden = !task.dueAt;
  row.querySelector('.task-badge').replaceWith(taskBadge(task));
  const action = row.querySelector('.task-action');
  const label = completed ? t('undo') : t('markDone');
  action.textContent = label;
  action.setAttribute('aria-label', `${label}: ${task.title}`);
  action.addEventListener('click', () => updateTaskStatus(task, completed ? 'open' : 'done', action));
  return fragment;
}

// The Assessments & interviews card counts open steps; it turns amber when a
// step is past due or due within 2 days.
function renderTasksCard() {
  const summary = state.summary?.taskCardSummary ?? taskCardSummary([]);
  const hint = taskCardHint(summary, { locale: state.locale, timeZone: state.timezone });
  elements.tasksCount.textContent = summary.open;
  elements.tasksHint.textContent = hint;
  elements.tasksCard.classList.toggle('is-urgent', summary.urgent);
  elements.tasksCard.setAttribute('aria-label', t('statTasksLabel')(summary.open, hint));
}

function renderTasks() {
  const { open, done } = state.summary?.taskQueue ?? { open: [], done: [] };
  elements.openTasks.replaceChildren(...open.map(renderTaskRow));
  elements.openTasks.hidden = open.length === 0;
  elements.tasksEmpty.hidden = open.length !== 0;
  elements.doneTasks.replaceChildren(...done.map(renderTaskRow));
  elements.completedTasks.hidden = done.length === 0;
  elements.completedTasksLabel.textContent = t('completedTasks')(done.length);
}

function renderDeadlineReview(review) {
  const note = document.createElement('p');
  note.className = 'task-due-note';
  note.textContent = review.label;
  if (review.sourceUrl) {
    const source = document.createElement('a');
    source.href = review.sourceUrl;
    source.target = '_blank';
    source.rel = 'noopener noreferrer';
    source.textContent = t('deadlineSource');
    note.append(' · ', source);
  }
  return note;
}

function renderDecisionCard(card) {
  const id = escapeXml(card.id);
  const scope = card.scope.map(([key, value]) => `<div><dt>${escapeXml(t('decisionScopeKeys')[key] ?? key)}</dt><dd>${escapeXml(value)}</dd></div>`).join('');
  const badge = card.exact ? `<em class="decision-badge is-exact">${escapeXml(t('decisionExact'))}</em>`
    : `<em class="decision-badge">${escapeXml(t('decisionEstimate'))}</em>`;
  const settled = card.settledReopened ? ` · ${escapeXml(t('decisionSettled')(card.settledReopened))}` : '';
  const confirming = state.confirming?.id === card.id;
  const button = (action, label, extra = '') => `<button class="decision-button${extra}" type="button" data-proposal-action="${action}" data-proposal-id="${id}">${escapeXml(label)}</button>`;
  const actions = confirming
    ? `<div class="decision-confirm" role="group" aria-label="${escapeXml(t('decisionAccept'))}"><p>${escapeXml(t('decisionConfirmExplain'))}</p>`
      // Unchecked by default: reopening past rejections is an extra, paid choice.
      + (card.settled?.count > 0 ? `<label class="decision-reopen"><input type="checkbox" data-reopen-settled="${id}"> ${escapeXml(t('decisionReopenSettled')(card.settled.count, card.settled.judgeCalls))}</label>` : '')
      + `<div class="decision-actions">${button('confirm-targeted', `${t('decisionConfirmTargeted')(card.targeted.count)} (${t('decisionCalls')(card.targeted.judgeCalls)})`, ' is-primary')}`
      + button('confirm-all', card.all ? `${t('decisionConfirmAll')(card.all.count)} (${t('decisionCalls')(card.all.judgeCalls)})` : t('decisionConfirmAll')(null))
      + `${button('cancel', t('decisionCancel'), ' is-quiet')}</div></div>`
    : `<div class="decision-actions"><input class="decision-note" type="text" data-decision-note="${id}" placeholder="${escapeXml(t('decisionNote'))}" aria-label="${escapeXml(t('decisionNote'))}">`
      + `${button('accept', t('decisionAccept'), ' is-primary')}${button('reject', t('decisionReject'))}</div>`;
  return `<article class="decision-card" data-proposal-id="${id}" data-testid="decision-card">`
    + `<header><span class="decision-kind">${escapeXml(t('decisionKinds')[card.kind] ?? t('decisionKinds').other)}</span>`
    + `<span class="decision-examples">${escapeXml(t('decisionExamples')(card.examples))}</span></header>`
    + (card.change ? `<p class="decision-change"><span>${escapeXml(t('decisionChange'))}</span> ${escapeXml(card.change)}</p>` : '')
    + (scope ? `<dl class="decision-scope" aria-label="${escapeXml(t('decisionScope'))}">${scope}</dl>` : '')
    + `<p class="decision-preview">${escapeXml(t('decisionPreview')(card.targeted.count))}${settled} ${badge}</p>${actions}</article>`;
}

function renderDecisions() {
  const cards = (state.summary?.decisions ?? []).map(decisionCard).filter((card) => card.id);
  const status = state.decisionStatus;
  elements.decisionsStatus.textContent = status ? (status.message == null ? t(status.key) : t(status.key)(status.message)) : '';
  elements.decisionsStatus.hidden = !status;
  // Hidden when there is nothing to decide, except right after a decision so its outcome stays readable.
  elements.decisionsSection.hidden = !cards.length && !status;
  elements.decisionList.innerHTML = cards.map(renderDecisionCard).join('');
}

async function decide(id, action) {
  let url, body;
  if (action === 'reject') {
    const note = [...document.querySelectorAll('[data-decision-note]')].find((input) => input.dataset.decisionNote === id)?.value ?? '';
    url = `/api/proposals/${encodeURIComponent(id)}/reject`; body = { note };
  } else {
    // A confirm counts only for the proposal whose Confirm step was shown, with the hash that was shown.
    if (state.confirming?.id !== id || !state.confirming.previewHash) return;
    url = `/api/proposals/${encodeURIComponent(id)}/accept`;
    const reopenSettled = [...document.querySelectorAll('[data-reopen-settled]')].find((input) => input.dataset.reopenSettled === id)?.checked === true;
    body = { previewHash: state.confirming.previewHash, recheck: action === 'confirm-targeted' ? 'targeted' : 'all', reopenSettled };
  }
  state.confirming = null;
  try {
    const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
    if (response.ok) state.decisionStatus = { key: action === 'reject' ? 'decisionRejected' : 'decisionAccepted' };
    else if (response.status === 409) state.decisionStatus = { key: 'decisionChanged' };
    else state.decisionStatus = { key: 'decisionFailed', message: (await response.json().catch(() => ({})))?.error ?? `HTTP ${response.status}` };
  } catch (error) {
    state.decisionStatus = { key: 'decisionFailed', message: error.message };
  }
  renderDecisions();
  load(state.page);
}

function renderApplyRow(application, now) {
  const summary = toApplyRow(application, { locale: state.locale, now, timeZone: state.timezone });
  const fragment = elements.applyTemplate.content.cloneNode(true);
  const row = fragment.querySelector('.apply-row');
  row.dataset.applicationId = summary.id;
  setText(row, '.apply-company', summary.company);
  setText(row, '.apply-role', summary.role);
  const fit = row.querySelector('.fit-badge');
  fit.className = `fit-badge fit-${summary.fit.level}`;
  fit.textContent = summary.fit.label;
  if (summary.fit.note) fit.title = summary.fit.note;
  const location = row.querySelector('.apply-location');
  location.textContent = summary.location ? `${t('location')}: ${summary.location}` : '';
  location.hidden = !summary.location;
  const check = row.querySelector('.apply-check');
  check.className = `queue-check apply-check is-${summary.check.state}`;
  check.textContent = summary.check.label;
  const deadline = row.querySelector('.apply-deadline');
  const badge = row.querySelector('.task-badge');
  if (summary.deadline.at) {
    deadline.dateTime = summary.deadline.at;
    deadline.textContent = formatDeadline(summary.deadline.at, { compact: true, zone: true });
    badge.replaceWith(deadlineBadge(summary.deadline.status, summary.deadline.label));
  } else {
    row.querySelector('.task-when').hidden = true;
  }
  if (summary.deadline.review) row.querySelector('.task-main').append(renderDeadlineReview(summary.deadline.review));
  const link = row.querySelector('.apply-link');
  if (summary.jobUrl) {
    link.href = summary.jobUrl;
    link.textContent = t('openPosting');
    link.setAttribute('aria-label', `${t('openPosting')}: ${summary.company} · ${summary.role}`);
  } else link.remove();
  return fragment;
}

function renderToApply() {
  const now = Date.now();
  const groups = state.summary?.toApplyQueue ?? toApplyQueue([]);
  for (const key of ['today', 'week', 'later', 'none']) {
    document.querySelector(`#apply-${key}-rows`).replaceChildren(...groups[key].map((application) => renderApplyRow(application, now)));
    document.querySelector(`#apply-group-${key}`).hidden = groups[key].length === 0;
  }
  document.querySelector('#apply-today-count').textContent = groups.today.length;
  document.querySelector('#apply-week-count').textContent = groups.week.length;
  elements.applyLaterLabel.textContent = t('toApplyLater')(groups.later.length);
  elements.applyNoneLabel.textContent = t('toApplyNone')(groups.none.length);
  const line = toApplySummaryLine(groups, state.locale);
  elements.applySummary.textContent = line;
  elements.applySummary.hidden = !line;
  elements.applyEmpty.hidden = Boolean(line);
}

function renderCardTasks(card, application) {
  const pending = openTasks(application);
  const line = card.querySelector('.card-tasks');
  line.hidden = pending.length === 0;
  setText(card, '.card-tasks-label', t('openSteps'));
  card.querySelector('.card-task-chips').replaceChildren(...pending.map((task) => {
    const chip = document.createElement('li'); chip.className = 'card-task-chip';
    const title = document.createElement('span'); title.className = 'card-task-name'; title.textContent = task.title;
    chip.append(title);
    if (task.dueAt) { const due = document.createElement('time'); due.dateTime = task.dueAt; due.textContent = formatDeadline(task.dueAt, { compact: true }); chip.append(due); }
    chip.append(taskBadge(task));
    return chip;
  }));

  const tasks = [...pending, ...(application.tasks ?? []).filter((task) => task.status !== 'open')];
  const section = card.querySelector('.card-task-section');
  section.hidden = tasks.length === 0;
  setText(card, '.card-task-title', t('cardTasks'));
  setText(card, '.card-task-note', t('cardTasksNote'));
  card.querySelector('.card-task-list').replaceChildren(...tasks.map((task) => {
    const item = document.createElement('li'); item.className = `card-task-item${task.status === 'done' ? ' is-completed' : ''}`;
    const top = document.createElement('div'); top.className = 'event-top';
    const title = document.createElement('strong'); title.textContent = task.title;
    top.append(title, taskBadge(task));
    const meta = document.createElement('p'); meta.className = 'micro';
    meta.textContent = [
      taskKindLabel(task.kind, state.locale),
      task.platform ? `${t('platform')}: ${task.platform}` : null,
      `${t('deadline')}: ${task.dueAt ? formatDeadline(task.dueAt) : taskDeadlineLabel({ state: 'none' }, state.locale)}`,
    ].filter(Boolean).join(' · ');
    item.append(top, meta);
    for (const value of [task.dueNote, task.note].filter(Boolean)) {
      const note = document.createElement('p'); note.className = 'event-note'; note.textContent = value; item.append(note);
    }
    return item;
  }));
}

function queueFact(className, label, ...content) {
  const item = document.createElement('li'); item.className = `card-queue-fact ${className}`;
  const name = document.createElement('span'); name.className = 'card-queue-label'; name.textContent = label;
  const value = document.createElement('span'); value.className = 'card-queue-value'; value.append(...content);
  item.append(name, value);
  return item;
}

function renderQueue(card, application) {
  const summary = queueSummary(application, { locale: state.locale, timeZone: state.timezone });
  const line = card.querySelector('.card-queue');
  const skip = card.querySelector('.card-skip');
  line.hidden = !summary;
  skip.hidden = !summary?.skipReason;
  if (!summary) return;
  line.setAttribute('aria-label', t('queueFacts'));
  const fit = line.querySelector('.fit-badge');
  fit.className = `fit-badge fit-${summary.fit.level}`;
  fit.textContent = summary.fit.label;
  if (summary.fit.note) fit.title = summary.fit.note; else fit.removeAttribute('title');

  const facts = [];
  if (summary.deadline.at || summary.deadline.status || summary.deadline.review) {
    const content = [];
    if (summary.deadline.at) {
      const time = document.createElement('time'); time.dateTime = summary.deadline.at;
      time.textContent = formatDeadline(summary.deadline.at, { compact: true, zone: true });
      content.push(time);
    }
    if (summary.deadline.status && (summary.deadline.at || !summary.deadline.review)) content.push(deadlineBadge(summary.deadline.status, summary.deadline.hint));
    if (summary.deadline.review) content.push(renderDeadlineReview(summary.deadline.review));
    facts.push(queueFact('queue-deadline', t('deadline'), ...content));
  }
  if (summary.location) facts.push(queueFact('queue-location', t('location'), summary.location));
  if (summary.source) facts.push(queueFact('queue-source', t('source'), summary.source));
  const check = document.createElement('li');
  check.className = `card-queue-fact queue-check is-${summary.check.state}`;
  check.textContent = summary.check.at ? `${summary.check.label} · ${formatDate(summary.check.at)}` : summary.check.label;
  facts.push(check);
  line.querySelector('.card-queue-facts').replaceChildren(...facts);

  if (summary.skipReason) {
    setText(skip, '.card-skip-label', t('skipReason'));
    setText(skip, '.card-skip-reason', summary.skipReason);
  }
  renderReview(card.querySelector('.card-review'), application, summary.review);
}

function reviewButton(action, label, className, id) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `review-button ${className}`;
  button.dataset.reviewAction = action;
  button.dataset.reviewId = id;
  button.textContent = label;
  button.disabled = state.reviewBusy === id;
  return button;
}

// Apply / Skip while the user has not decided; Skip first asks for an optional one-line reason. Once decided: a chip and Undo.
function renderReview(container, application, review) {
  container.hidden = !review?.state;
  if (!review?.state) { container.replaceChildren(); return; }
  container.setAttribute('aria-label', t('reviewGroup'));
  const id = application.id;
  const parts = [];
  if (review.canDecide && state.declining === id) {
    const input = document.createElement('input');
    input.type = 'text'; input.className = 'review-reason'; input.maxLength = 200; input.dataset.reviewReason = id;
    input.placeholder = t('reviewReason'); input.setAttribute('aria-label', t('reviewReason'));
    parts.push(input, reviewButton('skip', t('reviewSkipConfirm'), 'is-skip', id), reviewButton('cancel', t('reviewCancel'), 'is-quiet', id));
  } else if (review.canDecide) {
    const label = document.createElement('span'); label.className = 'card-review-label'; label.textContent = t('reviewGroup');
    parts.push(label, reviewButton('apply', t('reviewApply'), 'is-apply', id), reviewButton('ask-skip', t('reviewSkip'), 'is-skip', id));
  } else {
    const chip = document.createElement('span'); chip.className = `review-chip is-${review.state}`; chip.textContent = review.label;
    parts.push(chip);
    if (review.canReset) parts.push(reviewButton('reset', t('reviewUndo'), 'is-quiet', id));
  }
  container.replaceChildren(...parts);
}

function renderReviewStatus() {
  const status = state.reviewStatus;
  elements.reviewStatus.hidden = !status;
  if (!status) return;
  elements.reviewStatus.classList.toggle('is-error', Boolean(status.error));
  elements.reviewStatusText.textContent = status.error ? t('reviewFailed')(status.error) : t('reviewDone')[status.outcome](status.name);
  const undo = !status.error && status.outcome !== 'reset';
  elements.reviewStatusUndo.hidden = !undo;
  elements.reviewStatusUndo.textContent = t('reviewUndo');
  elements.reviewStatusUndo.dataset.reviewId = status.id;
}

async function reviewRole(id, decision) {
  const application = state.applications.find((item) => item.id === id);
  const name = application ? `${application.company} · ${application.role}` : state.reviewStatus?.id === id ? state.reviewStatus.name : id;
  const body = { decision };
  if (decision === 'skip') body.reason = [...document.querySelectorAll('[data-review-reason]')].find((input) => input.dataset.reviewReason === id)?.value ?? '';
  state.reviewBusy = id;
  render();
  try {
    const response = await fetch(`/api/applications/${encodeURIComponent(id)}/review`, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error((await response.json().catch(() => ({})))?.error ?? `HTTP ${response.status}`);
    state.reviewStatus = { id, name, outcome: { apply: 'approved', skip: 'declined', reset: 'reset' }[decision] };
    state.declining = null;
  } catch (error) {
    state.reviewStatus = { id, name, error: error.message };
  }
  state.reviewBusy = null;
  load(state.page);
}

function renderCard(application) {
  const fragment = elements.template.content.cloneNode(true);
  const card = fragment.querySelector('.application-card');
  const group = applicationGroup(application);
  card.dataset.applicationId = application.id;
  card.dataset.group = group;
  setText(card, '.company-avatar', initials(application.company));
  setText(card, '.company', application.company);
  setText(card, '.job-id', application.externalId ? `#${application.externalId}` : application.id);
  setText(card, '.role', application.role);
  const status = card.querySelector('.status'); status.className = `status status-${group}`; status.textContent = statusLabel(application.status);
  renderQueue(card, application);
  setText(card, '[data-field-label="stage"]', t('currentStage'));
  setText(card, '[data-field-label="applied"]', t('appliedDate'));
  setText(card, '[data-field-label="latest"]', t('latestUpdate'));
  setText(card, '.stage', application.stage || t('noStage'));
  setText(card, '.applied', formatDate(application.appliedAt));
  const recent = latestEvent(application);
  setText(card, '.latest', recent ? [recent.title, recent.note].filter(Boolean).join(': ') : t('noUpdate'));
  setText(card, '.next-action-label', t('suggestedNext'));
  setText(card, '.next-action-copy', suggestedNextAction(application, state.locale));
  setText(card, '.details-label', t('details'));
  setText(card, '.history-title', t('history'));
  setText(card, '.history-note', t('historyNote'));
  setText(card, '.materials-title', t('materials'));
  setText(card, '.materials-note', t('materialsNote'));
  renderCardTasks(card, application);
  renderTimeline(card.querySelector('.timeline'), application);
  renderMaterials(card.querySelector('.material-list'), application);
  const jobLink = card.querySelector('.job-link');
  if (application.jobUrl) { jobLink.href = application.jobUrl; jobLink.textContent = t('openJob'); jobLink.hidden = false; }
  setText(card, '.record-id', `${t('record')}: ${application.id}`);
  setText(card, '.updated-at', `${t('updated')}: ${formatDate(application.updatedAt, { includeTime: true })}`);
  return fragment;
}

// Status flow, left to right: the Submitted box, junction dots for the
// Assessment and Interview stages, and outcome leaves. Fixed layout in an
// 800 x 450 viewBox; arrows carry the share of their parent and grow with sqrt(count).
const FLOW_LEAF = { width: 136, height: 46 };
const FLOW_ROOT = { x: 8, y: 256, width: 112, height: 48 };
const FLOW_DOT_RADIUS = 7;
const FLOW_DOTS = { assessment: [250, 280], interview: [470, 139] };
const FLOW_LEAVES = {
  noReply: [180, 340], rejected: [180, 394],
  assessmentTodo: [440, 226], assessmentWaiting: [440, 280], assessmentRejected: [440, 334],
  offer: [652, 8], interviewScheduled: [652, 62], interviewAwaitingSchedule: [652, 116],
  interviewAwaitingResult: [652, 170], interviewRejected: [652, 224],
};
const FLOW_TONES = {
  submitted: 'progress', assessment: 'progress', interview: 'interview', noReply: 'wait', rejected: 'reject',
  assessmentTodo: 'action', assessmentWaiting: 'wait', assessmentRejected: 'reject', offer: 'interview',
  interviewScheduled: 'interview', interviewAwaitingSchedule: 'interview', interviewAwaitingResult: 'interview', interviewRejected: 'reject',
};
const FLOW_ARROW = 10;

function escapeXml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
}

// Cubic Bezier control points for one arrow; the arrowhead fills the last FLOW_ARROW units.
function flowEdgePoints({ from, to }) {
  if (from === 'submitted' && to === 'interview') {
    // Up out of the Submitted box and over the Assessment dot.
    const start = [FLOW_ROOT.x + FLOW_ROOT.width / 2, FLOW_ROOT.y];
    const end = [FLOW_DOTS.interview[0] - FLOW_DOT_RADIUS - FLOW_ARROW, FLOW_DOTS.interview[1]];
    return [start, [start[0], end[1]], [start[0] + (end[0] - start[0]) * 0.4, end[1]], end];
  }
  if (from === 'assessment' && to === 'interview') {
    // Into the bottom of the Interview dot, so the two incoming arrows stay apart.
    const start = [FLOW_DOTS.assessment[0] + FLOW_DOT_RADIUS, FLOW_DOTS.assessment[1]];
    const end = [FLOW_DOTS.interview[0], FLOW_DOTS.interview[1] + FLOW_DOT_RADIUS + FLOW_ARROW];
    return [start, [start[0] + (end[0] - start[0]) * 0.6, start[1]], [end[0], end[1] + 60], end];
  }
  const rootStarts = { assessment: 280, noReply: 288, rejected: 296 };
  const start = from === 'submitted'
    ? [FLOW_ROOT.x + FLOW_ROOT.width, rootStarts[to]]
    : [FLOW_DOTS[from][0] + FLOW_DOT_RADIUS, FLOW_DOTS[from][1]];
  const end = FLOW_DOTS[to]
    ? [FLOW_DOTS[to][0] - FLOW_DOT_RADIUS - FLOW_ARROW, FLOW_DOTS[to][1]]
    : [FLOW_LEAVES[to][0] - FLOW_ARROW, FLOW_LEAVES[to][1] + FLOW_LEAF.height / 2];
  const middle = (start[0] + end[0]) / 2;
  return [start, [middle, start[1]], [middle, end[1]], end];
}

function flowNodeAttributes(node, tip, selected) {
  return `tabindex="0" role="button" data-flow-node="${node}" aria-label="${escapeXml(t('flowNodeLabel')(tip))}" data-tip="${escapeXml(tip)}"${node === selected ? ' aria-current="true"' : ''}`;
}

// Fit is an optional dimension of the flow. The chips show only when some submitted application
// has a fit level; All draws the unfiltered flow, a level draws the same chart for that level only.
function flowFitActive() {
  const byFit = state.summary?.statusFlowByFit;
  return Boolean(byFit) && ['high', 'medium', 'low'].some((level) => byFit[level]?.total > 0);
}

function currentFlowFit() {
  return flowFitActive() ? state.flowFit : 'all';
}

function renderFlowFit() {
  const byFit = state.summary?.statusFlowByFit;
  const active = flowFitActive();
  elements.flowFit.hidden = !active;
  elements.flowCompare.hidden = !active;
  if (!active) { elements.flowCompareBody.replaceChildren(); return; }
  for (const level of FIT_FILTERS) document.querySelector(`[data-flow-fit-count="${level}"]`).textContent = byFit[level]?.total ?? 0;
  document.querySelectorAll('[data-flow-fit]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.flowFit === state.flowFit)));
  // Unrated is a defect signal (every submitted application gets a fit): the chip shows only while some exist.
  document.querySelector('[data-flow-fit="none"]').hidden = !(byFit.none?.total > 0);
  const outcomes = state.summary.fitOutcomes;
  if (!outcomes) { elements.flowCompare.hidden = true; return; }
  const rate = (count, row) => (row.submitted ? flowPercent(count, row.submitted) : '—');
  const best = outcomes.rows.find((row) => row.level === outcomes.best);
  const lead = best ? t('flowCompareBest')(fitLabel(best.level, state.locale), rate(best.interview, best), best.interview) : t('flowCompareNoBest')(outcomes.minSample);
  // Older servers send no bestReliable: say nothing extra rather than guess.
  elements.flowCompareLead.textContent = outcomes.bestReliable === false ? `${lead} ${t('flowCompareNotEnough')}` : lead;
  elements.flowCompareNote.textContent = t('flowCompareNote')(outcomes.matureDays, outcomes.minSample);
  elements.flowCompareBody.innerHTML = outcomes.rows.filter((row) => row.level !== 'none' || row.submitted || row.recent).map((row) => {
    const cell = (count) => `<td><b>${escapeXml(rate(count, row))}</b> <span>${count}</span></td>`;
    const tag = row.level === outcomes.best ? `<em class="flow-compare-tag is-best">${escapeXml(t('flowCompareBestTag'))}</em>`
      : row.submitted && row.submitted < outcomes.minSample ? `<em class="flow-compare-tag">${escapeXml(t('flowCompareSmallTag'))}</em>` : '';
    const awaitingTag = row.evidence === 'awaiting' ? `<em class="flow-compare-tag is-awaiting">${escapeXml(t('flowCompareAwaitingTag'))}</em>` : '';
    const classes = ['flow-compare-row', row.level === outcomes.best ? 'is-best' : '', row.level === currentFlowFit() ? 'is-selected' : ''].filter(Boolean).join(' ');
    return `<tr class="${classes}"><th scope="row">${escapeXml(fitLabel(row.level, state.locale))}${tag}${awaitingTag}</th><td><b>${row.submitted}</b></td>`
      + `${cell(row.progressed)}${cell(row.interview)}${cell(row.rejected)}${cell(row.noReply)}<td>${row.recent}</td></tr>`;
  }).join('');
}

function renderStatusTree() {
  renderFlowFit();
  const flow = state.summary?.statusFlowByFit?.[currentFlowFit()] ?? state.summary?.statusFlow ?? statusFlow([]);
  const empty = !flow.total;
  elements.statusTreeEmpty.hidden = !empty;
  elements.statusTree.hidden = empty;
  elements.statusTreeTip.hidden = true;
  elements.flowExcluded.hidden = !flow.aiPlatform;
  elements.flowExcluded.textContent = flow.aiPlatform ? t('flowAiPlatforms')(flow.aiPlatform) : '';
  elements.flowExcluded.setAttribute('aria-pressed', String(state.group === 'flow-aiPlatform'));
  if (empty) { elements.statusTree.innerHTML = ''; return; }
  const short = t('flowShort'), names = t('flowNames');
  const selected = state.group.startsWith('flow-') ? state.group.slice(5) : null;
  const classes = (node, ...extra) => ['flow-node', `tone-${FLOW_TONES[node]}`, ...extra, node === selected ? 'is-selected' : ''].filter(Boolean).join(' ');
  const edges = flow.edges.map((edge) => {
    const parent = flow.counts[edge.from];
    const percent = flowPercent(edge.count, parent);
    const [p0, p1, p2, p3] = flowEdgePoints(edge);
    const labelX = (p0[0] + 3 * p1[0] + 3 * p2[0] + p3[0]) / 8;
    const labelY = (p0[1] + 3 * p1[1] + 3 * p2[1] + p3[1]) / 8;
    const width = Math.max(1.2, 10 * Math.sqrt(edge.count / flow.total)).toFixed(1);
    const tip = t('flowEdgeTip')(names[edge.from], names[edge.to], edge.count, parent, percent);
    const d = `M${p0.join(',')} C${p1.join(',')} ${p2.join(',')} ${p3.join(',')}`;
    return `<g class="flow-edge tone-${FLOW_TONES[edge.to]}${edge.count ? '' : ' is-zero'}" tabindex="0" role="img" aria-label="${escapeXml(tip)}" data-tip="${escapeXml(tip)}">
      <path class="flow-hit" d="${d}"/><path class="flow-line" d="${d}" stroke-width="${width}" marker-end="url(#flow-arrow-${FLOW_TONES[edge.to]})"/>
      <text class="flow-percent" x="${labelX.toFixed(1)}" y="${(labelY + 4).toFixed(1)}" text-anchor="middle">${escapeXml(percent)}</text></g>`;
  });
  const root = (() => {
    const { x, y, width, height } = FLOW_ROOT;
    const tip = t('flowNodeTip')(names.submitted, flow.total, '');
    return `<g class="${classes('submitted', 'is-root')}" ${flowNodeAttributes('submitted', tip, selected)}>
      <rect x="${x}" y="${y}" width="${width}" height="${height}" rx="10"/>
      <text class="flow-name" x="${x + width / 2}" y="${y + 20}" text-anchor="middle">${escapeXml(short.submitted)}</text>
      <text class="flow-count" x="${x + width / 2}" y="${y + 38}" text-anchor="middle">${flow.total}</text></g>`;
  })();
  const dots = Object.entries(FLOW_DOTS).map(([node, [cx, cy]]) => {
    const tip = t('flowNodeTip')(names[node], flow.counts[node], '');
    return `<g class="${classes(node, 'is-stage')}" ${flowNodeAttributes(node, tip, selected)}>
      <circle class="flow-dot-hit" cx="${cx}" cy="${cy}" r="18"/><circle class="flow-dot" cx="${cx}" cy="${cy}" r="${FLOW_DOT_RADIUS}"/>
      <text class="flow-stage" x="${cx - 10}" y="${cy - 11}" text-anchor="end">${escapeXml(short[node])} <tspan class="flow-stage-count">${flow.counts[node]}</tspan></text></g>`;
  });
  const leaves = Object.entries(FLOW_LEAVES).map(([node, [x, y]]) => {
    const count = flow.counts[node];
    const total = flowPercent(count, flow.total);
    const tip = t('flowNodeTip')(names[node], count, total);
    const cx = x + FLOW_LEAF.width / 2;
    return `<g class="${classes(node, 'is-terminal', node === 'offer' && !count ? 'is-placeholder' : '')}" ${flowNodeAttributes(node, tip, selected)}>
      <rect x="${x}" y="${y}" width="${FLOW_LEAF.width}" height="${FLOW_LEAF.height}" rx="9"/>
      <text class="flow-name" x="${cx}" y="${y + 19}" text-anchor="middle">${escapeXml(short[node])}</text>
      <text class="flow-count" x="${cx}" y="${y + 36}" text-anchor="middle">${count} · ${escapeXml(t('flowTotal')(total))}</text></g>`;
  });
  const markers = ['progress', 'interview', 'action', 'wait', 'reject'].map((tone) => `<marker id="flow-arrow-${tone}" class="flow-arrow tone-${tone}" viewBox="0 0 10 10" refX="0" refY="5" markerWidth="${FLOW_ARROW}" markerHeight="${FLOW_ARROW}" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,0 L10,5 L0,10 z"/></marker>`);
  elements.statusTree.innerHTML = `<svg viewBox="0 0 800 450" role="group" aria-label="${escapeXml(t('flowAria'))}"><defs>${markers.join('')}</defs>${edges.join('')}${root}${dots.join('')}${leaves.join('')}</svg>`;
}

function showFlowTip(target, event) {
  const tip = elements.statusTreeTip;
  const card = tip.parentElement.getBoundingClientRect();
  const box = target.getBoundingClientRect();
  const x = event?.clientX ?? box.left + box.width / 2;
  const y = event?.clientY ?? box.top;
  tip.textContent = target.dataset.tip;
  tip.hidden = false;
  const half = tip.offsetWidth / 2;
  tip.style.left = `${Math.min(Math.max(x - card.left, half + 4), card.width - half - 4)}px`;
  tip.style.top = `${y - card.top - 10}px`;
}

function selectFlowNode(node) {
  state.group = `flow-${node}`;
  document.querySelectorAll('[data-filter]').forEach((candidate) => candidate.setAttribute('aria-pressed', 'false'));
  load(1);
  document.querySelector('.applications-section').scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
}

function applyLocale() {
  document.documentElement.lang = state.locale;
  document.title = state.locale === 'zh-CN' ? 'CAREER JOURNAL · 求职记录' : 'CAREER JOURNAL';
  document.querySelectorAll('[data-i18n]').forEach((element) => { element.textContent = t(element.dataset.i18n); });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((element) => { element.placeholder = t(element.dataset.i18nPlaceholder); });
  elements.languageToggle.querySelector('span').textContent = state.locale === 'en' ? '中文' : 'EN';
  elements.languageToggle.setAttribute('aria-label', t('languageLabel'));
  document.querySelector('.stats').setAttribute('aria-label', state.locale === 'zh-CN' ? '申请统计' : 'Application summary');
  document.querySelector('.filters').setAttribute('aria-label', state.locale === 'zh-CN' ? '申请状态筛选' : 'Application status filters');
}

function render() {
  const focused = document.activeElement;
  const focusRow = focused?.closest('[data-application-id], [data-task-id]');
  const focusKey = focusRow?.dataset.applicationId ?? focusRow?.dataset.taskId;
  const focusRegion = ['application-card', 'apply-row', 'task-row'].find((region) => focusRow?.matches(`.${region}`));
  const focusArtifact = focused?.closest('[data-artifact-id]')?.dataset.artifactId;
  const focusClass = focused?.classList?.[0];
  const focusTag = focused?.tagName?.toLowerCase();
  applyLocale();
  const stats = state.summary?.stats ?? applicationStats([]);
  for (const key of ['applied', 'waiting', 'interview', 'closed', 'preparing']) {
    document.querySelector(`#stat-${key}`).textContent = stats[key];
    document.querySelector(`[data-stat="${key}"]`).setAttribute('aria-label', t('statCardLabel')(key, stats[key]));
  }
  const filterCounts = state.summary?.groups ?? {};
  for (const [key, value] of Object.entries(filterCounts)) document.querySelector(`[data-count="${key}"]`).textContent = value;
  renderTasksCard();
  renderStatusTree();
  const flowNode = state.group.startsWith('flow-') ? state.group.slice(5) : null;
  elements.flowFilter.hidden = !flowNode;
  const flowFit = flowNode && currentFlowFit() !== 'all' ? fitLabel(currentFlowFit(), state.locale) : '';
  elements.flowFilterLabel.textContent = flowNode ? t('flowFilterActive')(t('flowNames')[flowNode] ?? flowNode, flowFit) : '';
  renderDecisions();
  renderToApply();
  renderTasks();
  const roleView = hasRoleControls(state.group);
  elements.roleControls.hidden = !roleView;
  if (roleView) {
    const counts = state.fitCounts;
    for (const [key, value] of Object.entries(counts)) document.querySelector(`[data-fit-count="${key}"]`).textContent = value;
    document.querySelectorAll('[data-sort]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.sort === state.sort)));
    document.querySelectorAll('[data-fit]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.fit === state.fit)));
    document.querySelector('[data-review-count="pending"]').textContent = state.reviewCounts?.pending ?? 0;
    document.querySelectorAll('[data-review]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.review === state.review)));
  }
  renderReviewStatus();
  const visible = state.failed ? [] : state.applications;
  const expanded = new Set([...elements.list.querySelectorAll('.application-card')].filter((card) => card.querySelector('details')?.open).map((card) => card.dataset.applicationId));
  elements.list.replaceChildren(...visible.map(renderCard));
  for (const card of elements.list.querySelectorAll('.application-card')) {
    if (expanded.has(card.dataset.applicationId) && card.querySelector('details')) card.querySelector('details').open = true;
  }
  elements.empty.hidden = state.loading || state.failed || visible.length !== 0;
  renderPagination();
  elements.resultCount.textContent = t('results')(visible.length, state.summary?.total ?? 0);
  if (state.generatedAt) elements.generatedAt.textContent = t('generated')(formatDate(state.generatedAt, { includeTime: true }));
  if (focusKey && focusTag) {
    const row = [...document.querySelectorAll('[data-application-id], [data-task-id]')].find((item) => (item.dataset.applicationId ?? item.dataset.taskId) === focusKey && item.matches(`.${focusRegion}`));
    const controls = row?.querySelectorAll(focusClass ? `${focusTag}.${focusClass}` : focusTag) ?? [];
    [...controls].find((control) => control.closest('[data-artifact-id]')?.dataset.artifactId === focusArtifact)?.focus({ preventScroll: true });
  }
}

function renderPagination() {
  const pages = Math.max(1, Math.ceil(state.total / state.pageSize));
  elements.pageLabel.textContent = t('pageLabel')(state.page, pages, state.total);
  elements.previous.disabled = state.loading || state.failed || state.page <= 1;
  elements.next.disabled = state.loading || state.failed || state.page >= pages;
}

const requestDashboard = createDashboardLoader({
  fetchJson: async (url) => {
    const response = await fetch(url, { headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  },
  onLoading: (loading) => {
    state.loading = loading;
    if (loading) { state.failed = false; elements.error.hidden = true; elements.empty.hidden = true; }
    elements.loading.hidden = !loading;
    elements.list.setAttribute('aria-busy', String(loading));
    renderPagination();
  },
  onData: ({ summary, result }) => {
    state.summary = summary;
    // New numbers replace the ones the user was confirming: Confirm must be shown again.
    const shown = state.confirming && (summary.decisions ?? []).map(decisionCard).find((card) => card.id === state.confirming.id);
    if (!shown || shown.previewHash !== state.confirming.previewHash) state.confirming = null;
    state.applications = result.applications;
    state.timezone = summary.timezone ?? 'UTC';
    state.generatedAt = summary.generatedAt;
    state.page = result.page; state.requestedPage = result.page; state.pageSize = result.pageSize; state.total = result.total;
    state.fitCounts = result.fitCounts;
    state.reviewCounts = result.reviewCounts ?? {};
    state.failed = false;
    render();
    elements.empty.hidden = result.applications.length !== 0;
  },
  onError: (error) => {
    state.failed = true;
    elements.list.replaceChildren(); elements.empty.hidden = true;
    elements.error.hidden = false; elements.errorMessage.textContent = error.message;
  },
});

let searchTimer;
function load(page = state.page) {
  state.requestedPage = page;
  window.clearTimeout(searchTimer);
  // Each view keeps its own fit: a flow node the flow's level, Preparing/Queue the role chips, the rest none.
  const fit = state.group.startsWith('flow-') ? currentFlowFit() : hasRoleControls(state.group) ? state.fit : 'all';
  const review = hasRoleControls(state.group) ? state.review : 'all';
  return requestDashboard({ group: state.group, query: elements.search.value, sort: state.sort, fit, review, page, pageSize: state.pageSize });
}
elements.previous.addEventListener('click', () => load(state.page - 1));
elements.next.addEventListener('click', () => load(state.page + 1));
elements.search.addEventListener('input', () => {
  state.requestedPage = 1;
  // Invalidate in-flight responses immediately, then wait 300ms before fetching.
  requestDashboard.invalidate();
  state.loading = true; elements.loading.hidden = false; renderPagination();
  window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => load(1), 300);
});
document.querySelectorAll('[data-filter]').forEach((button) => button.addEventListener('click', () => {
  state.group = button.dataset.filter;
  document.querySelectorAll('[data-filter]').forEach((candidate) => candidate.setAttribute('aria-pressed', String(candidate === button)));
  load(1);
}));
document.querySelectorAll('[data-sort]').forEach((button) => button.addEventListener('click', () => {
  state.sort = button.dataset.sort;
  saveChoice('career-journal-role-sort', state.sort);
  load(1);
}));
document.querySelectorAll('[data-fit]').forEach((button) => button.addEventListener('click', () => {
  state.fit = button.dataset.fit;
  saveChoice('career-journal-role-fit', state.fit);
  load(1);
}));
document.querySelectorAll('[data-review]').forEach((button) => button.addEventListener('click', () => {
  state.review = button.dataset.review;
  saveChoice('career-journal-role-review', state.review);
  load(1);
}));
elements.list.addEventListener('click', (event) => {
  const button = event.target.closest?.('[data-review-action]');
  if (!button || state.reviewBusy) return undefined;
  const { reviewAction: action, reviewId: id } = button.dataset;
  if (action === 'ask-skip' || action === 'cancel') {
    state.declining = action === 'ask-skip' ? id : null;
    render();
    if (action === 'ask-skip') [...document.querySelectorAll('[data-review-reason]')].find((input) => input.dataset.reviewReason === id)?.focus();
    return undefined;
  }
  return reviewRole(id, action);
});
elements.list.addEventListener('keydown', (event) => {
  const input = event.target.closest?.('[data-review-reason]');
  if (!input || state.reviewBusy) return;
  if (event.key === 'Enter') { event.preventDefault(); reviewRole(input.dataset.reviewReason, 'skip'); }
  if (event.key === 'Escape') { state.declining = null; render(); }
});
elements.reviewStatusUndo.addEventListener('click', () => {
  const id = elements.reviewStatusUndo.dataset.reviewId;
  if (id && !state.reviewBusy) reviewRole(id, 'reset');
});
document.querySelectorAll('[data-flow-fit]').forEach((button) => button.addEventListener('click', () => {
  state.flowFit = button.dataset.flowFit;
  saveChoice('career-journal-flow-fit', state.flowFit);
  if (state.group.startsWith('flow-')) load(1);
  else renderStatusTree();
}));
try { elements.flowCompare.open = window.localStorage.getItem('career-journal-flow-compare') !== 'closed'; } catch { /* storage unavailable */ }
elements.flowCompare.addEventListener('toggle', () => saveChoice('career-journal-flow-compare', elements.flowCompare.open ? 'open' : 'closed'));
function scrollBehavior() {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'; } catch { return 'smooth'; }
}

// A summary card applies its list filter exactly as the filter button does,
// then brings the list into view.
document.querySelectorAll('[data-stat]').forEach((card) => card.addEventListener('click', () => {
  document.querySelector(`[data-filter="${statFilter(card.dataset.stat)}"]`).click();
  document.querySelector('.applications-section').scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
}));
// A card with a scroll target leaves the list filter alone: it brings that
// section into view and moves focus to its heading.
document.querySelectorAll('[data-scroll-target]').forEach((card) => card.addEventListener('click', () => {
  const heading = document.getElementById(card.dataset.scrollTarget);
  (heading.closest('section') ?? heading).scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
  heading.focus({ preventScroll: true });
}));
// Status flow boxes filter the list like a summary card; arrows and boxes show
// their numbers on hover or focus.
elements.statusTree.addEventListener('click', (event) => {
  const node = event.target.closest?.('[data-flow-node]');
  if (node) selectFlowNode(node.dataset.flowNode);
});
elements.statusTree.addEventListener('keydown', (event) => {
  const node = event.target.closest?.('[data-flow-node]');
  if (!node || (event.key !== 'Enter' && event.key !== ' ')) return;
  event.preventDefault();
  selectFlowNode(node.dataset.flowNode);
});
for (const name of ['mouseover', 'mousemove', 'focusin']) {
  elements.statusTree.addEventListener(name, (event) => {
    const target = event.target.closest?.('[data-tip]');
    if (target) showFlowTip(target, name === 'focusin' ? null : event);
    else elements.statusTreeTip.hidden = true;
  });
}
for (const name of ['mouseleave', 'focusout']) elements.statusTree.addEventListener(name, () => { elements.statusTreeTip.hidden = true; });
elements.decisionList.addEventListener('click', (event) => {
  const button = event.target.closest?.('[data-proposal-action]');
  if (!button) return undefined;
  const { proposalAction: action, proposalId: id } = button.dataset;
  if (action === 'accept') {
    const card = (state.summary?.decisions ?? []).map(decisionCard).find((item) => item.id === id);
    if (!card?.previewHash) return undefined;
    state.confirming = { id, previewHash: card.previewHash };
    state.decisionStatus = null;
    renderDecisions();
    return undefined;
  }
  if (action === 'cancel') { state.confirming = null; renderDecisions(); return undefined; }
  return decide(id, action);
});
elements.flowExcluded.addEventListener('click', () => selectFlowNode('aiPlatform'));
document.querySelector('#flow-filter-clear').addEventListener('click', () => document.querySelector('[data-filter="all"]').click());
elements.languageToggle.addEventListener('click', () => {
  state.locale = state.locale === 'en' ? 'zh-CN' : 'en';
  try { localStorage.setItem('career-journal-locale', state.locale); } catch {}
  render();
});
document.querySelector('#retry').addEventListener('click', () => load(state.requestedPage));

load();
