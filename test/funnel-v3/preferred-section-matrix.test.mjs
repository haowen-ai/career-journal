// One table of every known preferred-section / mandatory-wording / HTML-break case, decided end to end at the
// escalation tier for a master's candidate. Each row is its own test so a run lists pass/fail per case.
// Employers, places and facts are invented; shapes follow captured live snapshots and review counterexamples.
import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from '../../test-utils/funnel-v3.mjs';
import { FACTS, REVIEW_POLICY, SNAPSHOTS, JUDGMENTS } from '../../test-utils/funnel-v3-fixtures.mjs';
import { HEAD, decided, conflict, CURRENTLY_PURSUING, EDUCATION_AFTER_PREFERRED, MUST_BE_ENROLLED, REQUIRED_EDUCATION_AFTER_PREFERRED, ENROLLED_JUNIOR, ONE_LINE_HTML, TEN_WEEKS } from '../../test-utils/preferred-section-fixtures.mjs';

const decideModule = () => load('B2', './src/review/decide.mjs', ['decide']);
const clausesModule = () => load('B2', './src/review/clauses.mjs', ['validateCriterion']);

const preferred = (bullet) => `${HEAD}Required Qualifications\n• Proficiency in SQL.\nPreferred Qualifications\n• ${bullet}\n• Experience with Tableau.\n`;
const required = (bullet) => `${HEAD}Required Qualifications\n• ${bullet}\n• Proficiency in SQL.\n`;
const preferredProse = (line) => `${HEAD}Required Qualifications\n• Proficiency in SQL.\nPreferred Qualifications\n${line}\nExperience with Tableau.\n`;
const html = (body) => `${HEAD}<p><strong>Required Qualifications</strong></p><ul><li>Proficiency in SQL.</li></ul>${body}<p>Equal opportunity employer.</p>`;
const BR_OR = "Must be pursuing a bachelor's degree<br>or a master's degree in Statistics.";

