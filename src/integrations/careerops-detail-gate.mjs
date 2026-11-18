// Which Workday placeholder rows ("3 Locations") deserve a detail request (plan 2026-11-18 item 7).
//
// A detail request only resolves places and a date. It changes nothing for a row that classifyRole drops whatever its
// places are and that ingest then only counts, so such a row is not worth one. The gate says no only when all hold:
//   1. lacksStudentSignal: the same test classifyRole uses for no_student_signal (title, categories, description, terms,
//      employment type, engagement signals with their direction rule, any-function companies);
//   2. no stored posting owns any alias of the row, and it matches no submitted application: ingest then takes its
//      count-only path whichever drop code the row gets, so nothing it writes depends on the places.
// Every row is still delivered. What can differ is a counter label: a skipped row abroad is counted under
// no_student_signal instead of outside_countries. Any doubt or failure means yes.
import { lacksStudentSignal, engagementRules, isStudentSearch } from '../funnel/classify.mjs';
import { aliasesFor, identityOptionsOf, submittedApplicationIndex, submittedDuplicate } from '../funnel/identity.mjs';
import { directionRules } from '../review/direction.mjs';
import { parseCareerOpsRoles } from '../scan/sources/careerops.mjs';
import { openReadOnlyDatabase } from '../storage/database.mjs';

const sources = (patterns) => (patterns ?? []).map((pattern) => pattern.source);

// The JSON form of what the gate needs from the scan policy, for the worker process. Null outside a student search.
// Built beside the policy and never stored in it, so the scan rules hash does not see it.
export function detailScreenInput(policy = {}, profile) {
  if (!isStudentSearch(profile)) return null;
  const direction = policy.direction;
  return { jobType: profile.search.jobType, engagement: sources(policy.engagement), companyAliases: policy.companyAliases ?? {}, identity: identityOptionsOf(policy),
    direction: direction ? { allow: sources(direction.allow), block: sources(direction.block), requireAllow: sources(direction.requireAllow),
      allowFunctions: sources(direction.allowFunctions), neutral: direction.neutral, anyFunctionCompanies: direction.anyFunctionCompanies } : null };
}

const everyRow = { wanted: () => true, close() {} };

export function createDetailGate({ screen, database }) {
  if (!screen || !database) return everyRow;
  let db;
  try {
    db = openReadOnlyDatabase(database);
    const policy = { engagement: engagementRules(screen.engagement), direction: directionRules(screen.direction), companyAliases: screen.companyAliases };
    const profile = { search: { jobType: screen.jobType } };
    const identity = screen.identity ?? {};
    const owner = db.prepare('SELECT 1 FROM posting_aliases WHERE alias=? LIMIT 1');
    const submitted = submittedApplicationIndex(db, identity);
    return {
      wanted(job) {
        try {
          // The record ingest will see, so both read the same fields.
          const [record] = parseCareerOpsRoles({ roles: [job] });
          if (record.invalid || !lacksStudentSignal(record, policy, profile)) return true;
          if (aliasesFor(record, identity).some(({ alias }) => owner.get(alias))) return true;
          return Boolean(submittedDuplicate(db, record, { ...identity, index: submitted }));
        } catch { return true; }
      },
      close() { db.close(); },
    };
  } catch {
    try { db?.close(); } catch { /* already closed */ }
    return everyRow;
  }
}
