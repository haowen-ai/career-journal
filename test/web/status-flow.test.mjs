import test from 'node:test';
import assert from 'node:assert/strict';
import {
  filterApplications,
  flowPercent,
  isFlowAiPlatform,
  STATUS_FLOW_EDGES,
  STATUS_FLOW_NODES,
  STATUS_FLOW_TERMINALS,
  statusFlow,
  statusFlowGroup,
  statusFlowNodes,
} from '../../web/dashboard-model.js';

const app = (overrides = {}) => ({
  id: overrides.id ?? 'role', company: 'Sample Labs', role: 'Analyst', status: 'applied',
  appliedAt: '2026-10-01', events: [], artifacts: [], tasks: [], ...overrides,
});

test('status flow classification follows tasks, assessment events and the current status', () => {
  const A = ['submitted', 'assessment'];
  const I = ['submitted', 'interview'];
  const cases = [
    ['applied, no steps', app(), ['submitted', 'noReply']],
    ['rejected without steps', app({ status: 'rejected' }), ['submitted', 'rejected']],
    ['open recorded video is an assessment to do', app({ tasks: [{ kind: 'assessment', status: 'open' }] }), [...A, 'assessmentTodo']],
    ['done assessment waits', app({ tasks: [{ kind: 'assessment', status: 'done' }] }), [...A, 'assessmentWaiting']],
    ['assessment event only', app({ events: [{ type: 'status_change', statusAfter: 'assessment' }] }), [...A, 'assessmentWaiting']],
    ['current status assessment', app({ status: 'assessment' }), [...A, 'assessmentWaiting']],
    ['rejected after assessment, even with an open task', app({ status: 'rejected', tasks: [{ kind: 'assessment', status: 'open' }] }), [...A, 'assessmentRejected']],
    ['coffee chat task is other, not counted', app({ tasks: [{ kind: 'other', status: 'open' }] }), ['submitted', 'noReply']],
    ['historical interview event without an interview task is not counted', app({ status: 'rejected', events: [{ type: 'status_change', statusAfter: 'interview' }] }), ['submitted', 'rejected']],
    ['open dated interview is scheduled', app({ tasks: [{ kind: 'interview', status: 'open', dueAt: '2026-12-01T15:00:00Z' }] }), [...I, 'interviewScheduled']],
    ['open undated interview awaits scheduling', app({ status: 'interview', tasks: [{ kind: 'interview', status: 'open', dueAt: null }] }), [...I, 'interviewAwaitingSchedule']],
    ['dated wins over undated', app({ tasks: [{ kind: 'interview', status: 'open' }, { kind: 'interview', status: 'open', dueAt: '2026-12-01' }] }), [...I, 'interviewScheduled']],
    ['done interview awaits the result', app({ status: 'interview', tasks: [{ kind: 'interview', status: 'done', dueAt: '2026-11-01' }] }), [...I, 'interviewAwaitingResult']],
    ['interview status without tasks awaits the result', app({ status: 'interview' }), [...I, 'interviewAwaitingResult']],
    ['interview via assessment', app({ status: 'interview', tasks: [{ kind: 'assessment', status: 'done' }] }), ['submitted', 'assessment', 'interview', 'interviewAwaitingResult']],
    ['rejected after interview', app({ status: 'rejected', tasks: [{ kind: 'interview', status: 'done' }] }), [...I, 'interviewRejected']],
    ['offer', app({ status: 'offer' }), [...I, 'offer']],
    ['accepted counts as offer', app({ status: 'accepted' }), [...I, 'offer']],
    ['declined counts as offer', app({ status: 'declined' }), [...I, 'offer']],
    ['withdrawn is excluded', app({ status: 'withdrawn', tasks: [{ kind: 'interview' }] }), []],
    ['never submitted is excluded', app({ status: 'lead', appliedAt: null }), []],
  ];
  for (const [name, application, nodes] of cases) {
    assert.deepEqual(statusFlowNodes(application), nodes, name);
    assert.equal(statusFlowGroup(application), nodes.at(-1) ?? null, name);
  }
});

test('server-side flags win over the rows the index does not carry', () => {
  // Index rows carry only synthetic task/event stubs plus the SQL flags.
  const flags = { reachedAssessment: false, reachedInterview: false, openAssessment: false, openInterviewDated: false, openInterviewUndated: false };
  const indexRow = (overrides) => app({ tasks: [{ status: 'open' }], ...flags, ...overrides });
  assert.equal(statusFlowGroup(indexRow({ reachedAssessment: true })), 'assessmentWaiting');
  assert.equal(statusFlowGroup(indexRow({ reachedAssessment: true, openAssessment: true })), 'assessmentTodo');
  assert.equal(statusFlowGroup(indexRow({ status: 'rejected', reachedInterview: true })), 'interviewRejected');
  assert.equal(statusFlowGroup(indexRow({ reachedInterview: true, openInterviewUndated: true })), 'interviewAwaitingSchedule');
  assert.equal(statusFlowGroup(indexRow({ reachedInterview: true, openInterviewDated: true, openInterviewUndated: true })), 'interviewScheduled');
  // A current interview/offer status reaches the interview node even if a stale flag says otherwise.
  assert.equal(statusFlowGroup(indexRow({ status: 'offer' })), 'offer');
});

