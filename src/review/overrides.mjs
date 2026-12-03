import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { companyKey } from '../scan/dedupe.mjs';
import { countryOf } from '../funnel/classify.mjs';
import { decide } from './decide.mjs';
import { companyExcluded } from './excluded.mjs';
import { companySizes, readSizeFile } from './company-size.mjs';

export { companyExcluded };

// User overrides kept outside the judge dependencies. The screening policy, review
// policy and rule files are hashed into every judgment; editing them re-queues
// settled reviews for a paid re-judgment. These files are read at decision and
// delivery time only and never enter a dependency hash:
//   profile/location-exempt-brands.json { rule, brands[], windows? }
//     For a listed brand any US location is acceptable. windows (policy window ids)
//     defaults to the windows that already accept every in-person area; a window
//     limited to some areas (a home-only school-term co-op) stays as it is.
//   profile/company-overrides.json { rule, reallowedCompanies[], activeCaps[{ company, max }], liftedSkipReasons[],
//                                    excludedCompanies[], excludedCompanyPatterns[] }
//     excludedCompanies (names, matched like userExcludedCompanies) and excludedCompanyPatterns
//     (case-insensitive regular expressions tested against the company name) join the
//     effective user exclusion at scan and delivery, and the startup pass settles leads
//     and reviews there (reason "company_excluded (user)") without a model call.
//     reallowedCompanies lifts a userExcludedCompanies entry; activeCaps limits the
//     applications in progress per company; liftedSkipReasons are skip-reason
//     prefixes of a company rule the user has lifted, so a re-allowed company's
//     lead withdrawn by that rule may be restored by an eligible review.
//   company-overrides.json also takes (all optional, backward compatible):
//     aliases { "<name as boards write it>": "<canonical company>" } — one alias map for exclusion,
//       size, caps, limits and the location exemption, joined with the screening policy's companyAliases.
//     limits [{ company, max, window: '90d' | '<n>d' | 'active' | 'cycle', cycleStart? }] — per-company
//       limits (src/review/limits.mjs). A rolling-window entry replaces the default cap for that company;
//       'active' counts applications in progress; 'cycle' counts submissions since cycleStart. max 0 is an
//       exclusion: the company joins excludedCompanies.
//     duplicateCheck { jobIdUrlFormats[], flagTitleNoiseWords[], flagSimilarity, leadFlagSimilarity, distinctCompanies[[a, b]] }
//       (plan 2026-11-10 dedup fix). jobIdUrlFormats: verified job-id URL shapes, each { host | hostSuffix, path, param?, id? }
//       (host equals the URL host without www.; path is a regular expression for the URL path whose first group is the
//       id, or, with param, the query parameter holding the id, checked by the id expression). A hit adds a
//       company_req identity alias (src/funnel/identity.mjs). The noise words and thresholds only mark suspected
//       duplicates (flag suspected_duplicate:<application id>); they never withdraw or merge. distinctCompanies are
//       name pairs that are different companies (not reported as company variants by queue rescreen --only dedup).
//       Without this block no configured format is read and nothing is flagged; the scan receipt warns.
//   profile/company-size.json { large[], small[], defenseExcluded[], decided[] } (src/review/company-size.mjs);
//     defenseExcluded joins the user exclusion like excludedCompanies.
export const EXEMPT_FILE = 'location-exempt-brands.json';
export const COMPANY_FILE = 'company-overrides.json';
export const emptyOverrides = () => ({ locationExempt: { brands: [], windows: null }, reallowedCompanies: [], activeCaps: [], liftedSkipReasons: [], excludedCompanies: [], excludedCompanyPatterns: [],
  aliases: {}, limits: [], companySizes: null, duplicateCheck: null });
const WINDOW = /^(?:\d+d|active|cycle)$/;

const US_CODES = new Set('AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC AS GU MP PR VI UM'.split(' '));
const EXEMPT_AREA = 'exempt_us';

