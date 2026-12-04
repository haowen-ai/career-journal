// The dashboard's "Needs your decision" API. The proposals backend is injected, so these tests use a fake
// with the same four calls: list, show, accept, reject.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setup } from '../../src/commands/setup.mjs';
import { openHomeDatabase } from '../../src/runtime/home.mjs';
import { createServer } from '../../src/server/app.mjs';

const pending = {
  id: 'p1', kind: 'company_exclusion', status: 'pending', examples: 3,
  scope: { reason_code: 'company', company: 'Sample Labs' }, change: 'Exclude Sample Labs',
  preview: { exact: true, previewHash: 'hash-1',
    counts: { targeted: { count: 4, estimatedJudgeCalls: 0 }, broad: { count: 30, estimatedJudgeCalls: 30 } } },
};

function fakeProposals({ acceptError } = {}) {
  const calls = [];
  return {
    calls,
    list: async (input) => { calls.push(['list', input]); return input.status === 'all' ? [pending, { ...pending, id: 'p2', status: 'rejected' }] : [pending]; },
    show: async (input) => { calls.push(['show', input]); return input.id === 'p1' ? { ...pending, items: [] } : null; },
    accept: async (input) => {
      calls.push(['accept', input]);
      if (acceptError) throw Object.assign(new Error(acceptError.message), acceptError);
      return { status: 'accepted', backup: null, recheck: null };
    },
    reject: async (input) => { calls.push(['reject', input]); return { ...pending, status: 'rejected' }; },
  };
}

async function withServer(options, run) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'career-journal-proposals-api-'));
  await setup(home, { timezone: 'UTC', email: { mode: 'skip' } });
  const context = await openHomeDatabase(home);
  const server = createServer({ db: context.db, config: { ...context.config, ...options.config }, artifactRoot: context.artifactRoot,
    webRoot: path.resolve('web'), home: context.root, proposals: options.proposals });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try { await run(baseUrl, context); }
  finally { await new Promise((resolve) => server.close(resolve)); context.db.close(); await rm(home, { recursive: true, force: true }); }
}

const post = (url, body, headers = { 'content-type': 'application/json' }) => fetch(url, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });

test('GET /api/proposals lists through the injected backend with the home root, pending by default', async () => {
  const proposals = fakeProposals();
  await withServer({ proposals }, async (baseUrl, context) => {
    const response = await fetch(`${baseUrl}/api/proposals`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { proposals: [pending] });
    const [name, input] = proposals.calls[0];
    assert.equal(name, 'list');
    assert.equal(input.status, 'pending');
    assert.equal(input.home, context.root);
    assert.equal(input.db, context.db);
    assert.equal((await (await fetch(`${baseUrl}/api/proposals?status=all`)).json()).proposals.length, 2);
    assert.equal((await fetch(`${baseUrl}/api/proposals?status=bogus`)).status, 400);
    const shown = await fetch(`${baseUrl}/api/proposals/p1`);
    assert.equal(shown.status, 200);
    assert.equal((await shown.json()).preview.previewHash, 'hash-1');
    assert.equal((await fetch(`${baseUrl}/api/proposals/missing`)).status, 404);
  });
});

test('POST accept needs JSON, the shown previewHash and an explicit recheck choice, and passes exactly those', async () => {
  const proposals = fakeProposals();
  await withServer({ proposals }, async (baseUrl, context) => {
    assert.equal((await post(`${baseUrl}/api/proposals/p1/accept`, 'previewHash=hash-1', { 'content-type': 'application/x-www-form-urlencoded' })).status, 415);
    assert.equal((await post(`${baseUrl}/api/proposals/p1/accept`, {})).status, 400);
    assert.equal((await post(`${baseUrl}/api/proposals/p1/accept`, { previewHash: '', recheck: 'targeted' })).status, 400);
    const noChoice = await post(`${baseUrl}/api/proposals/p1/accept`, { previewHash: 'hash-1' });
    assert.equal(noChoice.status, 400, 'there is no default re-check choice');
    assert.match((await noChoice.json()).error, /recheck/);
    assert.equal((await post(`${baseUrl}/api/proposals/p1/accept`, { previewHash: 'hash-1', recheck: 'some' })).status, 400);
    assert.equal(proposals.calls.filter(([name]) => name === 'accept').length, 0, 'nothing reaches the backend without hash and choice');
    const response = await post(`${baseUrl}/api/proposals/p1/accept`, { previewHash: 'hash-1', recheck: 'targeted', yes: true });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, status: 'accepted', backup: null, recheck: null });
    const [, input] = proposals.calls.find(([name]) => name === 'accept');
    assert.deepEqual([input.id, input.previewHash, input.recheck, input.home, input.db], ['p1', 'hash-1', 'targeted', context.root, context.db]);
    assert.equal(Object.hasOwn(input, 'yes'), false, 'only id, hash and choice are forwarded from the body');
    assert.equal(input.reopenSettled, false, 'past rejections are not reopened unless asked');
    await post(`${baseUrl}/api/proposals/p1/accept`, { previewHash: 'hash-1', recheck: 'all' });
    assert.equal(proposals.calls.filter(([name]) => name === 'accept').at(-1)[1].recheck, 'all');
    await post(`${baseUrl}/api/proposals/p1/accept`, { previewHash: 'hash-1', recheck: 'targeted', reopenSettled: true });
    assert.equal(proposals.calls.filter(([name]) => name === 'accept').at(-1)[1].reopenSettled, true);
    const count = proposals.calls.length;
    assert.equal((await post(`${baseUrl}/api/proposals/p1/accept`, { previewHash: 'hash-1', recheck: 'targeted', reopenSettled: 'yes' })).status, 400);
    assert.equal(proposals.calls.length, count);
  });
});