function sample() {
  const rows = [];
  const add = (count, overrides) => { for (let i = 0; i < count; i++) rows.push(app({ id: `r${rows.length}`, ...overrides })); };
  add(9, {});
  add(4, { status: 'rejected' });
  add(3, { status: 'assessment' });
  add(2, { status: 'applied', tasks: [{ kind: 'assessment', status: 'open' }] });
  add(2, { status: 'rejected', reachedAssessment: true });
  add(1, { status: 'interview', reachedAssessment: true });
  add(2, { status: 'interview' });
  add(1, { status: 'interview', tasks: [{ kind: 'interview', status: 'open', dueAt: '2026-12-01' }] });
  add(1, { status: 'interview', tasks: [{ kind: 'interview', status: 'open' }] });
  add(1, { status: 'rejected', reachedInterview: true });
  add(1, { status: 'accepted' });
  add(5, { status: 'withdrawn' });
  add(3, { status: 'lead', appliedAt: null });
  return rows;
}

test('every node equals the sum of its children and terminals sum to the population', () => {
  const flow = statusFlow(sample());
  assert.equal(flow.total, 27);
  assert.deepEqual(flow.counts, {
    submitted: 27, assessment: 8, interview: 7, noReply: 9, rejected: 4, assessmentTodo: 2, assessmentWaiting: 3,
    assessmentRejected: 2, offer: 1, interviewScheduled: 1, interviewAwaitingSchedule: 1, interviewAwaitingResult: 3, interviewRejected: 1,
  });
  for (const node of STATUS_FLOW_NODES.filter((key) => !STATUS_FLOW_TERMINALS.includes(key))) {
    const out = flow.edges.filter((edge) => edge.from === node).reduce((sum, edge) => sum + edge.count, 0);
    assert.equal(out, flow.counts[node], `${node} outgoing`);
  }
  for (const node of STATUS_FLOW_NODES.filter((key) => key !== 'submitted')) {
    const incoming = flow.edges.filter((edge) => edge.to === node).reduce((sum, edge) => sum + edge.count, 0);
    assert.equal(incoming, flow.counts[node], `${node} incoming`);
  }
  assert.equal(STATUS_FLOW_TERMINALS.reduce((sum, key) => sum + flow.counts[key], 0), flow.total);
  assert.deepEqual(flow.edges.map(({ from, to }) => [from, to]), STATUS_FLOW_EDGES);
  const direct = flow.edges.find((edge) => edge.from === 'submitted' && edge.to === 'interview');
  const via = flow.edges.find((edge) => edge.from === 'assessment' && edge.to === 'interview');
  assert.deepEqual([direct.count, via.count], [6, 1]);
});

test('flow filter groups list exactly the applications that pass through a node', () => {
  const rows = sample();
  const flow = statusFlow(rows);
  for (const node of STATUS_FLOW_NODES) {
    const listed = filterApplications(rows, { group: `flow-${node}` });
    assert.equal(listed.length, flow.counts[node], node);
    assert.ok(listed.every((row) => statusFlowNodes(row).includes(node)));
  }
  assert.equal(filterApplications(rows, { group: 'flow-unknown' }).length, 0);
});

test('percentages use one decimal below 10% and never divide by zero', () => {
  assert.equal(flowPercent(449, 575), '78%');
  assert.equal(flowPercent(43, 575), '7.5%');
  assert.equal(flowPercent(5, 575), '0.9%');
  assert.equal(flowPercent(1, 43), '2.3%');
  assert.equal(flowPercent(14, 43), '33%');
  assert.equal(flowPercent(0, 6), '0%');
  assert.equal(flowPercent(6, 575), '1.0%');
  assert.equal(flowPercent(9.96, 100), '10%');
  assert.equal(flowPercent(0, 0), '');
});

test('empty data gives zero counts and no crash', () => {
  for (const input of [[], undefined, null]) {
    const flow = statusFlow(input);
    assert.equal(flow.total, 0);
    assert.ok(Object.values(flow.counts).every((count) => count === 0));
    assert.ok(flow.edges.every((edge) => edge.count === 0));
  }
});

test('AI talent platforms are counted apart and listed by flow-aiPlatform', () => {
  const rows = [
    app({ id: 'a', status: 'assessment', aiPlatform: true }),
    app({ id: 'b', status: 'applied', aiPlatform: true }),
    app({ id: 'c', status: 'withdrawn', aiPlatform: true }),
    app({ id: 'd', status: 'lead', appliedAt: null, aiPlatform: true }),
    app({ id: 'e', status: 'assessment' }),
  ];
  assert.deepEqual(rows.map(isFlowAiPlatform), [true, true, false, false, false]);
  assert.deepEqual(statusFlowNodes(rows[0]), []);
  const flow = statusFlow(rows);
  assert.equal(flow.total, 1);
  assert.equal(flow.aiPlatform, 2);
  assert.deepEqual(filterApplications(rows, { group: 'flow-aiPlatform' }).map((row) => row.id), ['a', 'b']);
  assert.deepEqual(filterApplications(rows, { group: 'flow-submitted' }).map((row) => row.id), ['e']);
  assert.equal(statusFlow([]).aiPlatform, 0);
});

test('summary cards and their list filters leave AI platforms out; All still lists them', async () => {
  const { applicationStats } = await import('../../web/dashboard-model.js');
  const apps = [
    { id: 'a', company: 'Acme', status: 'applied' },
    { id: 'b', company: 'micro1', status: 'assessment', aiPlatform: true },
    { id: 'c', company: 'Mercor', status: 'rejected', aiPlatform: true },
  ];
  const stats = applicationStats(apps);
  assert.equal(stats.applied, 1);
  assert.equal(stats.waiting, 1);
  assert.equal(stats.closed, 0);
  for (const group of ['sent', 'waiting', 'closed']) {
    assert.ok(filterApplications(apps, { group }).every((app) => !app.aiPlatform), group);
  }
  assert.equal(filterApplications(apps, { group: 'all' }).length, 3);
});
