import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import * as model from '../../web/dashboard-model.js';
import { createDashboardLoader } from '../../web/dashboard-loader.js';

// Run the actual app entry point with a small DOM/event adapter. No copied
// event handlers: requests, debounce, retries, language and task refreshes all
// originate in app.js. Layout/browser rendering is outside this test's scope.
async function appHarness() {
  const nodes = new Map(), requests = [], timers = new Map(), saved = new Map();
  let timerId = 0;
  class Element {
    constructor(dataset = {}) { this.dataset = dataset; this.handlers = {}; this.value = ''; this.hidden = false; this.disabled = false; this.children = []; this.attributes = {}; this.textContent = ''; this.classList = { toggle() {} }; }
    addEventListener(name, callback) { this.handlers[name] = callback; }
    click() { return this.handlers.click?.(); }
    setAttribute(key, value) { this.attributes[key] = value; }
    querySelector(selector) { return node(`nested:${selector}`); }
    querySelectorAll() { return []; }
    replaceChildren(...children) { this.children = children; }
    scrollIntoView() { this.scrolled = true; }
    focus() {}
  }
  function node(selector) { if (!nodes.has(selector)) nodes.set(selector, new Element()); return nodes.get(selector); }
  const filters = ['all', 'sent', 'waiting', 'interview', 'closed', 'preparing', 'queue', 'skipped', 'tasks'].map((filter) => new Element({ filter }));
  const sorts = model.ROLE_SORTS.map((sort) => new Element({ sort }));
  const fits = model.FIT_FILTERS.map((fit) => new Element({ fit }));
  const stats = Object.keys(model.STAT_FILTERS).map((stat) => new Element({ stat }));
  const document = {
    documentElement: {}, activeElement: null,
    querySelector(selector) {
      const filter = selector.match(/^\[data-filter="([^"]+)"\]$/);
      return filter ? filters.find((item) => item.dataset.filter === filter[1]) : node(selector);
    },
    querySelectorAll(selector) {
      return { '[data-filter]': filters, '[data-sort]': sorts, '[data-fit]': fits, '[data-stat]': stats }[selector] ?? [];
    },
  };
  const window = { setTimeout: (callback, delay) => { timers.set(++timerId, { callback, delay }); return timerId; },
    clearTimeout: (id) => timers.delete(id), matchMedia: () => ({ matches: false }) };
  const fetch = (url, options) => new Promise((resolve, reject) => requests.push({ url, options, resolve, reject }));
  const source = (await readFile(new URL('../../web/app.js', import.meta.url), 'utf8'))
    .replace(/import \{ createDashboardLoader \}[^\n]+\n/, '')
    .replace(/import \{([^}]+)\} from '\.\/dashboard-model\.js';/, 'const {$1} = model;');
  vm.runInNewContext(`${source}\nwindow.inspect = () => state; window.updateTask = updateTaskStatus; window.render = render; window.renderMaterials = renderMaterials; window.load = load;`, {
    window, document, fetch, model, createDashboardLoader, navigator: { language: 'en' },
    localStorage: { getItem: (key) => saved.get(key), setItem: (key, value) => saved.set(key, value) },
    URLSearchParams, Intl, Date, console,
  });
  const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  function summary() { return { timezone: 'UTC', total: 101, stats: model.applicationStats([]), groups: { all: 101 },
    taskCardSummary: model.taskCardSummary([]), taskQueue: { open: [], done: [] }, toApplyQueue: model.toApplyQueue([]) }; }
  async function finish(start, { page = 1, total = 101 } = {}) {
    requests[start].resolve({ ok: true, json: async () => summary() });
    requests[start + 1].resolve({ ok: true, json: async () => ({ applications: [], page, pageSize: 50, total, fitCounts: model.fitCounts([]) }) });
    await settle();
  }
  function query(index) { return new URL(requests[index].url, 'http://localhost').searchParams; }
  return { nodes, requests, timers, saved, Element, node, filters, sorts, fits, stats, document, window, settle, finish, query };
}