test('POST accept answers 409 when a run is active or the preview or file changed, 404 when missing', async () => {
  for (const acceptError of [{ message: 'run active', code: 'busy' }, { message: 'preview changed', code: 'preview_changed' },
    { message: 'file changed', code: 'file_changed' }, { message: 'changed', exitCode: 3 }, { message: 'busy', exitCode: 75 }]) {
    await withServer({ proposals: fakeProposals({ acceptError }) }, async (baseUrl) => {
      const response = await post(`${baseUrl}/api/proposals/p1/accept`, { previewHash: 'hash-1', recheck: 'all' });
      assert.equal(response.status, 409, acceptError.message);
      assert.equal((await response.json()).error, acceptError.message);
    });
  }
  await withServer({ proposals: fakeProposals({ acceptError: { message: 'Proposal not found', code: 'not_found' } }) }, async (baseUrl) => {
    assert.equal((await post(`${baseUrl}/api/proposals/zz/accept`, { previewHash: 'h', recheck: 'all' })).status, 404);
  });
  await withServer({ proposals: fakeProposals({ acceptError: { message: 'other failure' } }) }, async (baseUrl) => {
    assert.equal((await post(`${baseUrl}/api/proposals/p1/accept`, { previewHash: 'h', recheck: 'all' })).status, 400);
  });
});

test('POST reject records the note; non-string notes are refused', async () => {
  const proposals = fakeProposals();
  await withServer({ proposals }, async (baseUrl) => {
    assert.equal((await post(`${baseUrl}/api/proposals/p1/reject`, { note: 5 })).status, 400);
    const response = await post(`${baseUrl}/api/proposals/p1/reject`, { note: 'I still want these' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).proposal.status, 'rejected');
    const [, input] = proposals.calls.find(([name]) => name === 'reject');
    assert.deepEqual([input.id, input.note], ['p1', 'I still want these']);
    await post(`${baseUrl}/api/proposals/p1/reject`, {});
    assert.equal(proposals.calls.filter(([name]) => name === 'reject').at(-1)[1].note, '');
  });
});

test('the dashboard summary carries pending decisions; without a backend the list is empty', async () => {
  await withServer({ proposals: fakeProposals(), config: { learning: { evidence: { minApplications: 7 } } } }, async (baseUrl) => {
    const summary = await (await fetch(`${baseUrl}/api/dashboard/summary`)).json();
    assert.deepEqual(summary.decisions, [pending]);
    assert.equal(summary.fitOutcomes.minSample, 7, 'route reads learning.evidence from config');
    assert.equal(summary.fitOutcomes.matureDays, 21);
  });
  await withServer({}, async (baseUrl) => {
    assert.deepEqual((await (await fetch(`${baseUrl}/api/dashboard/summary`)).json()).decisions, []);
    assert.deepEqual(await (await fetch(`${baseUrl}/api/proposals`)).json(), { proposals: [] });
    assert.equal((await post(`${baseUrl}/api/proposals/p1/accept`, { previewHash: 'h', recheck: 'targeted' })).status, 404);
  });
  const failing = { ...fakeProposals(), list: async () => { throw new Error('backend down'); } };
  await withServer({ proposals: failing }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/dashboard/summary`);
    assert.equal(response.status, 200, 'a failing backend does not break the dashboard');
    assert.deepEqual((await response.json()).decisions, []);
  });
});
