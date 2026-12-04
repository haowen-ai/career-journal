// POST /api/applications/:id/review: the dashboard's Apply / Skip / Undo buttons (12/04 ruling). Synthetic home only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setup } from '../../src/commands/setup.mjs';
import { createApplication } from '../../src/commands/application.mjs';
import { openHomeDatabase } from '../../src/runtime/home.mjs';
import { createServer } from '../../src/server/app.mjs';

async function withServer(run) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'career-journal-review-api-'));
  await setup(home, { timezone: 'UTC', email: { mode: 'skip' } });
  const context = await openHomeDatabase(home);
  const server = createServer({ db: context.db, config: context.config, artifactRoot: context.artifactRoot, webRoot: path.resolve('web'), home: context.root });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try { await run(baseUrl, context); }
  finally { await new Promise((resolve) => server.close(resolve)); context.db.close(); await rm(home, { recursive: true, force: true }); }
}

const post = (url, body, headers = { 'content-type': 'application/json' }) => fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
const lead = (db, role, fit = 'low') => {
  const app = createApplication(db, { company: 'Example Corp', role, status: 'lead' });
  db.prepare('UPDATE applications SET fit = ? WHERE id = ?').run(fit, app.id);
  return app;
};
const page = async (baseUrl, query) => (await fetch(`${baseUrl}/api/dashboard/page?${new URLSearchParams(query)}`)).json();

test('apply, skip with a reason, and undo are stored through the API and shown on the dashboard', async () => {
  await withServer(async (baseUrl, { db }) => {
    const approved = lead(db, 'Approved role');
    const skipped = lead(db, 'Skipped role', 'high');
    const open = lead(db, 'Open role', null);
    let response = await post(`${baseUrl}/api/applications/${approved.id}/review`, { decision: 'apply' });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, applicationId: approved.id, userReview: 'approved' });
    response = await post(`${baseUrl}/api/applications/${skipped.id}/review`, { decision: 'skip', reason: 'too far' });
    assert.equal(response.status, 200);
    const answer = db.prepare('SELECT source, actor, decision, reason FROM user_answers WHERE application_id = ?').get(skipped.id);
    assert.deepEqual({ ...answer }, { source: 'queue_verify', actor: 'user', decision: 'skip', reason: 'too far' });

    const preparing = await page(baseUrl, { group: 'preparing' });
    assert.deepEqual(Object.fromEntries(preparing.applications.map((item) => [item.role, item.userReview])), { 'Approved role': 'approved', 'Open role': null });
    assert.deepEqual(preparing.reviewCounts, { pending: 1 });
    const pending = await page(baseUrl, { group: 'preparing', review: 'pending' });
    assert.deepEqual(pending.applications.map((item) => item.id), [open.id]);
    const screened = await page(baseUrl, { group: 'skipped' });
    assert.equal(screened.applications.find((item) => item.id === skipped.id).userReview, 'declined');

    for (const id of [approved.id, skipped.id]) {
      response = await post(`${baseUrl}/api/applications/${id}/review`, { decision: 'reset' });
      assert.equal(response.status, 200);
    }
    assert.deepEqual((await page(baseUrl, { group: 'preparing', review: 'pending' })).applications.map((item) => item.id).sort(), [approved.id, skipped.id, open.id].sort());
  });
});

test('the review endpoint follows the write rules: JSON only, loopback only, known decisions, 404 and 409', async () => {
  await withServer(async (baseUrl, { db }) => {
    const app = lead(db, 'Role');
    assert.equal((await post(`${baseUrl}/api/applications/${app.id}/review`, { decision: 'apply' }, { 'content-type': 'text/plain' })).status, 415);
    assert.equal((await post(`${baseUrl}/api/applications/${app.id}/review`, { decision: 'apply' }, { 'content-type': 'application/json', origin: 'https://evil.example' })).status, 403);
    assert.equal((await post(`${baseUrl}/api/applications/${app.id}/review`, { decision: 'maybe' })).status, 400);
    assert.equal((await post(`${baseUrl}/api/applications/${app.id}/review`, { decision: 'skip', reason: 7 })).status, 400);
    assert.equal((await post(`${baseUrl}/api/applications/missing/review`, { decision: 'apply' })).status, 404);
    assert.equal((await post(`${baseUrl}/api/applications/${app.id}/review`, { decision: 'reset' })).status, 409);
    assert.equal((await fetch(`${baseUrl}/api/applications/${app.id}/review`)).status, 404);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM application_events WHERE application_id = ? AND event_type IN ('user_approved', 'review_reset')").get(app.id).n, 0);
  });
});