test('dashboard app requests summary plus one page, shares all filter entrances, debounces, refreshes off-page tasks and recovers', async () => {
  const { requests, timers, saved, Element, node, sorts, fits, stats, window, settle, finish, query } = await appHarness();
  assert.deepEqual(requests.map((item) => item.url.split('?')[0]), ['/api/dashboard/summary', '/api/dashboard/page']);
  assert.equal(query(1).get('page'), '1');
  await finish(0);
  assert.equal(node('#previous-page').disabled, true);
  assert.equal(node('#next-page').disabled, false);
  node('#next-page').click();
  assert.equal(query(3).get('page'), '2');
  assert.equal(node('#next-page').disabled, true);
  await finish(2, { page: 2 });
  stats.find((item) => item.dataset.stat === 'preparing').click();
  assert.equal(query(5).get('group'), 'preparing');
  assert.equal(query(5).get('page'), '1');
  assert.equal(node('.applications-section').scrolled, true);
  sorts.find((item) => item.dataset.sort === 'fit').click();
  fits.find((item) => item.dataset.fit === 'high').click();
  assert.equal(query(9).get('sort'), 'fit');
  assert.equal(query(9).get('fit'), 'high');
  assert.equal(saved.get('career-journal-role-fit'), 'high');
  await finish(8);
  await finish(6, { page: 3 }); await finish(4, { page: 3 });
  assert.equal(window.inspect().page, 1, 'old sort/filter responses cannot overwrite new data');
  node('#search').value = 'first'; node('#search').handlers.input();
  node('#search').value = '%_'; node('#search').handlers.input();
  assert.equal(requests.length, 10);
  assert.equal(timers.size, 1);
  const timer = [...timers.values()][0]; assert.equal(timer.delay, 300); timer.callback();
  assert.equal(query(11).get('query'), '%_');
  await finish(10, { page: 3 });
  // A summary task can belong to an application absent from this empty page.
  const update = window.updateTask({ id: 'outside-page', applicationId: 'other' }, 'done', new Element());
  assert.equal(requests[12].options.method, 'POST');
  requests[12].resolve({ ok: true }); await settle();
  assert.equal(query(14).get('page'), '3');
  await finish(13, { page: 2, total: 51 }); await update;
  assert.equal(window.inspect().page, 2, 'server clamping updates current page');
  assert.equal(node('#next-page').disabled, true);
  node('#language-toggle').click();
  assert.equal(window.inspect().locale, 'zh-CN');
  assert.equal(requests.length, 15, 'language change renders current page locally');
  assert.equal(node('#page-label').textContent, '第 2 / 2 页，共 51 条');
  node('#previous-page').click();
  requests[15].reject(new Error('network unavailable')); requests[16].resolve({ ok: true, json: async () => ({}) }); await settle();
  assert.equal(node('#error').hidden, false);
  assert.equal(node('#next-page').disabled, true);
  node('#retry').click(); await finish(17, { page: 1, total: 0 });
  assert.equal(node('#error').hidden, true);
  assert.equal(node('#empty').hidden, false);
  assert.equal(node('#previous-page').disabled, true);
  assert.equal(node('#next-page').disabled, true);
});


test('task completion during search debounce requests the new query on page one', async () => {
  const { requests, timers, Element, node, window, settle, finish, query } = await appHarness();
  await finish(0, { page: 3 });
  const update = window.updateTask({ id: 'off-page' }, 'done', new Element());
  node('#search').value = 'new keyword';
  node('#search').handlers.input();
  assert.equal(timers.size, 1);
  requests[2].resolve({ ok: true });
  await settle();
  assert.equal(query(4).get('query'), 'new keyword');
  assert.equal(query(4).get('page'), '1');
  await finish(3);
  await update;
});

