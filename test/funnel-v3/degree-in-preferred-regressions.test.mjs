// Red tests for degree conflicts dropped as non_mandatory because the clause was filed under a preferred section.
// Shapes follow three captured live snapshots (an "Education:" block after "Preferred Qualifications:", a
// "REQUIRED EDUCATION:" block after "Preferred Experience", and a one-line HTML body); every employer, place
// and candidate fact below is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from '../../test-utils/funnel-v3.mjs';
import { FACTS, REVIEW_POLICY } from '../../test-utils/funnel-v3-fixtures.mjs';
import { HEAD, decided, conflict, CURRENTLY_PURSUING, EDUCATION_AFTER_PREFERRED, MUST_BE_ENROLLED, REQUIRED_EDUCATION_AFTER_PREFERRED, ENROLLED_JUNIOR, ONE_LINE_HTML, TEN_WEEKS } from '../../test-utils/preferred-section-fixtures.mjs';

const decideModule = () => load('B2', './src/review/decide.mjs', ['decide']);
const clausesModule = () => load('B2', './src/review/clauses.mjs', ['validateCriterion', 'segmentSections']);

const why = (verdict) => `${verdict.decision} ${verdict.code ?? ''} ${verdict.question ?? ''}`;


async function decideWith(text, criteria) {
  const { decide } = await decideModule();
  return decide({ snapshotText: text, judgment: decided(criteria), facts: FACTS, policy: REVIEW_POLICY, tier: 'escalation' });
}

function sectionAt(segmentSections, text, quote) {
  const offset = text.indexOf(quote);
  assert.ok(offset >= 0, `precondition: "${quote}" is verbatim`);
  return segmentSections(text).find((section) => section.start <= offset && offset < section.end)?.kind;
}

// Captured shape 1: "Education:" after "Preferred Qualifications:" (space-padded lines, as the fetcher stores them).

// Captured shape 2: "REQUIRED EDUCATION:" after "Preferred Experience".

// Captured shape 3: the whole body is one HTML line; "preferred" appears somewhere inside it.

test('[B] education headings start a required section and end a preceding preferred section', async () => {
  const { segmentSections } = await clausesModule();
  for (const heading of ['Education', 'Education:', ' Education: ', 'REQUIRED EDUCATION:', 'Education Requirements', 'Minimum Education', 'Required Education', '**Education**']) {
    const text = `${HEAD}Preferred Qualifications\n• Experience with Tableau.\n${heading}\n• Must be enrolled in a degree program.\n`;
    assert.equal(sectionAt(segmentSections, text, '• Must be enrolled'), 'required', JSON.stringify(heading));
  }
  const preferred = `${HEAD}Required Qualifications\n• Proficiency in SQL.\nPreferred Education\n• A Master's degree in Statistics.\n`;
  assert.equal(sectionAt(segmentSections, preferred, "• A Master's degree"), 'preferred', 'a preferred education heading stays preferred');
});

test('[B] only short heading-like lines are headings; a long line mentioning preferred qualifications is not', async () => {
  const { segmentSections } = await clausesModule();
  const long = 'Our teams value curiosity, and preferred qualifications for every role are listed in each posting we publish for students.';
  const text = `${HEAD}Required Qualifications\n• Must be enrolled in a degree program.\n${long}\n• Must be available for twelve weeks.\n`;
  assert.equal(sectionAt(segmentSections, text, '• Must be available'), 'required', 'the long prose line does not open a preferred section');
});

test('[B] a degree clause under "Education:" after a preferred section is a confirmed conflict, not non_mandatory', async () => {
  const { validateCriterion } = await clausesModule();
  const validation = validateCriterion(EDUCATION_AFTER_PREFERRED, conflict(CURRENTLY_PURSUING), FACTS);
  assert.notEqual(validation.reason, 'non_mandatory');
  assert.equal(validation.section, 'required');
  assert.equal(validation.confirmedConflict, true, JSON.stringify(validation));
  const verdict = await decideWith(EDUCATION_AFTER_PREFERRED, [conflict(CURRENTLY_PURSUING)]);
  assert.deepEqual([verdict.decision, verdict.code], ['not_eligible', 'degree'], why(verdict));
});

test('[B] a degree clause under "REQUIRED EDUCATION:" after "Preferred Experience" is a confirmed conflict', async () => {
  const { validateCriterion } = await clausesModule();
  const validation = validateCriterion(REQUIRED_EDUCATION_AFTER_PREFERRED, conflict(MUST_BE_ENROLLED), FACTS);
  assert.notEqual(validation.reason, 'non_mandatory');
  assert.equal(validation.section, 'required');
  assert.equal(validation.confirmedConflict, true, JSON.stringify(validation));
  const verdict = await decideWith(REQUIRED_EDUCATION_AFTER_PREFERRED, [conflict(MUST_BE_ENROLLED)]);
  assert.deepEqual([verdict.decision, verdict.code], ['not_eligible', 'degree'], why(verdict));
});

