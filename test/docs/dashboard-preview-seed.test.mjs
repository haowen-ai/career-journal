import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openHomeDatabase } from '../../src/runtime/home.mjs';
import { seedDashboardPreview } from '../../scripts/seed-dashboard-preview.mjs';
import { loadPrivateTerms, findPrivateTerms } from '../../scripts/check-release.mjs';

test('dashboard preview seed is synthetic, recognizable, and contains no applicant identity', async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'career-journal-preview-test-parent-'));
  const home = path.join(os.tmpdir(), `career-journal-preview-${path.basename(parent)}`);
  try {
    await seedDashboardPreview(home);
    await assert.rejects(() => access(`${home}-source-artifacts`));
    const context = await openHomeDatabase(home);
    const applications = context.db.prepare('SELECT company, role, external_id externalId, job_url jobUrl FROM applications ORDER BY company').all();
    const events = context.db.prepare('SELECT title, note, source_json sourceJson FROM application_events ORDER BY id').all();
    const artifacts = context.db.prepare('SELECT file_name fileName, storage_path storagePath, metadata_json metadataJson FROM artifacts ORDER BY id').all();
    const context2Fits = Object.fromEntries(context.db.prepare('SELECT fit, COUNT(*) n FROM applications GROUP BY fit ORDER BY fit').all().map((row) => [row.fit, row.n]));
    context.db.close();

    const showcase = applications.filter((item) => !item.externalId.startsWith('DEMO-H-'));
    assert.deepEqual(showcase.map(({ company }) => company), [
      'Adobe · Demo',
      'Amazon · Demo',
      'Apple · Demo',
      'Google · Demo',
      'Meta · Demo',
      'Microsoft · Demo',
      'NVIDIA · Demo',
      'Netflix · Demo',
      'Salesforce · Demo',
      'Tesla · Demo',
      'Uber · Demo',
    ]);
    // The older fictional history that feeds the status flow and the fit comparison.
    const history = applications.filter((item) => item.externalId.startsWith('DEMO-H-'));
    assert.equal(history.length, 66);
    for (const item of history) assert.match(item.company, / · Demo$/);
    const fits = context2Fits;
    assert.deepEqual(fits, { high: 30, low: 22, medium: 25 });
    for (const item of applications) {
      assert.match(item.externalId, /^DEMO-/);
      assert.equal(item.jobUrl, null);
    }
    for (const event of events) {
      assert.match(event.note, /^\[合成演示\]/);
      assert.match(event.sourceJson, /synthetic-big-company-demo/);
    }
    const artifactContents = [];
    for (const artifact of artifacts) {
      assert.match(artifact.fileName, /demo-resume\.pdf$/);
      assert.match(artifact.metadataJson, /synthetic-big-company-demo/);
      const content = await readFile(artifact.storagePath, 'utf8');
      assert.match(content, /Synthetic CAREER JOURNAL demo artifact/);
      artifactContents.push(content);
    }

    const serialized = JSON.stringify({ applications, events, artifacts, artifactContents });
    assert.doesNotMatch(serialized, /@[A-Za-z0-9.-]+|linkedin\.com|github\.com\/(?!haowen-ai\b)/i);
    // Owner-specific terms stay outside the repository; checked only where a maintainer configured them.
    const privateTerms = await loadPrivateTerms();
    if (privateTerms) assert.deepEqual(findPrivateTerms(serialized, privateTerms).map((item) => item.masked), []);
    assert.match(await readFile(path.join(home, '.career-journal', 'config.json'), 'utf8'), /"setupState": "skipped"/);
  } finally {
    await rm(parent, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('dashboard preview seed refuses to replace a non-preview directory', async () => {
  await assert.rejects(() => seedDashboardPreview(path.join(os.tmpdir(), 'career-journal-user-data')), /Preview homes must be/);
});

test('dashboard preview seed localizes synthetic event copy for the selected preview', async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'career-journal-preview-locale-parent-'));
  const home = path.join(os.tmpdir(), `career-journal-preview-${path.basename(parent)}`);
  try {
    await seedDashboardPreview(home, { locale: 'en' });
    const context = await openHomeDatabase(home);
    const events = context.db.prepare('SELECT title, note FROM application_events ORDER BY id').all();
    context.db.close();
    assert.ok(events.length > 0);
    for (const event of events) assert.match(event.note, /^\[Synthetic demo\]/);
    assert.ok(events.some((event) => event.title === 'Technical interview scheduled'));
  } finally {
    await rm(parent, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});
