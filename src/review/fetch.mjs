import { executeCareerOpsProcess } from '../integrations/careerops-process.mjs';
import { providerRequisition } from '../funnel/identity.mjs';
import { titleSimilarity, titleContainment } from '../scan/dedupe.mjs';

export function commandFetcher({ argv, timeoutMs, maxBytes = 2_000_000, runImpl }) {
  if (!Array.isArray(argv) || !argv.length || !Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('Fetcher requires argv and a positive timeoutMs');
  return { async fetch(request) {
    const controller = new AbortController();
    let failure;
    const timer = setTimeout(() => { failure = 'timeout'; controller.abort(); }, timeoutMs);
    const execute = runImpl ?? executeCareerOpsProcess;
    try {
      const execution = Promise.resolve().then(() => execute({ command: argv[0], args: argv.slice(1), argv, stdin: JSON.stringify(request), signal: controller.signal, timeoutMs, maxBytes, label: 'fetch command' }));
      let result;
      if (runImpl) result = await Promise.race([execution, new Promise((resolve) => controller.signal.addEventListener('abort', () => resolve(null), { once: true }))]);
      else result = await execution;
      if (failure) return { ok: false, error: failure };
      if (Buffer.byteLength(result.stdout ?? '') > maxBytes) return { ok: false, error: 'too_large' };
      if ((result.exitCode ?? 0) !== 0) return { ok: false, error: `fetch command exited ${result.exitCode}` };
      return JSON.parse(result.stdout);
    } catch (error) { return { ok: false, error: error.code === 'PROCESS_TOO_LARGE' ? 'too_large' : failure ?? error.message }; }
    finally { clearTimeout(timer); }
  } };
}

const plainText = (html) => String(html ?? '').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
  .replace(/<\/(?:p|div|h[1-6]|li|section)>|<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '').replace(/&(?:nbsp|amp|lt|gt|quot|#39);/g, (v) => ({ '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" })[v]).trim();

export function builtinFetcher({ fetchImpl = globalThis.fetch, timeoutMs = 30000 } = {}) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('Fetcher timeoutMs must be positive');
  return { async fetch(request) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const read = async (url) => {
      const response = await fetchImpl(url, { signal: controller.signal });
      let text = ''; let bytes = 0;
      if (response.body?.getReader) {
        const reader = response.body.getReader(); const decoder = new TextDecoder();
        for (;;) {
          const { value, done } = await reader.read(); if (done) break;
          bytes += value.byteLength;
          if (bytes > 2_000_000) { await reader.cancel(); throw new Error('too_large'); }
          text += decoder.decode(value, { stream: true });
        }
        text += decoder.decode();
      } else { text = await response.text(); if (Buffer.byteLength(text) > 2_000_000) throw new Error('too_large'); }
      return { response, text };
    };
    try {
      const req = providerRequisition(request.url);
      let api;
      if (req?.provider === 'greenhouse') api = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(req.tenant)}/jobs/${req.id}`;
      if (req?.provider === 'lever') api = `https://api.lever.co/v0/postings/${encodeURIComponent(req.tenant)}/${req.id}`;
      if (req?.provider === 'ashby') api = `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(req.tenant)}`;
      // SmartRecruiters posts one requisition per office as separate postings; refNumber and jobId name the requisition.
      if (req?.provider === 'smartrecruiters') {
        const { response, text } = await read(`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(req.tenant)}/postings/${req.id}`);
        if (response.ok) {
          const data = JSON.parse(text);
          const sections = data.jobAd?.sections ?? {};
          const place = [data.location?.city, data.location?.region].filter(Boolean).join(', ');
          return { ok: true, httpStatus: 200, finalUrl: request.url, method: 'ats_api', title: data.name, company: data.company?.name ?? request.known?.company,
            requisitionId: String(data.id ?? req.id), employerIds: [data.refNumber, data.jobId].filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim()),
            locations: place ? [place] : [], offices: [], remote: data.location?.remote ?? null, workplaceType: null, employmentType: data.typeOfEmployment?.label ?? null,
            text: ['companyDescription', 'jobDescription', 'qualifications', 'additionalInformation'].map((key) => sections[key]?.text).filter(Boolean).map(plainText).join('\n\n'),
            jsonLd: null, closedWording: null };
        }
      }
      if (api) {
        const { response, text } = await read(api);
        if (response.ok) {
          let data = JSON.parse(text);
          if (req.provider === 'ashby') data = data.jobs?.find((job) => job.id === req.id);
          if (data) {
            const offices = data.offices ?? data.categories?.allLocations ?? data.secondaryLocations ?? [];
            const location = data.location?.name ?? data.location ?? data.categories?.location;
            return { ok: true, httpStatus: 200, finalUrl: request.url, method: 'ats_api', title: data.title ?? data.text,
              company: request.known?.company, requisitionId: String(data.id ?? req.id), locations: [location, ...offices.map((o) => o.name ?? o)].filter(Boolean), offices,
              remote: data.isRemote ?? null, workplaceType: data.workplaceType ?? null, employmentType: data.employmentType ?? data.categories?.commitment,
              text: req.provider === 'lever' ? [data.descriptionPlain || data.description,
                ...(data.lists ?? []).flatMap((list) => [list.text, list.content]), data.additionalPlain || data.additional]
                .filter(Boolean).map(plainText).join('\n\n')
                : plainText(data.content ?? data.descriptionHtml ?? data.descriptionPlain ?? data.description ?? ''), jsonLd: null, closedWording: null };
          }
        }
      }
      const { response, text } = await read(request.url);
      const employerIds = await eightfoldIds(request.url, read);
      let job;
      const visit = (value) => {
        if (Array.isArray(value)) return value.map(visit).find(Boolean);
        if (value && typeof value === 'object') return [value['@type']].flat().includes('JobPosting') ? value : visit(value['@graph']);
        return null;
      };
      for (const match of text.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
        try { job ??= visit(JSON.parse(match[1])); } catch { /* malformed JSON-LD falls back to page text */ }
      }
      return { ok: response.ok, httpStatus: response.status, finalUrl: response.url || request.url, method: job ? 'jsonld' : 'html',
        title: job?.title ?? plainText(/<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(text)?.[1] ?? ''),
        company: job?.hiringOrganization?.name, requisitionId: job?.identifier?.value ?? null,
        locations: [job?.jobLocation].flat().filter(Boolean), offices: [], remote: job?.jobLocationType ?? null,
        employmentType: job?.employmentType, text: plainText(job?.description ?? text), jsonLd: job ?? null,
        closedWording: closedPageWording(plainText(text)), ...(employerIds.length ? { employerIds } : {}) };
    } catch (error) { return { ok: false, error: controller.signal.aborted ? 'timeout' : error.message }; }
    finally { clearTimeout(timer); }
  } };
}