test('[B] a one-line HTML body is split on block tags; its Education paragraph is required, not preferred', async () => {
  const { validateCriterion, segmentSections } = await clausesModule();
  assert.equal(sectionAt(segmentSections, ONE_LINE_HTML, ENROLLED_JUNIOR), 'required');
  assert.equal(sectionAt(segmentSections, ONE_LINE_HTML, 'Experience with cloud platforms.'), 'preferred', 'the real preferred list stays preferred');
  const validation = validateCriterion(ONE_LINE_HTML, conflict(ENROLLED_JUNIOR), FACTS);
  assert.notEqual(validation.reason, 'non_mandatory');
  assert.equal(validation.confirmedConflict, true, JSON.stringify(validation));
  const verdict = await decideWith(ONE_LINE_HTML, [conflict(ENROLLED_JUNIOR)]);
  assert.deepEqual([verdict.decision, verdict.code], ['not_eligible', 'degree'], why(verdict));
});

test('[B] mandatory wording is never dropped as non_mandatory on section alone; unconfirmed it holds as unclear', async () => {
  const { validateCriterion } = await clausesModule();
  const quote = 'Must be currently enrolled in an undergraduate program.';
  const text = `${HEAD}Required Qualifications\n• Proficiency in SQL.\nPreferred Qualifications\n• Experience with Tableau.\n• ${quote}\n`;
  const validation = validateCriterion(text, conflict(quote), FACTS);
  assert.equal(validation.section, 'preferred', 'precondition: the clause really sits under a preferred heading');
  assert.notEqual(validation.reason, 'non_mandatory');
  assert.equal(validation.confirmedConflict, true, 'the normal clause and fact checks still run and confirm');
  // The same clause quoted only in part cannot be confirmed: it holds instead of passing.
  const partial = validateCriterion(text, conflict('currently enrolled in an undergraduate program'), FACTS);
  assert.equal(partial.reason, 'partial_clause');
  const verdict = await decideWith(text, [conflict('currently enrolled in an undergraduate program')]);
  assert.equal(verdict.decision, 'unclear', why(verdict));
});

test('[B] genuine preferred-section and soft-worded clauses stay non_mandatory', async () => {
  const { validateCriterion } = await clausesModule();
  const cases = [
    [`${HEAD}Required Qualifications\n• Proficiency in SQL.\nPreferred Qualifications\n• MBA a plus.\n`, 'MBA a plus.'],
    [`${HEAD}Required Qualifications\n• Proficiency in SQL.\nPreferred: MBA a plus\n`, 'Preferred: MBA a plus'],
    [`${HEAD}Required Qualifications\n• Proficiency in SQL.\nPreferred Qualifications\n• Pursuing an MBA.\n`, 'Pursuing an MBA.'],
    [`${HEAD}Required Qualifications\n• Proficiency in SQL.\nPreferred Qualifications\n• Experience with Tableau.\n`, 'Experience with Tableau.'],
  ];
  for (const [text, quote] of cases) {
    const validation = validateCriterion(text, conflict(quote), FACTS);
    assert.equal(validation.reason, 'non_mandatory', quote);
    assert.equal(validation.confirmedConflict, false, quote);
    const verdict = await decideWith(text, [conflict(quote)]);
    assert.equal(verdict.decision, 'eligible', `${quote}: ${why(verdict)}`);
  }
});

// ===================================================================== review round 1 (Codex counterexamples)


test('[B] a soft marker anywhere in a preferred-section clause keeps it non_mandatory (review r1)', async () => {
  const { validateCriterion } = await clausesModule();
  const { decide } = await decideModule();
  const cases = [
    ['Currently pursuing a PhD in Statistics is a plus for this role.', 'degree', FACTS],
    ['Availability for a minimum of 12 weeks.', 'availability', TEN_WEEKS],
  ];
  for (const [quote, key, facts] of cases) {
    const text = `${HEAD}Required Qualifications\n• Proficiency in SQL.\nPreferred Qualifications\n• ${quote}\n• Experience with Tableau.\n`;
    const criterion = conflict(quote, [key], key);
    const validation = validateCriterion(text, criterion, facts);
    assert.equal(validation.reason, 'non_mandatory', quote);
    assert.equal(validation.confirmedConflict, false, quote);
    const verdict = decide({ snapshotText: text, judgment: decided([criterion]), facts, policy: REVIEW_POLICY, tier: 'escalation' });
    assert.equal(verdict.decision, 'eligible', `${quote}: ${why(verdict)}`);
  }
});

test('[B] an HTML <br> inside one list item does not end the clause; a quote before it is partial (review r1)', async () => {
  const { validateCriterion } = await clausesModule();
  const text = `${HEAD}<p><strong>Required Qualifications</strong></p><ul><li>Proficiency in SQL.</li><li>Must be pursuing a bachelor's degree<br>or a master's degree in Statistics.</li></ul><p>Equal opportunity employer.</p>`;
  const partial = validateCriterion(text, conflict("Must be pursuing a bachelor's degree"), FACTS);
  assert.equal(partial.reason, 'partial_clause', JSON.stringify(partial));
  assert.equal(partial.confirmedConflict, false);
  const whole = validateCriterion(text, conflict("Must be pursuing a bachelor's degree<br>or a master's degree in Statistics."), FACTS);
  assert.equal(whole.confirmedConflict, true, `the whole OR condition, quoted with its <br>, is one clause: ${JSON.stringify(whole)}`);
});