test('dashboard refresh restores the same material control in the detail card instead of the to-apply row', async () => {
  const { Element, node, document, window, finish } = await appHarness();
  await finish(0);
  // Render real material controls; the adapter supplies row regions and remounts.
  document.createElement = (tag) => { const element = new Element(); element.tagName = tag.toUpperCase(); element.append = (...items) => element.children.push(...items); return element; };
  function row(region) {
    const element = new Element({ applicationId: 'same-application' });
    element.classList = { 0: region, contains: (name) => name === region, toggle() {} };
    element.matches = (selector) => selector.split(',').some((item) => item.trim() === `.${region}`);
    const materials = new Element(); materials.append = (...items) => materials.children.push(...items);
    window.renderMaterials(materials, { artifacts: ['first', 'second'].map((id) => ({ id, kind: 'resume', lifecycle: 'draft', fileName: `${id}.txt`, recordedAt: '2026-11-01' })) });
    const controls = materials.children.flatMap((card) => card.children.at(-1).children);
    for (const control of controls) {
      control.classList = { 0: control.className };
      control.closest = (selector) => selector.includes('data-artifact-id') ? materials.children.find((card) => card.children.at(-1).children.includes(control)) : element;
      control.focus = () => { document.activeElement = control; };
    }
    element.querySelector = (selector) => controls.find((control) => selector === `${control.tagName.toLowerCase()}.${control.className}`);
    element.querySelectorAll = (selector) => controls.filter((control) => selector === `${control.tagName.toLowerCase()}.${control.className}`);
    return { element, controls };
  }
  const original = row('application-card');
  const refreshed = row('application-card');
  const apply = row('apply-row'); apply.element.querySelector = () => null; apply.element.querySelectorAll = () => [];
  const baseQuery = document.querySelectorAll;
  document.querySelectorAll = (selector) => selector.includes('[data-application-id]') ? [apply.element, refreshed.element] : baseQuery(selector);
  for (const index of [2, 3]) {
    document.activeElement = original.controls[index];
    window.render();
    assert.equal(document.activeElement, refreshed.controls[index], `second material ${index === 2 ? 'open link' : 'reveal button'} regains focus`);
  }
});