// Eightfold careers sites (<tenant>.eightfold.ai, or an employer domain such as careers.example.com) link a job as
// /careers/job/<pid>; the employer's own job id (display_job_id, ats_job_id) is only in the apply API. A failed or
// non-Eightfold answer gives no ids and changes nothing else.
async function eightfoldIds(value, read) {
  let url;
  try { url = new URL(value); } catch { return []; }
  const pid = /^\/careers\/job\/(\d{6,})\/?$/.exec(url.pathname)?.[1];
  if (!pid) return [];
  const host = url.hostname.toLowerCase();
  const domain = url.searchParams.get('domain') ?? (host.endsWith('.eightfold.ai') ? `${host.split('.')[0]}.com` : host.replace(/^(?:careers|jobs|www)\./, ''));
  try {
    const { response, text } = await read(`${url.origin}/api/apply/v2/jobs/${pid}?domain=${encodeURIComponent(domain)}`);
    if (!response.ok) return [];
    const data = JSON.parse(text);
    if (String(data?.id) !== pid) return [];
    return [...new Set([data.display_job_id, data.ats_job_id].filter((id) => id != null && String(id).trim()).map((id) => String(id).trim()))];
  } catch { return []; }
}

// Wording of an employer page that no longer shows the posting. A wrong closure drops a live posting with no
// model call, and a miss only reaches the judge, so this stays narrow. A notice names the page and counts anywhere.
// A status can describe something else ("this role is closed to remote work"), so it counts only as a whole sentence.
const TARGET = '(?:position|job|posting|opening|role|requisition)';
const PAGE_NOTICE = [
  "no longer accepting applications",
  `${TARGET} (?:is|has been) no longer (?:available|open|active)`,
  "page you(?: are|['’]re) looking for (?:does not|doesn['’]t|cannot|can['’]t|could not|couldn['’]t|no longer)",
  "page not found",
  "job (?:posting )?not found",
];
const STATUS = [
  `(?:(?:this|the) )?${TARGET} (?:has been|is|was) (?:filled|closed|removed)`,
  `(?:(?:this|the) )?${TARGET} has expired`,
  "job not available",
  "this job is unavailable(?: at the moment)?",
];
const CLOSED_PAGE = new RegExp([...PAGE_NOTICE, ...STATUS].join('|'), 'gi');
const NOTICE = new RegExp(`^(?:${PAGE_NOTICE.join('|')})$`, 'i');
const LIVE_CONDITION = /\b(?:until|once|when|where|after|before|if|which)\b/i;
export function closedPageWording(text) {
  const value = String(text ?? '');
  for (const match of value.matchAll(CLOSED_PAGE)) {
    const lead = value.slice(0, match.index).split(/[.!?\n]/).at(-1).trim();
    if (LIVE_CONDITION.test(lead)) continue;
    if (NOTICE.test(match[0])) return match[0];
    if (!lead && /^\s*(?:[.!?\n]|$)/.test(value.slice(match.index + match[0].length))) return match[0];
  }
  return null;
}
// A page this short with no requirements section shows no posting (the fetcher sends it to a browser read).
export const isStubText = (text) => String(text ?? '').length < 600 && !/requirements|qualifications|required skills|minimum education/i.test(String(text ?? ''));
// A browser-read page: a person already opened it, so only a page with no job content at all is refused.
export const hasNoPostingBody = (text) => isStubText(text) && !/responsibilit|experience|students?\b|degree|skills|duties|authorized to work|what you['’]ll do|enrolled|proficien|analy[sz]e|\bbuild|\bdevelop|apply (?:below|now|here)/i.test(String(text ?? ''));

export function politeFetcher(inner, { perHost = 1, minGapMs = 1000, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), clock = Date.now } = {}) {
  if (!Number.isInteger(perHost) || perHost < 1 || minGapMs < 0) throw new Error('Invalid host fetch limits');
  const hosts = new Map();
  return { async fetch(request) {
    const host = new URL(request.url).host;
    const state = hosts.get(host) ?? { queue: Promise.resolve(), active: 0, waiters: [], nextStart: -Infinity };
    hosts.set(host, state);
    const before = state.queue;
    let release;
    state.queue = new Promise((resolve) => { release = resolve; });
    await before;
    if (state.active >= perHost) await new Promise((resolve) => state.waiters.push(resolve));
    const gap = state.nextStart - clock(); if (gap > 0) await sleep(gap);
    state.active += 1; state.nextStart = clock() + minGapMs; release();
    try { return await inner.fetch(request); }
    finally { state.active -= 1; state.waiters.shift()?.(); }
  } };
}

