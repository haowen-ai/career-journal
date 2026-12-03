#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EMAIL_PATTERN, PHONE_PATTERN, HOME_PATH_PATTERN, FILE_EXTENSION_TLDS } from '../src/runtime/redact.mjs';

const execFileAsync = promisify(execFile);

async function readable(file) {
  try { return (await stat(file)).isFile(); } catch { return false; }
}

async function candidateFiles(root) {
  const { stdout } = await execFileAsync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root });
  const candidates = stdout.split('\n').filter(Boolean);
  const states = await Promise.all(candidates.map(async (file) => [file, await readable(path.join(root, file))]));
  return states.filter(([, exists]) => exists).map(([file]) => file);
}

// Personal data never belongs in the repository. Examples use example domains, the
// 555-01xx phone range, and placeholder home-directory names; anything else fails.
export const PERSONAL_DATA_ALLOWLIST = Object.freeze({
  // Example and placeholder domains (subdomains included), plus GitHub's public no-reply addresses.
  emailDomains: Object.freeze(['example.com', 'example.org', 'example.net', 'example.edu', 'school.edu', 'your-domain.edu', 'users.noreply.github.com']),
  // Top-level domains reserved for testing and documentation (RFC 2606, RFC 6761).
  reservedTopLevelDomains: Object.freeze(['test', 'example', 'invalid', 'localhost']),
  // Synthetic addresses the mailbox tests use on ordinary domains. Listed one by one so that
  // any other address on these domains still fails.
  emailAddresses: Object.freeze(['personal@candidate.dev', 'school@candidate.edu', 'recruiter@company.com']),
  // Placeholder account names in test paths, and shared system folders that belong to no one.
  homeDirectoryNames: Object.freeze(['candidate', 'example', 'Shared', 'Public', 'Default']),
});


function lineAt(text, index) {
  let line = 1;
  for (let position = text.indexOf('\n'); position !== -1 && position < index; position = text.indexOf('\n', position + 1)) line += 1;
  return line;
}

