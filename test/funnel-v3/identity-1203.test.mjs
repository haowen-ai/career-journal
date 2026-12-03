// Nightly 2026-12-03: the review stage died on its first delivery with "Delivery identity conflict" and judged nothing.
// Live shape (ids synthetic, host and URL shape real): two posting rows with the same canonical Workday URL. The older
// row owns the URL alias and was settled long ago (not_eligible). The newer row (created 2026-12-01) has no aliases at
// all; its fetch failed (http_429) three times, so delivery held it for a browser read, created an application, and
// binding that application resolved the URL alias to the older row. Delivery then threw, ending the whole review run.
// Contract: a posting that turns out to be a duplicate of a recorded posting is merged before any application is
// created; delivery returns without throwing, creates no application and leaves the settled posting's review as it was.
import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, load, insertPosting, insertReview, reviewOf, applicationsCount, T0 } from '../../test-utils/funnel-v3.mjs';
import { SCREENING_POLICY } from '../../test-utils/funnel-v3-fixtures.mjs';

const BASE = 'mufgub.wd3.myworkdayjobs.com';
const NEW_URL = `https://${BASE}/MUFG-Careers/job/London/XMLNAME-2027-MUFG-UK-Summer-Analyst-Programme--Internal-Audit_10079263-WD-1`;
const HOLD = { decision: 'unclear', code: 'browser_review', question: `Open the official posting: ${NEW_URL}`, holdOrigin: 'fetch_failure', fetchFailure: 'http_429' };

test('[B] a held posting that is a duplicate of a settled posting is merged, creates no application and does not throw (nightly 2026-12-03)', async () => {
  const { deliver } = await load('L2', './src/review/deliver.mjs', ['deliver']);
  const { claimItem } = await load('L2', './src/review/lease.mjs', ['claimItem']);
  const db = freshDb();
  const company = 'MUFG';
  insertPosting(db, { id: 'settled', company, title: '2027 MUFG UK Summer Analyst Programme: Internal Audit', url: NEW_URL.replace(/^https:\/\//, ''),
    aliases: [['company_req:mufg:10079263-WD', 'company_req']] });
  insertReview(db, { postingId: 'settled', stage: 'deliver', state: 'done', decision: 'not_eligible', code: 'outside_area' });
  db.prepare(`INSERT INTO postings (id, company, title, canonical_url, first_seen, last_seen, listed, availability, created_at, updated_at)
    VALUES ('held', ?, ?, ?, ?, ?, 1, 'open', ?, ?)`).run(company, '2027 MUFG UK Summer Analyst Programme: Internal Audit', NEW_URL.replace(/^https:\/\//, ''), T0, T0, T0, T0);
  insertReview(db, { postingId: 'held' });
  const before = applicationsCount(db);
  const fence = claimItem(db, 'held', { owner: 'worker-a', now: T0 });
  let result;
  assert.doesNotThrow(() => { result = deliver(db, { postingId: 'held', verdict: HOLD, fence, now: T0, policy: SCREENING_POLICY }); });
  assert.equal(applicationsCount(db), before, 'no application for a duplicate posting');
  assert.equal(db.prepare('SELECT merged_into FROM postings WHERE id=?').get('held').merged_into, 'settled');
  assert.equal(reviewOf(db, 'held').state, 'done', 'the duplicate posting\'s review is closed');
  assert.equal(reviewOf(db, 'held').lease_owner, null, 'its lease is released');
  const settled = reviewOf(db, 'settled');
  assert.deepEqual([settled.state, settled.decision, settled.code], ['done', 'not_eligible', 'outside_area'], 'the settled review is untouched');
  assert.equal(result.action, 'merged');
});