const normalize = (text) => String(text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const decode = (value) => { try { return decodeURIComponent(value); } catch { return value; } };
const containsId = (value, id) => {
  const escaped = String(id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?=$|[^a-z0-9])`, 'i').test(value);
};
export function validateSnapshot(posting, result) {
  const fail = (reason) => ({ identityOk: false, reason });
  if ([404, 410].includes(result.httpStatus)) return fail('not_found');
  if (!result.ok) return fail(result.error ?? 'fetch_failed');
  const url = posting.url ?? posting.canonical_url;
  let requested, final, retainedIdAndTitle;
  try {
    const parse = (value) => new URL(/^https?:/.test(value) ? value : `https://${value}`);
    requested = parse(url); final = parse(result.finalUrl ?? url);
    const jobId = providerRequisition(requested.href)?.id
      ?? decode(requested.pathname).split('/').findLast((part) => /^[a-z0-9_-]{5,}$/i.test(part) && /\d/.test(part));
    retainedIdAndTitle = Boolean(jobId && String(jobId).length >= 5 && /\d/.test(jobId)
      && containsId(decode(final.pathname), jobId)
      && (titleSimilarity(posting.title, result.title) >= 0.4 || titleContainment(posting.title, result.title) >= 0.6));
    const host = (parsed) => /(^|\.)greenhouse\.io$/.test(parsed.hostname) ? 'greenhouse.io' : parsed.hostname.replace(/^www\./, '');
    if (host(requested) !== host(final) && !retainedIdAndTitle) return fail('host_mismatch');
  } catch { return fail('host_mismatch'); }
  const text = String(result.text ?? '');
  const hasPostingSection = /^\s*(?:(?:required|minimum|preferred|basic|key|job)\s+)?(?:requirements|qualifications|responsibilities|required skills|minimum education)\b/im.test(text);
  if (/\b(?:please sign in to continue|verify (?:that )?you are human|captcha|access denied|enable javascript and cookies)\b/i.test(text)
    || (/\bsearch results\b/i.test(text) && !hasPostingSection)) return fail('challenge');
  const req = posting.requisition ?? posting.requisitionId ?? providerRequisition(requested.href)?.id;
  const fetchedReq = result.requisitionId;
  const workday = /(^|\.)(?:myworkdayjobs|myworkdaysite)\.com$/.test(requested.hostname);
  const reqKey = (id) => workday ? String(id).toUpperCase().replace(/[^A-Z0-9]/g, '') : String(id);
  if (req && fetchedReq) {
    const left = reqKey(req), right = reqKey(fetchedReq);
    const suffixMatch = workday && (left.endsWith(right) || right.endsWith(left))
      && Math.min(left.replace(/\D/g, '').length, right.replace(/\D/g, '').length) >= 4;
    if (left !== right && !suffixMatch
      && !(workday && reqKey(String(req).replace(/-\d+$/, '')) === right)) return fail('req_conflict');
  }
  const keyedApi = !req && result.method === 'ats_api' && result.finalUrl === url;
  const reqInUrl = fetchedReq && containsId(decode(`${requested.pathname}${requested.search}`), fetchedReq);
  if (!(req && fetchedReq) && !keyedApi && !reqInUrl && !retainedIdAndTitle
    && normalize(posting.title) !== normalize(result.title)) return fail('wrong_posting');
  const hasJob = result.jsonLd && ([result.jsonLd['@type']].flat().includes('JobPosting') || result.jsonLd.title);
  if (!hasJob && isStubText(text)) return fail('too_short');
  return { identityOk: true, reason: null };
}
