// Shared snapshot shapes for the preferred-section regressions. They copy the structure of captured live
// snapshots; every employer, place and candidate fact is invented.
import { FACTS, judgment } from './funnel-v3-fixtures.mjs';

export const none = Object.freeze({ scope: 'none', quote: null });
export const summer2027 = Object.freeze({ label: 'summer', year: 2027, quote: 'Join our analytics team for the summer of 2027.' });
export const chicago = Object.freeze({ place: 'Chicago, IL', area: 'chicago', quote: 'Location: Chicago, IL' });
export const DATA_FUNCTION = Object.freeze({ value: 'data', quote: 'You will build dashboards, write SQL and Python, and present findings to product leaders.' });
export const decided = (criteria) => judgment({ alternatives: [{ term: summer2027, offices: [chicago], remote: none }], criteria, function: DATA_FUNCTION });
export const conflict = (quote, factIds = ['degree'], key = 'degree') => ({ key, status: 'conflicts', quote, clause_alternatives: [], fact_ids: factIds });
export const HEAD = 'Data Analytics Intern\nLocation: Chicago, IL\n\nAbout the role\nJoin our analytics team for the summer of 2027. You will build dashboards, write SQL and Python, and present findings to product leaders.\n\n';
export const CURRENTLY_PURSUING = "Currently pursuing a Bachelor's degree with an expected graduation date between December 2027 and June 2028";
export const EDUCATION_AFTER_PREFERRED = `${HEAD} Required Qualifications: \n • Proficiency in SQL and Python \n Preferred Qualifications: \n • Knowledge of data warehousing and ETL concepts \n• Familiarity with Git and CI/CD pipelines \n Education: \n • ${CURRENTLY_PURSUING} \n• Preferred fields of study include Computer Science or Statistics \n`;
export const MUST_BE_ENROLLED = 'Candidate must be currently enrolled in an undergraduate program, should be a freshman or sophomore with a minimum GPA of 3.0 or higher and pursuing a degree with preference in the following areas – Data Analytics, Healthcare.';
export const REQUIRED_EDUCATION_AFTER_PREFERRED = `${HEAD} Preferred Experience \n • Must possess clear and professional written and verbal communication skills.\n • Excellent critical thinking skills\n REQUIRED EDUCATION: \n • ${MUST_BE_ENROLLED}\n • Able to commit to the full-time, 10-week internship program\n Equal Opportunity Employer.\n`;
export const ENROLLED_JUNIOR = 'Currently enrolled as an undergraduate junior or senior pursuing a bachelor’s degree in Computer Science, Statistics, or a related STEM field at an accredited college or university.';
export const ONE_LINE_HTML = `${HEAD}<strong>Job Requirements </strong><br><p>Our technology organization delivers solutions that align to business strategies.</p><p><strong>What You Will Do</strong></p><ul><li>Build data pipelines.</li></ul><p><strong>Required Qualifications &amp; Skills</strong></p><ul><li>Proficiency using at least one programming language, such as Python or Java.</li></ul><p><strong>Preferred Qualifications &amp; Skills</strong></p><ul><li>Experience with cloud platforms.</li></ul><p><strong>Education</strong></p><p>${ENROLLED_JUNIOR}</p><p><strong>Eligibility Requirements &amp; Program Information</strong></p><ul><li>Be at least 18 years of age</li></ul><p>Additional Information: interns may be placed on any team, and a preferred start date is listed in the offer.</p>`;
export const TEN_WEEKS = Object.freeze([...FACTS, { id: 'availability', statement: 'Available for 10 weeks in summer 2027', polarity: 'constraint' }]);
