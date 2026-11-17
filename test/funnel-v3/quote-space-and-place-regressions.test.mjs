// Regressions of 2026-11-17 (exempt-brand rejections that should not have happened).
//   Q1  A quote matches the snapshot after whitespace is normalized: a board that writes a narrow no-break space
//       (U+202F), a no-break space (U+00A0), a thin space (U+2009) or a run of tabs and newlines where the model's quote
//       has a plain space still finds the quote, and the match reports offsets into the original snapshot text.
//   Q2  With the office quote found, an exempt brand's US office outside the policy areas is accepted by the
//       deterministic replay, exactly as it is when the snapshot has plain spaces.
//   A1  The company-overrides.json alias map applies to the location exemption too (one alias map): a board name the
//       user aliased to a listed brand is exempt even when the caller passes only the screening policy's aliases.
//   P1  usPlace does not read a known German city written with ", DE" as Delaware; a US city with ", DE" stays US.
// Synthetic data only: every employer, place and sentence is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { load, T0 } from '../../test-utils/funnel-v3.mjs';
import { REVIEW_POLICY, SNAPSHOTS, SUMMER_CHICAGO, judgment, reviewInputs } from '../../test-utils/funnel-v3-fixtures.mjs';

const clausesModule = () => load('Q1', './src/review/clauses.mjs', ['findQuote', 'validateCriterion']);
const decideModule = () => load('Q2', './src/review/decide.mjs', ['decide']);
const overridesModule = () => load('Q2', './src/review/overrides.mjs', ['exemptVerdict', 'usPlace', 'locationExempt']);

const NNBSP = ' ';
const NBSP = ' ';
const THIN = ' ';

test('[L1] a quote with plain spaces is found in a snapshot with U+202F, U+00A0, U+2009 and whitespace runs, at the original offsets (Q1)', async () => {
  const { findQuote } = await clausesModule();
  const text = `Header line\nThis internship${NNBSP}–${NNBSP}as well as full-time roles${NNBSP}–${NNBSP}is based in${NBSP}Columbus,${THIN}OH.\nNext\tline`;
  const quote = 'This internship – as well as full-time roles – is based in Columbus, OH.';
  const found = findQuote(text, quote);
  assert.ok(found, 'the quote is found despite the special spaces');
  assert.equal(found.start, text.indexOf('This internship'));
  assert.equal(found.end, text.indexOf('OH.') + 'OH.'.length);
  assert.equal(found.text, text.slice(found.start, found.end), 'text is the original slice');

  const run = findQuote('Alpha\n\n\t  Beta gamma', 'Alpha Beta');
  assert.deepEqual(run, { start: 0, end: 'Alpha\n\n\t  Beta'.length, text: 'Alpha\n\n\t  Beta' }, 'a run of whitespace counts as one space');

  // Exact matches are unchanged.
  assert.deepEqual(findQuote('one two three', 'two'), { start: 4, end: 7, text: 'two' });
  assert.equal(findQuote('one two three', 'four'), null);
  assert.equal(findQuote('one two three', '   '), null);
  assert.equal(findQuote('one two three', undefined), null);
  assert.equal(findQuote(`one${NNBSP}two`, 'onetwo'), null, 'a space is not dropped');
});

const PLACE_LINE = `This internship${NNBSP}–${NNBSP}as well as full-time roles${NNBSP}–${NNBSP}is based in Columbus, OH.`;
const PLACE_QUOTE = 'This internship – as well as full-time roles – is based in Columbus, OH.';
const BRAND = 'Example Burger';
const OVERRIDES = Object.freeze({ locationExempt: { brands: [BRAND] } });