function allowedEmail(address, domain, topLevel) {
  const lower = address.toLowerCase();
  const host = domain.toLowerCase();
  return PERSONAL_DATA_ALLOWLIST.emailAddresses.includes(lower)
    || PERSONAL_DATA_ALLOWLIST.reservedTopLevelDomains.includes(topLevel.toLowerCase())
    || PERSONAL_DATA_ALLOWLIST.emailDomains.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

function allowedPhone(match) {
  const digits = match.replace(/\D/g, '');
  return digits.slice(-7, -4) === '555' && /^01\d\d$/.test(digits.slice(-4));
}

// Shows enough to find the value without repeating it in release logs.
function masked(kind, value) {
  if (kind === 'email') {
    const [local, domain] = value.split('@');
    return `${local[0]}***@${domain}`;
  }
  if (kind === 'phone') return `***${value.replace(/\D/g, '').slice(-2)}`;
  return value.replace(/([\\/]+)([A-Za-z0-9])[A-Za-z0-9._-]*$/, '$1$2***');
}

export function findPersonalData(text) {
  const findings = [];
  const add = (kind, value, index) => findings.push({ kind, value, line: lineAt(text, index), masked: masked(kind, value) });
  for (const match of text.matchAll(EMAIL_PATTERN)) {
    const [address, domain, topLevel] = match;
    if (FILE_EXTENSION_TLDS.has(topLevel.toLowerCase()) || allowedEmail(address, domain, topLevel)) continue;
    add('email', address, match.index);
  }
  for (const match of text.matchAll(PHONE_PATTERN)) if (!allowedPhone(match[0])) add('phone', match[0], match.index);
  for (const match of text.matchAll(HOME_PATH_PATTERN)) {
    if (PERSONAL_DATA_ALLOWLIST.homeDirectoryNames.some((name) => name.toLowerCase() === match[1].toLowerCase())) continue;
    add('home-path', match[0], match.index);
  }
  return findings.sort((left, right) => left.line - right.line);
}

// Owner-specific terms (names, handles, schools, employers ...) never live in the repository. A
// maintainer may keep them in a private newline-separated file outside the repository and point
// CAREER_JOURNAL_PRIVATE_TERMS at it; blank lines and lines starting with # are ignored. Returns
// null when no file is configured or the file is missing, so public checkouts skip the check.
export async function loadPrivateTerms(file = process.env.CAREER_JOURNAL_PRIVATE_TERMS) {
  if (!file) return null;
  let content;
  try { content = await readFile(file, 'utf8'); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  return content.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
}

// Case-insensitive plain substring matches. Findings carry an index into the term list, never
// the term itself, so release logs do not repeat private values.
export function findPrivateTerms(text, terms) {
  const lower = text.toLowerCase();
  const findings = [];
  terms.forEach((term, termIndex) => {
    const needle = term.toLowerCase();
    for (let index = lower.indexOf(needle); index !== -1; index = lower.indexOf(needle, index + needle.length)) {
      findings.push({ kind: 'private-term', termIndex, line: lineAt(text, index), masked: `term #${termIndex + 1}` });
    }
  });
  return findings.sort((left, right) => left.line - right.line);
}

export async function privateTermFindings(root, terms, files) {
  const findings = [];
  if (!terms?.length) return findings;
  for (const file of files ?? await candidateFiles(root)) {
    const content = await readFile(path.join(root, file));
    if (content.includes(0)) continue;
    for (const finding of findPrivateTerms(content.toString('utf8'), terms)) findings.push({ file, ...finding });
  }
  return findings;
}

// Every tracked or unignored text file; binary files (any NUL byte) are skipped.
export async function personalDataFindings(root, files) {
  const findings = [];
  for (const file of files ?? await candidateFiles(root)) {
    const content = await readFile(path.join(root, file));
    if (content.includes(0)) continue;
    for (const finding of findPersonalData(content.toString('utf8'))) findings.push({ file, ...finding });
  }
  return findings;
}

export async function checkRelease(root) {
  const checks = [];
  const errors = [];
  const check = (id, ok, detail) => {
    checks.push({ id, ok, detail });
    if (!ok) errors.push(`${id}: ${detail}`);
  };
  const read = (file) => readFile(path.join(root, file), 'utf8');

  let version = '';
  let packageJson = {};
  let changelog = '';
  try {
    // package.json is the single source of the version; the lockfile and the changelog must agree.
    let lockfile;
    [packageJson, lockfile, changelog] = await Promise.all([
      read('package.json').then(JSON.parse),
      read('package-lock.json').then(JSON.parse),
      read('docs/releases/CHANGELOG.md'),
    ]);
    version = packageJson.version ?? '';
    const lockVersion = lockfile.packages?.['']?.version;
    check('version-consistency', Boolean(version) && lockfile.version === version && lockVersion === version && changelog.includes(`## [${version}]`), `package.json ${version} / package-lock.json ${lockfile.version}`);
  } catch (error) { check('version-consistency', false, error.message); }

  try {
    const [englishReadme, chineseReadme, skill, agentInstructions] = await Promise.all([
      read('README.md'),
      read('README.zh-CN.md'),
      read('.agents/skills/career-journal/SKILL.md'),
      read('AGENTS.md'),
    ]);
    const repositoryUrl = packageJson.repository?.url;
    const identityOk = packageJson.name === '@haowen-ai/career-journal'
      && packageJson.bin?.['career-journal'] === 'bin/career-journal.mjs'
      && Object.keys(packageJson.bin ?? {}).join() === 'career-journal'
      && repositoryUrl === 'https://github.com/haowen-ai/career-journal.git'
      && /^name: career-journal$/m.test(skill)
      && /https:\/\/github\.com\/haowen-ai\/career-journal/.test(englishReadme)
      && /https:\/\/github\.com\/haowen-ai\/career-journal/.test(chineseReadme)
      && /\.agents\/skills\/career-journal\/SKILL\.md/.test(agentInstructions)
      && !/git clone [^\n]*job-search-ops/.test(englishReadme)
      && !/git clone [^\n]*job-search-ops/.test(chineseReadme);
    check('product-identity', identityOk, 'CAREER JOURNAL package, repository, primary CLI, Skill, and onboarding');
  } catch (error) { check('product-identity', false, error.message); }

  try {
    const notices = await read('docs/legal/THIRD_PARTY_NOTICES.md');
    check('attribution', /career-ops-hq\/career-ops/.test(notices) && /Santiago Fernández de Valderrama/.test(notices) && /typesafe-ai\/skills/.test(notices) && /TypeSafe AI/.test(notices) && /tabler\/tabler-icons/.test(notices) && /anthropic-sdk-typescript/.test(notices) && /haowen-ai\/career-ops/.test(notices), 'CareerOps (and fork), TypeSafe, Tabler, and Anthropic SDK attribution');
  } catch (error) { check('attribution', false, error.message); }

  const licenseFiles = ['LICENSE', 'docs/legal/licenses/career-ops-MIT.txt', 'docs/legal/licenses/typesafe-ai-skills-MIT.txt', 'docs/legal/licenses/tabler-icons-MIT.txt'];
  const licenses = await Promise.all(licenseFiles.map(async (file) => (await readable(path.join(root, file))) && /MIT License/.test(await read(file))));
  const apache = await readable(path.join(root, 'docs/legal/licenses/anthropic-sdk-typescript-Apache-2.0.txt')) && /Apache License/.test(await read('docs/legal/licenses/anthropic-sdk-typescript-Apache-2.0.txt'));
  check('licenses', licenses.every(Boolean) && apache, [...licenseFiles, 'docs/legal/licenses/anthropic-sdk-typescript-Apache-2.0.txt'].join(', '));
  check('changelog', /### Added/.test(changelog) && /### Changed/.test(changelog) && /### Fixed/.test(changelog) && /### Security/.test(changelog), 'required changelog sections');

  try {
    const [englishReadme, chineseReadme, englishGuide, chineseGuide, chineseNotices, chineseBridge, englishResumeRules, chineseResumeRules, chineseChangelog, bugTemplate, dogfoodTemplate, pullRequestTemplate] = await Promise.all([
      read('README.md'),
      read('README.zh-CN.md'),
      read('docs/getting-started.md'),
      read('docs/getting-started.zh-CN.md'),
      read('docs/legal/THIRD_PARTY_NOTICES.zh-CN.md'),
      read('docs/integrations/careerops-bridge.zh-CN.md'),
      read('config/material-rules/us-resume-default.md'),
      read('config/material-rules/us-resume-default.zh-CN.md'),
      read('docs/releases/CHANGELOG.zh-CN.md'),
      read('.github/ISSUE_TEMPLATE/bug.yml'),
      read('.github/ISSUE_TEMPLATE/dogfood.yml'),
      read('.github/pull_request_template.md'),
    ]);
    const bilingual = /\[简体中文\]\(README\.zh-CN\.md\)/.test(englishReadme)
      && /\[English\]\(README\.md\)/.test(chineseReadme)
      && /\[简体中文\]\(getting-started\.zh-CN\.md\)/.test(englishGuide)
      && /\[English\]\(getting-started\.md\)/.test(chineseGuide)
      && /## 一句话安装/.test(chineseGuide)
      && /## 每日自动化/.test(chineseGuide)
      && /## 数据与隐私/.test(chineseGuide)
      && /career-ops-hq\/career-ops/.test(chineseNotices)
      && /tabler\/tabler-icons/.test(chineseNotices)
      && /CareerOps JSON 桥接契约/.test(chineseBridge)
      && /\[简体中文\]\(us-resume-default\.zh-CN\.md\)/.test(englishResumeRules)
      && /\[English\]\(us-resume-default\.md\)/.test(chineseResumeRules)
      && chineseChangelog.includes(`## [${version}]`)
      && /缺陷报告/.test(bugTemplate)
      && /全新克隆/.test(dogfoodTemplate)
      && /问题与最终行为/.test(pullRequestTemplate);
    check('bilingual-docs', bilingual, 'English and Simplified Chinese onboarding, changelog, notices, integration docs, resume rules, and contribution templates');
    const productReadme = englishReadme.indexOf('## One-line setup') > 0
      && englishReadme.indexOf('## Product preview') > englishReadme.indexOf('## One-line setup')
      && englishReadme.indexOf('## What it does') > englishReadme.indexOf('## Product preview')
      && chineseReadme.indexOf('## 一句话安装') > 0
      && chineseReadme.indexOf('## 产品界面') > chineseReadme.indexOf('## 一句话安装')
      && chineseReadme.indexOf('## 它能做什么') > chineseReadme.indexOf('## 产品界面')
      && /docs\/assets\/dashboard-preview\.en\.png/.test(englishReadme)
      && /docs\/assets\/dashboard-preview\.zh-CN\.png/.test(chineseReadme)
      && /Codex, Claude Code/.test(englishReadme)
      && /Codex、Claude Code/.test(chineseReadme)
      && /http:\/\/career-journal\.localhost:<port>/.test(englishReadme)
      && /http:\/\/career-journal\.localhost:<port>/.test(chineseReadme);
    const screenshotChecks = await Promise.all(['en', 'zh-CN'].map(async (locale) => {
      const dashboardPreview = await readFile(path.join(root, `docs/assets/dashboard-preview.${locale}.png`));
      const previewManifest = JSON.parse(await read(`docs/assets/dashboard-preview.${locale}.json`));
      return dashboardPreview.length > 10_000
        && dashboardPreview.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
        && createHash('sha256').update(dashboardPreview).digest('hex') === previewManifest.sha256
        && previewManifest.locale === locale
        && previewManifest.fixture === 'synthetic-big-company-demo'
        && previewManifest.companies.includes('Apple · Demo')
        && previewManifest.companies.includes('Google · Demo');
    }));
    const screenshotOk = screenshotChecks.every(Boolean);
    check('product-readme', productReadme && screenshotOk, 'product explanation, real browser preview, workflows, and installation order in both languages');
  } catch (error) { check('bilingual-docs', false, error.message); }

  try {
    const [englishSkill, chineseSkill, chinesePrd, englishPrd] = await Promise.all([
      read('.agents/skills/career-journal/SKILL.md'),
      read('.agents/skills/career-journal/SKILL.zh-CN.md'),
      read('docs/superpowers/specs/2026-09-19-job-search-ops-prd-design.md'),
      read('docs/superpowers/specs/2026-09-19-job-search-ops-prd-design.en.md'),
    ]);
    const paired = /\[简体中文\]\(SKILL\.zh-CN\.md\)/.test(englishSkill)
      && /\[English\]\(SKILL\.md\)/.test(chineseSkill)
      && /\[English\]\(2026-09-19-job-search-ops-prd-design\.en\.md\)/.test(chinesePrd)
      && /\[简体中文\]\(2026-09-19-job-search-ops-prd-design\.md\)/.test(englishPrd);
    const contractPatterns = [
      /IMAPS/i,
      /(?:mailbox|email|邮箱)[^\n]*(?:required|must|必须|不得)|(?:required|must|必须|不得)[^\n]*(?:mailbox|email|邮箱)/i,
      /careerops-materials/i,
      /career-ops-hq\/career-ops|Santiago Fernández de Valderrama/i,
      /Jev[^\n]*(?:primary semantic|主要语义)/i,
      /manual review|人工复核/i,
      /generic LLM|structured LLM|通用大模型|大语言模型/i,
      /Jev[^\n]*(?:generic LLM|structured LLM|通用大模型|大语言模型)|(?:generic LLM|structured LLM|通用大模型|大语言模型)[^\n]*Jev/i,
      /mail-sync[^\n]*20:00|20:00[^\n]*mail-sync/i,
      /deadline-review[^\n]*20:15|20:15[^\n]*deadline-review/i,
      /(?:two|required|两个|两项)[^\n]*(?:mail-sync|任务)/i,
      /(?:backup|备份)[^\n]*(?:optional|on-demand|可选|按需)/i,
      /IANA/i,
      /Semantic Versioning|SemVer|语义化版本/i,
      /Git tag/i,
      /GitHub Release/i,
      /CHANGELOG/i,
      /fresh[- ]clone/i,
    ];
    const complete = [englishSkill, chineseSkill, chinesePrd, englishPrd]
      .every((text) => contractPatterns.every((pattern) => pattern.test(text)));
    check('bilingual-core-contracts', paired && complete, 'paired Skill and PRD languages preserve mailbox, automation, CareerOps, Jev, timezone, and release contracts');
  } catch (error) { check('bilingual-core-contracts', false, error.message); }

  try {
    const applyRoot = '.agents/skills/career-journal-apply';
    const pairs = [
      ['SKILL.md', 'SKILL.zh-CN.md'],
      ['references/ats-tips.md', 'references/ats-tips.zh-CN.md'],
      ['references/fill-brief.md', 'references/fill-brief.zh-CN.md'],
    ];
    const missing = [];
    for (const file of pairs.flat()) if (!(await readable(path.join(root, applyRoot, file)))) missing.push(`${applyRoot}/${file}`);
    if (missing.length) throw new Error(`missing ${missing.join(', ')}`);
    const texts = Object.fromEntries(await Promise.all(pairs.flat().map(async (file) => [file, await read(`${applyRoot}/${file}`)])));
    const [orchestratorEn, orchestratorZh, agentInstructions] = await Promise.all([
      read('.agents/skills/career-journal/SKILL.md'),
      read('.agents/skills/career-journal/SKILL.zh-CN.md'),
      read('AGENTS.md'),
    ]);
    const linked = pairs.every(([english, chinese]) => texts[english].includes(`[简体中文](${path.posix.basename(chinese)})`)
      && texts[chinese].includes(`[English](${path.posix.basename(english)})`));
    const discoverable = /^---\nname: career-journal-apply\ndescription: Use when [^\n]+\n---\n/.test(texts['SKILL.md']);
    const englishRules = [
      /Never click any button labelled Submit\*/,
      /Never sign in, create accounts, or type passwords or verification codes/,
      /Never tick consent, attestation, certification, or arbitration boxes\. With the user's authorization, enter their confirmed full name and the site's required current date as a typed e-signature, leaving final review and Submit to the user\. Do not draw or fabricate a signature\. If entering the value itself accepts a legally binding agreement, obtain confirmation at action time before entering it\./,
      /Never write essays[^\n]*Only organise the user's own words/,
      /Upload the transcript only when the form makes a transcript a required field/,
      /Upload exactly one resume, the one the user chose/,
      /work descriptions one bullet per line, each line starting with "• "/,
      /Never put personal data into the repository/,
    ];
    const chineseRules = [
      /不点任何写着 Submit\*/,
      /不替用户登录、注册账号，不输入密码或验证码/,
      /不勾同意、声明、认证或仲裁条款。用户授权后，可用已确认的全名和网站要求的当日日期代填电子签名，最终 Review 和 Submit 仍由用户完成。不手写或伪造签名。如果填入本身就会接受有法律约束力的协议，须在操作时取得确认后再填。/,
      /不写作文[^\n]*只整理用户自己说的话/,
      /成绩单只在表单把成绩单设为必填项时上传/,
      /只上传一份简历，即用户选定的那份/,
      /工作描述每条一行，行首加“• ”/,
      /不把个人资料写进仓库/,
    ];
    const hardRules = ['SKILL.md', 'references/fill-brief.md'].every((file) => englishRules.every((rule) => rule.test(texts[file])))
      && ['SKILL.zh-CN.md', 'references/fill-brief.zh-CN.md'].every((file) => chineseRules.every((rule) => rule.test(texts[file])));
    const tabTitles = ['SKILL.md', 'SKILL.zh-CN.md'].every((file) => ['🆕', '🔑', '🤖', '❓', '✍️', '📎', '🧪', '👆', '✅'].every((mark) => texts[file].includes(mark)));
    const atsCoverage = ['references/ats-tips.md', 'references/ats-tips.zh-CN.md'].every((file) => ['Workday', 'Oracle', 'iCIMS', 'Greenhouse', 'Ashby', 'Lever', 'Yello', 'SuccessFactors']
      .every((name) => new RegExp(`^## [^\\n]*${name}`, 'm').test(texts[file])));
    const routed = [orchestratorEn, orchestratorZh, agentInstructions].every((text) => /career-journal-apply/.test(text));
    const examplesOnly = Object.values(texts).every((text) => !/\/Users\/|\/home\/[a-z]|[A-Z]:\\Users\\|\/private\//.test(text)
      && [...text.matchAll(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)].every(([address]) => /@(?:example\.(?:com|org|net)|school\.edu)$/i.test(address)));
    const problems = Object.entries({ linked, discoverable, hardRules, tabTitles, atsCoverage, routed, examplesOnly }).filter(([, ok]) => !ok).map(([name]) => name);
    check('apply-skill', problems.length === 0, problems.length ? `failed: ${problems.join(', ')}` : 'career-journal-apply Skill and references paired in English and Simplified Chinese with fixed hard rules, tab titles, ATS tips, and routing');
  } catch (error) { check('apply-skill', false, error.message); }

  const files = await candidateFiles(root);
  const textFiles = files.filter((file) => /\.(?:mjs|js|json|md|yml|yaml|txt|html|css)$/.test(file));
  try {
    const terms = await loadPrivateTerms();
    if (terms === null) {
      check('private-terms', true, 'skipped: CAREER_JOURNAL_PRIVATE_TERMS is not set or the file is missing');
    } else {
      const found = await privateTermFindings(root, terms, files);
      const listed = found.slice(0, 10).map((item) => `${item.file}:${item.line} ${item.masked}`);
      check('private-terms', found.length === 0, found.length
        ? `${found.length} finding(s): ${listed.join('; ')}${found.length > listed.length ? '; ...' : ''}`
        : `none of ${terms.length} private terms found in tracked files`);
    }
  } catch (error) { check('private-terms', false, error.message); }
  const secretPatterns = [
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
    /\b(?:sk|ghp|github_pat)_[A-Za-z0-9_-]{20,}\b/,
    /\b(?:password|token|api_key)\s*[:=]\s*["'][^"'\n]{8,}["']/i,
  ];
  let secretFile = null;
  for (const file of textFiles) {
    const content = await read(file);
    if (secretPatterns.some((pattern) => pattern.test(content))) { secretFile = file; break; }
  }
  check('tracked-secrets', secretFile === null, secretFile ?? 'none found');

  try {
    const personal = await personalDataFindings(root, files);
    const listed = personal.slice(0, 10).map((item) => `${item.file}:${item.line} ${item.kind} ${item.masked}`);
    check('personal-data', personal.length === 0, personal.length
      ? `${personal.length} finding(s): ${listed.join('; ')}${personal.length > listed.length ? '; ...' : ''}`
      : 'no email addresses outside example domains, phone numbers outside 555-01xx, or personal home paths');
  } catch (error) { check('personal-data', false, error.message); }

  let missingImport = null;
  for (const file of textFiles.filter((item) => item.endsWith('.mjs'))) {
    const content = await read(file);
    for (const match of content.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
      const resolved = path.resolve(root, path.dirname(file), match[1]);
      if (!(await readable(resolved))) { missingImport = `${file}: ${match[1]}`; break; }
    }
    if (missingImport) break;
  }
  check('local-imports', missingImport === null, missingImport ?? 'all local imports resolve');
  return { ok: errors.length === 0, checks, errors };
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  const report = await checkRelease(process.cwd());
  for (const item of report.checks) console.log(`${item.ok ? 'PASS' : 'FAIL'} ${item.id}: ${item.detail}`);
  if (!report.ok) process.exitCode = 1;
}