async function readOptional(file) {
  let text;
  try { text = await readFile(file, 'utf8'); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`Cannot load ${path.basename(file)}: ${error.message}`, { cause: error });
  }
  try { return JSON.parse(text); } catch (error) { throw new Error(`Cannot load ${path.basename(file)}: ${error.message}`, { cause: error }); }
}

function names(value, field, file) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string' && item.trim())) throw new Error(`Cannot load ${file}: ${field} must be a list of non-empty strings`);
  return value.map((item) => item.trim());
}

function aliasMap(value) {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value) || !Object.entries(value).every(([alias, canonical]) => alias.trim() && typeof canonical === 'string' && canonical.trim())) {
    throw new Error(`Cannot load ${COMPANY_FILE}: aliases must map non-empty names to non-empty company names`);
  }
  return Object.fromEntries(Object.entries(value).map(([alias, canonical]) => [alias.trim(), canonical.trim()]));
}

function limitList(value) {
  if (value === undefined || value === null) return [];
  const valid = (item) => typeof item?.company === 'string' && item.company.trim() && Number.isInteger(item.max) && item.max >= 0 && WINDOW.test(item.window ?? '')
    && (item.window !== 'cycle' || !Number.isNaN(Date.parse(item.cycleStart ?? '')));
  if (!Array.isArray(value) || !value.every(valid)) {
    throw new Error(`Cannot load ${COMPANY_FILE}: limits must be a list of { company, max, window: "90d" | "<n>d" | "active" | "cycle", cycleStart (for cycle) } with a whole max >= 0`);
  }
  return value.map((item) => ({ company: item.company.trim(), max: item.max, window: item.window, ...(item.window === 'cycle' ? { cycleStart: item.cycleStart } : {}),
    ...(typeof item.note === 'string' ? { note: item.note } : {}) }));
}