// [id, snapshot text, criterion, facts, expected decision, expected validation reason (undefined = not checked)]
const CASES = [
  // Codex round 1
  ['r1-soft-plus-midclause', preferred('Currently pursuing a PhD in Statistics is a plus for this role.'), conflict('Currently pursuing a PhD in Statistics is a plus for this role.'), FACTS, 'eligible', 'non_mandatory'],
  ['r1-minimum-weeks', preferred('Availability for a minimum of 12 weeks.'), conflict('Availability for a minimum of 12 weeks.', ['availability'], 'availability'), TEN_WEEKS, 'eligible', 'non_mandatory'],
  ['r1-br-partial', html(`<ul><li>${BR_OR}</li></ul>`), conflict("Must be pursuing a bachelor's degree"), FACTS, 'unclear', 'partial_clause'],
  ['r1-br-whole', html(`<ul><li>${BR_OR}</li></ul>`), conflict(BR_OR), FACTS, 'not_eligible', null],
  // Codex round 2
  ['r2-must-with-preferred-date', preferred('Must be currently enrolled in an undergraduate program with a preferred graduation date of May 2028.'), conflict('Must be currently enrolled in an undergraduate program with a preferred graduation date of May 2028.'), FACTS, 'unclear', 'soft_and_mandatory'],
  ['r2-education-br-heading', html("<p><strong>Preferred Qualifications</strong></p><ul><li>Experience with cloud platforms.</li></ul><p>Education<br>Currently enrolled as an undergraduate junior or senior pursuing a bachelor's degree.</p>"), conflict("Currently enrolled as an undergraduate junior or senior pursuing a bachelor's degree."), FACTS, 'not_eligible', null],
  // Live cases
  ['live-cvs-education-colon', EDUCATION_AFTER_PREFERRED, conflict(CURRENTLY_PURSUING), FACTS, 'not_eligible', null],
  ['live-molina-required-education', REQUIRED_EDUCATION_AFTER_PREFERRED, conflict(MUST_BE_ENROLLED), FACTS, 'not_eligible', null],
  ['live-disney-one-line-html', ONE_LINE_HTML, conflict(ENROLLED_JUNIOR), FACTS, 'not_eligible', null],
  // Soft clauses
  ['soft-mba-a-plus', preferred('MBA a plus.'), conflict('MBA a plus.'), FACTS, 'eligible', 'non_mandatory'],
  ['soft-preferred-colon-line', `${HEAD}Required Qualifications\n• Proficiency in SQL.\nPreferred: MBA a plus\n`, conflict('Preferred: MBA a plus'), FACTS, 'eligible', 'non_mandatory'],
  ['soft-pursuing-mba', preferred('Pursuing an MBA.'), conflict('Pursuing an MBA.'), FACTS, 'unclear', 'soft_and_mandatory'],
  ['soft-tableau', preferred('Experience with Tableau, ideally in a consulting setting.'), conflict('Experience with Tableau, ideally in a consulting setting.', ['scala'], 'requirement'), FACTS, 'eligible', 'non_mandatory'],
  // [L2] a preferred-section degree conflict without a soft marker is held for a person (unclear), not blocked
  ['l2-preferred-mislabel', SNAPSHOTS.preferredMislabel, JUDGMENTS.preferredMislabel.criteria[0], FACTS, 'unclear', 'soft_and_mandatory'],
  // Adversarial (degree). Rule since round 5: a degree conflict under a preferred heading is non_mandatory
  // only with an explicit soft marker; otherwise it is held (soft_and_mandatory -> unclear), whatever the wording.
  // Since round 6 the marker must sit in every ';'/sentence part the quote covers, so a whole-clause quote
  // mixing a soft part and a plain part is held.
  ['adv-required-then-plus-in-required', required("Required: currently enrolled in an undergraduate program; a master's degree is a plus."), conflict("Required: currently enrolled in an undergraduate program; a master's degree is a plus."), FACTS, 'not_eligible', null],
  ['adv-required-then-plus-in-preferred', preferred("Required: currently enrolled in an undergraduate program; a master's degree is a plus."), conflict("Required: currently enrolled in an undergraduate program; a master's degree is a plus."), FACTS, 'unclear', 'soft_and_mandatory'],
  ['adv-education-br-or-partial', html("<p><strong>Preferred Qualifications</strong></p><ul><li>Experience with cloud platforms.</li></ul><p>Education<br>Bachelor's degree<br>or Master's degree in Statistics.</p>"), conflict("Bachelor's degree"), FACTS, 'unclear', 'partial_clause'],
  ['adv-strong-education-same-p', html('<p><strong>Preferred Qualifications</strong> Experience with cloud platforms. <strong>Education</strong> Currently enrolled as an undergraduate junior or senior.</p>'), conflict('Currently enrolled as an undergraduate junior or senior.'), FACTS, 'not_eligible', null],
  ['adv-soft-then-must-degree', preferred("Bachelor's degree preferred; must be enrolled in an accredited university."), conflict("Bachelor's degree preferred; must be enrolled in an accredited university."), FACTS, 'unclear', 'soft_and_mandatory'],
  ['adv-enrolled-is-a-plus-degree', preferred('Enrolled in a PhD program is a plus.'), conflict('Enrolled in a PhD program is a plus.'), FACTS, 'eligible', 'non_mandatory'],
  // Codex round 3: non-degree criteria under a preferred heading behave exactly as on baseline.
  ['r3-scala-negated-required', preferred('No prior Scala experience is required; Scala experience is preferred.'), conflict('No prior Scala experience is required; Scala experience is preferred.', ['scala'], 'requirement'), FACTS, 'eligible', 'non_mandatory'],
  ['r3-scala-attributive-required', preferred('Experience with required Scala libraries preferred.'), conflict('Experience with required Scala libraries preferred.', ['scala'], 'requirement'), FACTS, 'eligible', 'non_mandatory'],
  ['r3-must-non-degree-in-preferred', preferred('Must have used Scala in production.'), conflict('Must have used Scala in production.', ['scala'], 'requirement'), FACTS, 'eligible', 'non_mandatory'],
  // Degree under a preferred heading with any trigger: held for a person, never passed and never confirmed.
  ['r3-degree-negated', preferred("A bachelor's degree is not required; a master's is preferred."), conflict("A bachelor's degree is not required; a master's is preferred."), FACTS, 'eligible', 'non_mandatory'],
  ['r3-degree-attributive', preferred('A degree in one of the required fields, such as Statistics, is preferred.'), conflict('A degree in one of the required fields, such as Statistics, is preferred.'), FACTS, 'eligible', 'non_mandatory'],
  // Codex round 4: a trigger inside parentheses still holds a degree clause under a preferred heading.
  ['r4-degree-paren-required', preferred("Currently pursuing a bachelor's degree (required; undergraduates only)."), conflict("Currently pursuing a bachelor's degree (required; undergraduates only)."), FACTS, 'unclear', 'soft_and_mandatory'],
  ['r4-degree-paren-must', preferred("Currently pursuing a bachelor's degree (must be an undergraduate)."), conflict("Currently pursuing a bachelor's degree (must be an undergraduate)."), FACTS, 'unclear', 'soft_and_mandatory'],
  // Codex round 5: no soft marker, no trigger word -> still held.
  ['r5-degree-undergrads-only-paren', preferred("Currently pursuing a bachelor's degree (undergraduates only)."), conflict("Currently pursuing a bachelor's degree (undergraduates only)."), FACTS, 'unclear', 'soft_and_mandatory'],
  ['r5-degree-undergraduate-students', preferred('Undergraduate students.'), conflict('Undergraduate students.'), FACTS, 'unclear', 'soft_and_mandatory'],
  ['r5-degree-bachelors-2028', preferred("Bachelor's candidates graduating 2028."), conflict("Bachelor's candidates graduating 2028."), FACTS, 'unclear', 'soft_and_mandatory'],
  // Codex round 6: only a soft marker in the part(s) the degree quote covers counts.
  ['r6-degree-must-then-sql-plus', preferred('Must be currently enrolled in an undergraduate program (undergraduates only); SQL experience is a plus.'), conflict('Must be currently enrolled in an undergraduate program (undergraduates only); SQL experience is a plus.'), FACTS, 'unclear', 'soft_and_mandatory'],
  ['r6-degree-sql-plus-then-bachelor', preferred("SQL a plus; Bachelor's degree only."), conflict("SQL a plus; Bachelor's degree only."), FACTS, 'unclear', 'soft_and_mandatory'],
  ['r6-degree-plus-first-part-quoted', preferred("Bachelor's degree is a plus; must know SQL."), conflict("Bachelor's degree is a plus"), FACTS, 'eligible', 'non_mandatory'],
  // Codex round 7: a quote that runs past the clause is checked over its whole span.
  ['r7-degree-quote-crosses-sentence-bullet', preferred('Prior SQL experience is a plus. Undergraduates only.'), conflict('SQL experience is a plus. Undergraduates only.'), FACTS, 'unclear', 'soft_and_mandatory'],
  ['r7-degree-quote-crosses-sentence', preferredProse('Prior SQL experience is a plus. Undergraduates only.'), conflict('SQL experience is a plus. Undergraduates only.'), FACTS, 'unclear', 'soft_and_mandatory'],
  ['r7-degree-quote-three-sentences', preferredProse('Prior SQL experience is a plus. Python is a plus. Undergraduates only.'), conflict('SQL experience is a plus. Python is a plus. Undergraduates only.'), FACTS, 'unclear', 'soft_and_mandatory'],
  ['r7-degree-quote-crosses-line-unpunctuated', preferredProse('Prior SQL experience is a plus\nUndergraduates only'), conflict('SQL experience is a plus\nUndergraduates only'), FACTS, 'unclear', 'soft_and_mandatory'],
  // Codex round 8: an HTML <br> inside the quote splits parts for the soft-marker check.
  ['r8-degree-quote-crosses-br', html('<p><strong>Preferred Qualifications</strong></p><p>Prior SQL experience is a plus<br>Undergraduates only</p>'), conflict('SQL experience is a plus<br>Undergraduates only'), FACTS, 'unclear', 'soft_and_mandatory'],
  ['r8-degree-quote-crosses-br-slash', html('<p><strong>Preferred Qualifications</strong></p><p>Prior SQL experience is a plus<br/>Undergraduates only</p>'), conflict('SQL experience is a plus<br/>Undergraduates only'), FACTS, 'unclear', 'soft_and_mandatory'],
  ['r8-degree-quote-crosses-br-space-slash', html('<p><strong>Preferred Qualifications</strong></p><p>Prior SQL experience is a plus<br />Undergraduates only</p>'), conflict('SQL experience is a plus<br />Undergraduates only'), FACTS, 'unclear', 'soft_and_mandatory'],
];

for (const [id, text, criterion, facts, decision, reason] of CASES) {
  test(`[matrix] ${id}`, async () => {
    const { validateCriterion } = await clausesModule();
    const { decide } = await decideModule();
    const validation = validateCriterion(text, criterion, facts);
    if (reason !== undefined) assert.equal(validation.reason, reason, `${id}: ${JSON.stringify({ ...validation, clause: validation.clause?.text })}`);
    const verdict = decide({ snapshotText: text, judgment: criterion === JUDGMENTS.preferredMislabel.criteria[0] ? JUDGMENTS.preferredMislabel : decided([criterion]),
      facts, policy: REVIEW_POLICY, tier: 'escalation' });
    assert.equal(verdict.decision, decision, `${id}: ${verdict.decision} ${verdict.code ?? ''} (validation ${validation.reason}/${validation.section})`);
  });
}