test('[L2] an exempt brand\'s US office quoted with plain spaces from a U+202F snapshot is accepted; a non-exempt company stays outside_area (Q2)', async () => {
  const { decide } = await decideModule();
  const { exemptVerdict } = await overridesModule();
  const facts = reviewInputs().facts;
  const text = SNAPSHOTS.eligible.replace('Location: Chicago, IL', PLACE_LINE);
  const output = judgment({ alternatives: [{ ...SUMMER_CHICAGO, offices: [{ place: 'Columbus, OH', area: 'outside', quote: PLACE_QUOTE }] }] });
  for (const tier of ['primary', 'escalation']) {
    const args = { snapshotText: text, judgment: output, facts, policy: REVIEW_POLICY, tier, firstSeen: T0, jobType: 'internship' };
    const verdict = decide(args);
    assert.equal(verdict.code, 'outside_area', `${tier}: the office quote is valid, so the area rule decides: ${verdict.decision}/${verdict.code}`);
    const exempt = exemptVerdict({ ...args, verdict, company: 'The Example Burger Company, Inc.', overrides: OVERRIDES, aliases: {} });
    assert.deepEqual([exempt.decision, exempt.code], ['eligible', null], `${tier}: the exempt brand's US office is accepted`);
    assert.ok(exempt.flags.includes('location_exempt'));
    const other = exemptVerdict({ ...args, verdict, company: 'Plain Example Co', overrides: OVERRIDES, aliases: {} });
    assert.equal(other.code, 'outside_area', `${tier}: a non-exempt company stays outside_area`);
  }
});

test('[L1] a German city written with ", DE" is not Delaware; Delaware and other US places stay US (P1)', async () => {
  const { usPlace } = await overridesModule();
  for (const place of ['Düsseldorf, DE', 'Dusseldorf, DE', 'Herzogenaurach, DE', 'Munich, DE', 'München, DE', 'Berlin, DE', 'Hamburg, DE',
    'Frankfurt, DE', 'Frankfurt am Main, DE', 'Cologne, DE', 'Köln, DE', 'Stuttgart, DE', 'Düsseldorf, Germany']) {
    assert.equal(usPlace(place), false, `${place} is in Germany`);
  }
  for (const place of ['Wilmington, DE', 'Newark, DE', 'Dover, DE', 'Delaware', 'Los Angeles, CA', 'Indianapolis, IN', 'Columbus, OH', 'Beaverton, Oregon']) {
    assert.equal(usPlace(place), true, `${place} is in the US`);
  }
  assert.equal(usPlace('Weybridge'), false, 'no state or country is not US');
});

test('[L2] an alias in the user overrides makes a board name match an exempt brand, in locationExempt and exemptVerdict (A1)', async () => {
  const { decide } = await decideModule();
  const { exemptVerdict, locationExempt } = await overridesModule();
  const plain = { locationExempt: { brands: ['Example Chocolate'] } };
  const aliased = { ...plain, aliases: { 'Example Chocolate International': 'Example Chocolate' } };
  assert.equal(locationExempt('Example Chocolate International', plain, {}), false, 'fixture: the board name alone is not the brand');
  assert.equal(locationExempt('Example Chocolate International', aliased, {}), true, 'the overrides alias is applied');
  assert.equal(locationExempt('Example Chocolate International', aliased, undefined), true, 'with no caller aliases too');
  assert.equal(locationExempt('Example Chocolate International', aliased, { 'Other Name': 'Other Co' }), true, 'joined with the caller aliases');
  assert.equal(locationExempt('Example Chocolatier', aliased, {}), false, 'an unlisted name stays out');
  const text = SNAPSHOTS.eligible.replace('Location: Chicago, IL', 'Location: Columbus, OH');
  const output = judgment({ alternatives: [{ ...SUMMER_CHICAGO, offices: [{ place: 'Columbus, OH', area: 'outside', quote: 'Location: Columbus, OH' }] }] });
  const args = { snapshotText: text, judgment: output, facts: reviewInputs().facts, policy: REVIEW_POLICY, tier: 'escalation', firstSeen: T0, jobType: 'internship' };
  const verdict = decide(args);
  assert.equal(verdict.code, 'outside_area', 'fixture');
  const exempt = exemptVerdict({ ...args, verdict, company: 'Example Chocolate International', overrides: aliased, aliases: undefined });
  assert.deepEqual([exempt.decision, exempt.code], ['eligible', null]);
});

test('[L1] an emoji before the quote does not shift the mapped offsets; a full hard requirement stays whole (Q1)', async () => {
  const { findQuote } = await clausesModule();
  const text = `🌟 About the role 🌟\nRequirements\n- Must${NNBSP}know Scala.\nNext line`;
  const found = findQuote(text, 'Must know Scala.');
  assert.ok(found, 'the quote is found');
  assert.equal(found.start, text.indexOf('Must'));
  assert.equal(found.text, `Must${NNBSP}know Scala.`);
});