function duplicateCheckBlock(value) {
  if (value === undefined || value === null) return null;
  const fail = (detail) => { throw new Error(`Cannot load ${COMPANY_FILE}: duplicateCheck ${detail}`); };
  if (typeof value !== 'object' || Array.isArray(value)) fail('must be an object');
  const regex = (pattern, field) => {
    if (typeof pattern !== 'string' || !pattern) fail(`${field} must be a non-empty regular expression`);
    try { new RegExp(pattern); } catch (error) { fail(`${field} ${JSON.stringify(pattern)}: ${error.message}`); }
    return pattern;
  };
  const formats = value.jobIdUrlFormats ?? [];
  if (!Array.isArray(formats)) fail('jobIdUrlFormats must be a list');
  const jobIdUrlFormats = formats.map((item, index) => {
    const field = `jobIdUrlFormats[${index}]`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail(`${field} must be an object`);
    const host = typeof item.host === 'string' && item.host.trim() ? item.host.trim().toLowerCase().replace(/^www\./, '') : null;
    const hostSuffix = typeof item.hostSuffix === 'string' && item.hostSuffix.trim() ? item.hostSuffix.trim().toLowerCase() : null;
    if (Boolean(host) === Boolean(hostSuffix)) fail(`${field} needs exactly one of host or hostSuffix`);
    const path = regex(item.path, `${field}.path`);
    if (item.param !== undefined && (typeof item.param !== 'string' || !item.param.trim())) fail(`${field}.param must be a non-empty string`);
    const id = item.id === undefined ? null : regex(item.id, `${field}.id`);
    if (!item.param && !/\((?!\?)/.test(path)) fail(`${field}.path needs a capturing group for the id (or give param)`);
    return { ...(host ? { host } : { hostSuffix }), path, ...(item.param ? { param: item.param.trim() } : {}), ...(id ? { id } : {}) };
  });
  const words = names(value.flagTitleNoiseWords, 'duplicateCheck.flagTitleNoiseWords', COMPANY_FILE);
  const share = (field, fallback) => {
    const number = value[field] ?? fallback;
    if (typeof number !== 'number' || !Number.isFinite(number) || number < 0 || number > 1) fail(`${field} must be a number between 0 and 1`);
    return number;
  };
  const pairs = value.distinctCompanies ?? [];
  if (!Array.isArray(pairs) || !pairs.every((pair) => Array.isArray(pair) && pair.length >= 2 && pair.every((name) => typeof name === 'string' && name.trim()))) {
    fail('distinctCompanies must be a list of lists of at least two company names');
  }
  return { jobIdUrlFormats, flagTitleNoiseWords: words, flagSimilarity: share('flagSimilarity', 0.6), leadFlagSimilarity: share('leadFlagSimilarity', 1),
    distinctCompanies: pairs.map((pair) => pair.map((name) => name.trim())) };
}

export async function loadUserOverrides(profileDir, { sizes = true } = {}) {
  const result = emptyOverrides();
  const exempt = await readOptional(path.join(profileDir, EXEMPT_FILE));
  if (exempt !== null) {
    if (typeof exempt !== 'object' || Array.isArray(exempt)) throw new Error(`Cannot load ${EXEMPT_FILE}: expected an object`);
    result.locationExempt = { brands: names(exempt.brands, 'brands', EXEMPT_FILE), windows: exempt.windows == null ? null : names(exempt.windows, 'windows', EXEMPT_FILE) };
  }
  const company = await readOptional(path.join(profileDir, COMPANY_FILE));
  if (company !== null) {
    if (typeof company !== 'object' || Array.isArray(company)) throw new Error(`Cannot load ${COMPANY_FILE}: expected an object`);
    result.reallowedCompanies = names(company.reallowedCompanies, 'reallowedCompanies', COMPANY_FILE);
    result.liftedSkipReasons = names(company.liftedSkipReasons, 'liftedSkipReasons', COMPANY_FILE);
    result.excludedCompanies = names(company.excludedCompanies, 'excludedCompanies', COMPANY_FILE);
    result.excludedCompanyPatterns = names(company.excludedCompanyPatterns, 'excludedCompanyPatterns', COMPANY_FILE);
    for (const pattern of result.excludedCompanyPatterns) {
      try { new RegExp(pattern, 'i'); } catch (error) { throw new Error(`Cannot load ${COMPANY_FILE}: excludedCompanyPatterns ${JSON.stringify(pattern)}: ${error.message}`, { cause: error }); }
    }
    const caps = company.activeCaps ?? [];
    if (!Array.isArray(caps) || !caps.every((cap) => typeof cap?.company === 'string' && cap.company.trim() && Number.isInteger(cap.max) && cap.max > 0)) {
      throw new Error(`Cannot load ${COMPANY_FILE}: activeCaps must be a list of { company, max } with a positive integer max`);
    }
    result.activeCaps = caps.map((cap) => ({ company: cap.company.trim(), max: cap.max }));
    result.aliases = aliasMap(company.aliases);
    const limits = limitList(company.limits);
    // max 0 is an exclusion, not a limit.
    for (const item of limits.filter((limit) => limit.max === 0)) if (!result.excludedCompanies.includes(item.company)) result.excludedCompanies.push(item.company);
    result.limits = limits.filter((limit) => limit.max > 0);
    result.duplicateCheck = duplicateCheckBlock(company.duplicateCheck);
  }
  if (sizes) {
    const size = await readSizeFile(profileDir);
    // A missing company-size.json is an empty cache with the gate on, so an unknown size is decided, never passed.
    result.companySizes = companySizes({ ...(size ?? {}), aliases: result.aliases });
    for (const name of size?.defenseExcluded ?? []) if (!result.excludedCompanies.includes(name)) result.excludedCompanies.push(name);
  }
  return result;
}

const sameCompany = (list, company, aliases) => (list ?? []).some((name) => companyKey(name, aliases) === companyKey(company, aliases));
export const reallowed = (company, policy = {}) => sameCompany(policy.reallowedCompanies, company, policy.companyAliases);

// The screening policy as delivery and scanning apply it. The input object is not modified.
export function withOverrides(screeningPolicy = {}, overrides) {
  const o = overrides ?? emptyOverrides();
  // Frozen: every company comparison of a scan reads it, and companyKey reuses the alias table of a frozen map unchecked.
  const aliases = Object.freeze({ ...(screeningPolicy.companyAliases ?? {}), ...(o.aliases ?? {}) });
  const kept = (list) => (list ?? []).filter((company) => !sameCompany(o.reallowedCompanies, company, aliases));
  return { ...screeningPolicy,
    userExcludedCompanies: [...kept(screeningPolicy.userExcludedCompanies), ...kept(o.excludedCompanies)],
    overrideExcludedCompanies: kept(o.excludedCompanies), overrideExcludedPatterns: o.excludedCompanyPatterns ?? [],
    reallowedCompanies: o.reallowedCompanies ?? [], activeCaps: o.activeCaps ?? [], liftedSkipReasons: o.liftedSkipReasons ?? [],
    companyAliases: aliases, limits: o.limits ?? [], companySizes: o.companySizes ?? null,
    // Identity options for every posting-identity call (src/funnel/identity.mjs): aliases plus verified job-id URL formats.
    duplicateCheck: o.duplicateCheck ?? null, identityOptions: { companyAliases: aliases, jobIdFormats: o.duplicateCheck?.jobIdUrlFormats ?? [] } };
}

// The user's alias map (company-overrides.json aliases) applies here too, joined with the caller's aliases as withOverrides joins them.
export function locationExempt(company, overrides, aliases = {}) {
  return Boolean(company) && sameCompany(overrides?.locationExempt?.brands, company, { ...(aliases ?? {}), ...(overrides?.aliases ?? {}) });
}

// A place is in the US when it names a US state or the US, or ends in a US state
// code ("Atlanta, GA"); any other country, or no state or country, is not.
// Boards also write a German city with the country code ", DE", which reads like
// Delaware; these cities are taken as Germany.
const GERMAN_CITIES = new Set(['dusseldorf', 'duesseldorf', 'herzogenaurach', 'munich', 'munchen', 'muenchen', 'berlin', 'hamburg',
  'frankfurt', 'frankfurt am main', 'cologne', 'koln', 'koeln', 'stuttgart']);
const cityKey = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

export function usPlace(place) {
  const value = String(place ?? '');
  const german = /^\s*([^,]+?)\s*,\s*DE\s*$/i.exec(value);
  if (german && GERMAN_CITIES.has(cityKey(german[1]))) return false;
  const country = countryOf(value);
  if (country) return country === 'US';
  const code = /,\s*([A-Z]{2})\b/.exec(value)?.[1];
  return Boolean(code && US_CODES.has(code));
}

// Whether a location-exempt brand's exemption covers this work window (the same rule exemptVerdict uses).
export function locationExemptInWindow(company, window, { policy, overrides, aliases = {} }) {
  return locationExempt(company, overrides, aliases) && exemptWindow(window, policy, overrides);
}

function exemptWindow(window, policy, overrides) {
  const listed = overrides?.locationExempt?.windows;
  if (listed) return listed.includes(window.id);
  const inPerson = (policy.areas?.keys ?? []).filter((key) => key !== 'us_remote');
  return inPerson.length > 0 && inPerson.every((key) => window.areas?.includes(key));
}

// `review rejudge --code outside_area --exempt-term` (audit 2026-11-17): a settled outside_area rejection of a
// location-exempt brand whose stored rejection evidence has no work term and at least one US office. Before the fix
// such a posting kept outside_area; a fresh judgment now asks the forced model decision about its term.
export function exemptTermRejection(row, { overrides, aliases = {} } = {}) {
  if (row?.code !== 'outside_area' || !locationExempt(row.company, overrides, aliases)) return false;
  let evidence;
  try { evidence = JSON.parse(row.evidence_json ?? '{}')?.evidence; } catch { return false; }
  const area = (Array.isArray(evidence) ? evidence : []).filter((item) => item?.code === 'outside_area');
  return area.length > 0 && area.every((item) => item.term == null)
    && area.some((item) => (item.offices ?? []).some((office) => usPlace(office?.place)));
}

// Jev split: a rejection on place alone (no other dimension below its reject threshold).
export function jevPlaceOnly(probabilities, thresholds) {
  const reject = thresholds?.reject ?? {};
  return Number.isFinite(probabilities?.place) && probabilities.place < reject.place
    && Object.entries(reject).every(([dimension, value]) => dimension === 'place' || probabilities[dimension] >= value);
}

// Replays the deterministic decision with an exempt brand's US offices counted as
// in area. The replay stands only when it is eligible, or at the primary tier when
// it escalates to the escalation tier. Anything else (a non-US office, a window
// outside the exemption, any other failed rule or open question) keeps the
// original outside_area rejection, so the exemption never raises a user question.
export function exemptVerdict({ verdict, company, overrides, aliases, snapshotText, judgment, facts, policy, tier, firstSeen, jobType }) {
  if (verdict?.code !== 'outside_area' || !(verdict.decision === 'not_eligible' || verdict.primaryRejection)) return verdict;
  if (!locationExempt(company, overrides, aliases) || !judgment || typeof judgment !== 'object') return verdict;
  const windows = (policy.windows ?? []).filter((window) => exemptWindow(window, policy, overrides));
  if (!windows.length) return verdict;
  const allowedStates = policy.areas?.allowedStates ?? [];
  const exemptPolicy = { ...policy,
    areas: { ...policy.areas, keys: [...(policy.areas?.keys ?? []), EXEMPT_AREA], allowedStates: allowedStates.length ? [...new Set([...allowedStates, ...US_CODES])] : allowedStates },
    windows: (policy.windows ?? []).map((window) => windows.includes(window) ? { ...window, areas: [...(window.areas ?? []), EXEMPT_AREA] } : window) };
  const relabel = (office) => {
    if (!office || !usPlace(office.place)) return office;
    const code = /,\s*([A-Z]{2})\b/.exec(office.place ?? '')?.[1];
    const outside = office.area === 'outside' || office.area === 'unknown' || (US_CODES.has(code) && allowedStates.length > 0 && !allowedStates.includes(code));
    return outside ? { ...office, area: EXEMPT_AREA } : office;
  };
  const exemptJudgment = { ...judgment, alternatives: (judgment.alternatives ?? []).map((alternative) => ({ ...alternative, offices: (alternative.offices ?? []).map(relabel) })) };
  const replay = decide({ snapshotText, judgment: exemptJudgment, facts, policy: exemptPolicy, tier, firstSeen, jobType });
  const flagged = (value) => ({ ...value, flags: [...new Set([...(value.flags ?? []), 'location_exempt'])] });
  // Audit 2026-11-17: with the exemption only the work term is open (the posting states none). The exemption covers
  // the exempt windows only (summer under the user's rules), so the term is not assumed: the question goes to the
  // forced model decision, and names the exemption, which the judge's prompt does not carry.
  if (replay.decision === 'unclear' && replay.code === 'term_or_area' && !replay.escalate) {
    const offices = [...new Set(exemptJudgment.alternatives.flatMap((alternative) => alternative.offices)
      .filter((office) => office?.area === EXEMPT_AREA).map((office) => office.place))];
    if (offices.length) return flagged({ ...replay, question: exemptQuestion(company, windows, offices) });
  }
  if (replay.decision !== 'eligible' && !(tier === 'primary' && replay.escalate)) return verdict;
  return flagged(replay);
}

function exemptQuestion(company, windows, offices) {
  const named = windows.map((window) => [(window.termKinds ?? []).join('/') || window.id, window.year].filter((part) => part != null).join(' ')).join(' or ');
  return `${company} is on your location-exempt list: a ${named} role at any US office is acceptable; any other work term keeps the normal areas. `
    + `The posting does not state its work term. Decide eligible only if this is a ${named} role at ${offices.join('; ')}.`;
}