test('the fit comparison says when there is not enough evidence and tags mostly unanswered levels', async () => {
  const { requests, node, settle } = await appHarness();
  const now = Date.parse('2026-12-03T00:00:00Z');
  const many = (prefix, fit, count, status = 'applied') => Array.from({ length: count }, (_, index) => ({ id: `${prefix}${index}`, fit, status, appliedAt: '2026-10-01', events: [], tasks: [] }));
  const list = [...many('hi', 'high', 4, 'interview'), ...many('hr', 'high', 16, 'rejected'), ...many('mn', 'medium', 20)];
  const outcomes = model.fitOutcomes(list, { now });
  assert.equal(outcomes.bestReliable, false);
  const summary = { timezone: 'UTC', total: 40, stats: model.applicationStats([]), groups: { all: 40 },
    taskCardSummary: model.taskCardSummary([]), taskQueue: { open: [], done: [] }, toApplyQueue: model.toApplyQueue([]),
    statusFlowByFit: model.statusFlowByFit(list), fitOutcomes: outcomes };
  requests[0].resolve({ ok: true, json: async () => summary });
  requests[1].resolve({ ok: true, json: async () => ({ applications: [], page: 1, pageSize: 50, total: 0, fitCounts: model.fitCounts([]) }) });
  await settle();
  assert.match(node('#flow-compare-lead').textContent, /Not enough evidence to change rules yet/);
  assert.match(node('#flow-compare-body').innerHTML, /flow-compare-tag is-awaiting">Mostly awaiting a reply</);
  node('#language-toggle').click();
  assert.match(node('#flow-compare-lead').textContent, /证据还不够/);
  const reliable = model.fitOutcomes([...many('hi', 'high', 4, 'interview'), ...many('hr', 'high', 16, 'rejected'), ...many('mr', 'medium', 20, 'rejected')], { now });
  assert.equal(reliable.bestReliable, true);
});

test('"Needs your decision" is hidden when empty; accept posts the shown hash only after a confirm with an explicit re-check choice', async () => {
  const { requests, node, settle, window } = await appHarness();
  const base = { timezone: 'UTC', total: 0, stats: model.applicationStats([]), groups: { all: 0 },
    taskCardSummary: model.taskCardSummary([]), taskQueue: { open: [], done: [] }, toApplyQueue: model.toApplyQueue([]) };
  const page = { applications: [], page: 1, pageSize: 50, total: 0, fitCounts: model.fitCounts([]) };
  const respond = async (start, summary) => {
    requests[start].resolve({ ok: true, json: async () => summary });
    requests[start + 1].resolve({ ok: true, json: async () => page });
    await settle();
  };
  await respond(0, { ...base, decisions: [] });
  assert.equal(node('#decisions-section').hidden, true, 'no pending proposals, no section');
  const proposal = (hash) => ({ id: 'p1', kind: 'company_exclusion', status: 'pending', examples: 3,
    scope: { reason_code: 'company', company: 'Sample <Labs>' }, change: 'Exclude Sample <Labs>',
    preview: { exact: true, previewHash: hash, counts: { targeted: { count: 4, estimatedJudgeCalls: 0 }, broad: { count: 30, estimatedJudgeCalls: 30 } } } });
  window.load();
  await respond(2, { ...base, decisions: [proposal('hash-1')] });
  assert.equal(node('#decisions-section').hidden, false);
  const html = () => node('#decision-list').innerHTML;
  assert.match(html(), /Company exclusion/);
  assert.match(html(), /3 answers/);
  assert.match(html(), /Sample &lt;Labs&gt;/, 'names are escaped');
  assert.match(html(), /Exact/);
  assert.match(html(), /data-proposal-action="accept"/);
  assert.doesNotMatch(html(), /data-proposal-action="confirm-/, 'no confirm before Accept');
  const click = (action) => node('#decision-list').handlers.click({ target: { closest: (selector) => selector === '[data-proposal-action]'
    ? { dataset: { proposalAction: action, proposalId: 'p1' } } : null } });
  const before = requests.length;
  await click('confirm-targeted');
  assert.equal(requests.length, before, 'a confirm that was never shown posts nothing');
  await click('accept');
  assert.equal(requests.length, before, 'Accept alone posts nothing');
  assert.match(html(), /data-proposal-action="confirm-targeted"/);
  assert.match(html(), /data-proposal-action="confirm-all"/);
  assert.match(html(), /Re-check only these 4/);
  assert.match(html(), /Re-check all 30, as today/);
  assert.match(html(), /keep their earlier verdict/);
  // A refresh with a different preview drops the confirm: the user must look at the new numbers.
  window.load();
  await respond(before, { ...base, decisions: [proposal('hash-2')] });
  assert.doesNotMatch(html(), /data-proposal-action="confirm-/);
  await click('accept');
  const posted = requests.length;
  click('confirm-targeted');
  const request = requests[posted];
  assert.equal(request.url, '/api/proposals/p1/accept');
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(request.options.body), { previewHash: 'hash-2', recheck: 'targeted', reopenSettled: false });
  request.resolve({ ok: true, json: async () => ({ ok: true, status: 'accepted' }) });
  await settle();
  assert.equal(requests[posted + 1].url, '/api/dashboard/summary', 'the dashboard reloads after a decision');
  await respond(posted + 1, { ...base, decisions: [] });
  assert.equal(node('#decisions-section').hidden, false, 'the outcome stays readable right after a decision');
  assert.equal(html(), '');
  assert.match(node('#decisions-status').textContent, /Accepted/);
  node('#language-toggle').click();
  window.load();
  await respond(posted + 3, { ...base, decisions: [proposal('hash-3')] });
  assert.match(html(), /排除公司/);
  await click('accept');
  assert.match(html(), /只重查这 4 个/);
  // A 409 (changed or busy) explains and reloads; a reject posts the note.
  const conflict = requests.length;
  click('confirm-all');
  assert.deepEqual(JSON.parse(requests[conflict].options.body), { previewHash: 'hash-3', recheck: 'all', reopenSettled: false });
  requests[conflict].resolve({ ok: false, status: 409, json: async () => ({ error: 'preview changed', code: 'preview_changed' }) });
  await settle();
  assert.match(node('#decisions-status').textContent, /变了/);
  await respond(conflict + 1, { ...base, decisions: [proposal('hash-3')] });
  const rejecting = requests.length;
  click('reject');
  assert.equal(requests[rejecting].url, '/api/proposals/p1/reject');
  assert.deepEqual(JSON.parse(requests[rejecting].options.body), { note: '' });
});

test('the Confirm step offers past rejections as an unchecked extra only when there are some, and posts the choice', async () => {
  const { requests, node, settle, window, document } = await appHarness();
  const base = { timezone: 'UTC', total: 0, stats: model.applicationStats([]), groups: { all: 0 },
    taskCardSummary: model.taskCardSummary([]), taskQueue: { open: [], done: [] }, toApplyQueue: model.toApplyQueue([]) };
  const page = { applications: [], page: 1, pageSize: 50, total: 0, fitCounts: model.fitCounts([]) };
  const respond = async (start, summary) => {
    requests[start].resolve({ ok: true, json: async () => summary });
    requests[start + 1].resolve({ ok: true, json: async () => page });
    await settle();
  };
  const proposal = (settled) => ({ id: 'f1', kind: 'fact', status: 'pending', examples: [{}],
    scope: { reason_code: 'authorization' }, change: 'Fact auth (has): Authorized',
    preview: { exact: false, previewHash: 'hash-f', counts: { targeted: { count: 2, estimatedJudgeCalls: 2 }, broad: { count: 3, estimatedJudgeCalls: 3 },
      settledReopened: { count: settled, estimatedJudgeCalls: settled } } } });
  const html = () => node('#decision-list').innerHTML;
  const click = (action) => node('#decision-list').handlers.click({ target: { closest: (selector) => selector === '[data-proposal-action]'
    ? { dataset: { proposalAction: action, proposalId: 'f1' } } : null } });
  await respond(0, { ...base, decisions: [proposal(0)] });
  await click('accept');
  assert.doesNotMatch(html(), /data-reopen-settled/, 'no past rejections, no checkbox');
  window.load();
  await respond(2, { ...base, decisions: [proposal(397)] });
  assert.match(html(), /397 past rejections cite this/);
  await click('accept');
  assert.match(html(), /<input type="checkbox" data-reopen-settled="f1">/, 'unchecked by default');
  assert.match(html(), /Also re-check 397 past rejections that cited this fact \(about 397 re-checks\)/);
  const checkbox = { dataset: { reopenSettled: 'f1' }, checked: true };
  const baseQuery = document.querySelectorAll;
  document.querySelectorAll = (selector) => (selector === '[data-reopen-settled]' ? [checkbox] : baseQuery(selector));
  const posted = requests.length;
  click('confirm-targeted');
  assert.deepEqual(JSON.parse(requests[posted].options.body), { previewHash: 'hash-f', recheck: 'targeted', reopenSettled: true });
  requests[posted].resolve({ ok: true, json: async () => ({ ok: true }) });
  await settle();
  await respond(posted + 1, { ...base, decisions: [proposal(5)] });
  node('#language-toggle').click();
  await click('accept');
  assert.match(html(), /同时重查引用这条事实的 5 个过去的拒绝（约 5 次重新判断）/);
});

test('the Confirm "all" button reads counts.all (broad plus targeted), falling back to broad', async () => {
  const card = model.decisionCard({ id: 'r1', kind: 'screening_rule', examples: [], preview: { previewHash: 'h',
    counts: { targeted: { count: 1, estimatedJudgeCalls: 1 }, broad: { count: 0, estimatedJudgeCalls: 0 }, all: { count: 1, estimatedJudgeCalls: 1 } } } });
  assert.deepEqual(card.all, { count: 1, judgeCalls: 1 });
  const legacy = model.decisionCard({ id: 'r2', preview: { counts: { targeted: { count: 1 }, broad: { count: 5, estimatedJudgeCalls: 5 } } } });
  assert.deepEqual(legacy.all, { count: 5, judgeCalls: 5 });
  const { requests, node, settle } = await appHarness();
  const base = { timezone: 'UTC', total: 0, stats: model.applicationStats([]), groups: { all: 0 },
    taskCardSummary: model.taskCardSummary([]), taskQueue: { open: [], done: [] }, toApplyQueue: model.toApplyQueue([]) };
  requests[0].resolve({ ok: true, json: async () => ({ ...base, decisions: [{ id: 'r1', kind: 'screening_rule', examples: [], preview: { previewHash: 'h',
    counts: { targeted: { count: 1, estimatedJudgeCalls: 1 }, broad: { count: 0, estimatedJudgeCalls: 0 }, all: { count: 1, estimatedJudgeCalls: 1 } } } }] }) });
  requests[1].resolve({ ok: true, json: async () => ({ applications: [], page: 1, pageSize: 50, total: 0, fitCounts: model.fitCounts([]) }) });
  await settle();
  await node('#decision-list').handlers.click({ target: { closest: (selector) => selector === '[data-proposal-action]' ? { dataset: { proposalAction: 'accept', proposalId: 'r1' } } : null } });
  assert.match(node('#decision-list').innerHTML, /Re-check all 1, as today \(about 1 re-check\)/);
});
