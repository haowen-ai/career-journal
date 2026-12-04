import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { runCommand } from './exec.mjs';
import { resolveMailSource, validateMailHits } from './mail.mjs';
import { dailySettings } from './settings.mjs';

const STATUS = { 0: 'ok', 1: 'failed', 2: 'partial', 75: 'busy' };
const FINALIZE_CAP_SECONDS = 60;
const SUMMARY_SECONDS = 60;
const NOTIFY_SECONDS = 30;
const AFTER_SECONDS = 120;
const MAIL_PRESTART_MS = 20000;

export const worst = (codes) => [1, 75, 2].find((code) => codes.includes(code)) ?? 0;

function localParts(date, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date).map((part) => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}${parts.minute}` };
}
export const dailyIdFor = (date, timeZone) => { const parts = localParts(date, timeZone); return `daily-${parts.date}-${parts.time}`; };
export const localDateFor = (date, timeZone) => localParts(date, timeZone).date;

// Non-blocking single-runner lock with the semantics of flock(2), as the private wrapper used: an exclusive SQLite
// transaction on a small lock database, held for the whole run. The operating system drops it when the holder exits
// or dies, so there is no stale lock to take over and no takeover race. A second runner gets SQLITE_BUSY at once.
export function acquireLock(file) {
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout=0');
    db.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    db.close();
    if (/busy|locked/i.test(String(error?.message))) return null;
    throw error;
  }
  return () => { try { db.exec('ROLLBACK'); } catch { /* already released */ } db.close(); };
}

// Frames only (function:line), never messages or values: an exception may carry private paths or config.
function frames(error) {
  return String(error?.stack ?? '').split('\n').slice(1).map((line) => {
    const match = /at (?:(.+?) \()?.*?:(\d+):\d+\)?$/.exec(line.trim());
    return match ? `${match[1] ?? '<anonymous>'}:${match[2]}` : null;
  }).filter(Boolean).join(', ');
}

// The nightly, stage for stage (a port of the private daily_v3 wrapper). Each stage is a child process of this same
// CLI. Returns the exit code (1 > 75 > 2 > 0); the last line written to io.out is always the daily id.
export async function runDaily({ home, cli, io, env = process.env, platform = process.platform, now = () => new Date(),
  exec = runCommand, sleep = delay, tag, json = false }) {
  home = path.resolve(home);
  const root = path.join(home, '.career-journal');
  let dailyId = dailyIdFor(now(), Intl.DateTimeFormat().resolvedOptions().timeZone);
  const stages = [];
  const codes = [];
  const timings = {};
  let release = null;
  let settings = null;
  let receipt = null;
  let exit = 1;
  const cj = (...argv) => [...cli, ...argv, '--home', home];
  // The tag names this daily's schedule: the report file suffix and the daily receipt's `tag`.
  const suffix = String(tag ?? env.CJ_REPORT_TAG ?? '').replace(/[^a-z0-9-]/g, '');
  try {
    try {
      const config = JSON.parse(await readFile(path.join(root, 'config.json'), 'utf8'));
      const start = now();
      if (typeof config.timezone !== 'string') throw new TypeError('timezone');
      dailyId = dailyIdFor(start, config.timezone);
      settings = dailySettings(config, home);
      // Never overwrite another invocation's daily receipt (including same-minute reruns).
      release = acquireLock(path.join(root, 'daily-lock.sqlite'));
      if (!release || existsSync(path.join(root, 'runs', `${dailyId}.json`))) { exit = 75; return exit; }
      const policy = JSON.parse(await readFile(path.join(root, 'profile', 'review-policy.json'), 'utf8'));
      // No time caps on scan or review by default: every due review is finished. Per-call timeouts inside the CLI
      // still protect against a single hung call. CJ_COMMAND_TIMEOUT_SECONDS caps each stage.
      const rawCap = env.CJ_COMMAND_TIMEOUT_SECONDS;
      const cap = rawCap === undefined ? Infinity : /^[+]?inf(inity)?$/i.test(rawCap.trim()) ? Infinity : Number(rawCap);
      if (Number.isNaN(cap) || cap <= 0 || (rawCap !== undefined && !rawCap.trim())) throw new RangeError('invalid command timeout');
      // A bad mail setting fails the mail stage's turn (after scan and review), as the nightly always has.
      let mail = null;
      let mailError = null;
      try { mail = resolveMailSource(policy, { env, platform }); } catch (error) { mailError = error; }

      const report = (name, status, code, out, err) => {
        io.out(`STAGE ${name} status=${status} exit=${code}`);
        if (out?.trim()) io.out(out.trimEnd());
        if (err?.trim()) io.err(err.trimEnd());
      };
      const run = async (name, argv, { runId = null, advisory = false, final = false } = {}) => {
        const started = Date.now();
        let { code, stdout, stderr } = await exec(argv, final ? Math.min(cap, FINALIZE_CAP_SECONDS) : cap);
        if (!final) timings[name] = Date.now() - started;
        if (!(code in STATUS)) code = 1;
        const status = advisory && code ? 'unknown' : STATUS[code];
        if (!final) { stages.push([name, status, runId]); codes.push(status === 'unknown' ? 2 : code); }
        report(name, status, code, stdout, stderr);
        return { code, stdout };
      };
      const finish = async (retry = true) => {
        const argv = cj('review', 'daily-finalize', '--run-id', dailyId, '--json', ...(suffix ? ['--tag', suffix] : []));
        for (const [name, status, runId] of stages) argv.push('--stage', `${name}=${status}${runId ? `:${runId}` : ''}`);
        for (const [name, ms] of Object.entries(timings)) argv.push('--timing', `${name}=${ms}`);
        const { code, stdout } = await run('finalize', argv, { final: true });
        try {
          const parsed = JSON.parse(stdout);
          if (parsed.run_id !== dailyId || parsed.worstExit !== worst(codes) || code !== parsed.worstExit) throw new Error('mismatch');
          receipt = parsed;
          return parsed.worstExit;
        } catch {
          io.err('Daily finalization failed or returned an inconsistent receipt');
          if (retry) { stages.push(['finalization', 'failed', null]); codes.push(1); return finish(false); }
          return 1;
        }
      };
      const unknown = (names) => { for (const name of names) if (name !== 'mail' || mail?.argv !== null) { stages.push([name, 'unknown', null]); codes.push(2); } };

      // The mail search only feeds annotate, so it starts first and runs alongside scan, review and fit (it is the
      // slowest read and needs nothing from them). Its result is recorded at its usual turn, in the usual order.
      const searchMail = async () => {
        if (mail.prestart) {
          // Start Apple Mail in the background and fetch first; the search itself is read-only.
          await exec(['/usr/bin/open', '-g', '-a', 'Mail'], NOTIFY_SECONDS);
          await sleep(MAIL_PRESTART_MS);
          await exec(['/usr/bin/osascript', '-e', 'tell application "Mail" to check for new mail'], SUMMARY_SECONDS);
        }
        // The mail search runs to completion, outside any stage cap.
        const started = Date.now();
        const result = await exec(mail.argv, Infinity);
        return { ...result, ms: Date.now() - started };
      };
      const mailSearch = !mailError && mail.argv ? searchMail().catch((error) => ({ error })) : null;
      // A busy exit still waits for an in-flight search, so no child outlives the run.
      const settle = async () => { if (mailSearch) await mailSearch; };

      try {
        const common = ['--parent-run-id', dailyId, '--json'];
        for (const name of ['scan', 'review']) {
          const runId = `${dailyId}:${name}`;
          const { code } = await run(name, cj(name, 'run', '--run-id', runId, ...common), { runId });
          if (code === 75) { unknown(name === 'scan' ? ['review', 'mail', 'prune'] : ['mail', 'prune']); await settle(); exit = await finish(); return exit; }
        }
        // Every submitted application has a fit level; any left unrated exits 2, so the receipt is partial.
        await run('fit', cj('review', 'fit-backfill', '--apply', '--json'), { advisory: true });

        if (mailError) throw mailError;
        // mail.source "none": no mail or annotate stage at all, so the receipt is not partial because of it.
        if (mail.argv) {
          const searched = await mailSearch;
          if (searched.error) throw searched.error;
          let { code, stdout: hits } = searched;
          timings.mail = searched.ms;
          // Reject an incomplete or malformed search as a whole; never annotate its partial output.
          if (code === 0) { try { validateMailHits(hits); } catch { code = 1; } }
          stages.push(['mail', code ? 'unknown' : 'ok', null]);
          codes.push(code ? 2 : 0);
          io.out(`STAGE mail status=${code ? 'unknown' : 'ok'} exit=${code}`);
          if (code === 0) {
            const temporary = await mkdtemp(path.join(root, 'mail-v3-'));
            try {
              const file = path.join(temporary, 'hits.jsonl');
              await writeFile(file, hits, { mode: 0o600 });
              const annotated = await run('annotate', cj('review', 'annotate', '--hits', file, '--json'), { advisory: true });
              if (annotated.code) { stages[stages.length - 2] = ['mail', 'unknown', null]; codes[codes.length - 2] = 2; }
            } finally { await rm(temporary, { recursive: true, force: true }); }
          }
        }

        const written = await run('report', cj('review', 'report', '--run-id', `${dailyId}:review`, '--lang', settings.lang));
        if (written.code === 0) {
          await mkdir(settings.reportDir, { recursive: true });
          const temporary = path.join(settings.reportDir, `.${dailyId}.md`);
          await writeFile(temporary, written.stdout);
          await rename(temporary, path.join(settings.reportDir, `${localDateFor(start, config.timezone)}${suffix ? `-${suffix}` : ''}.md`));
        }
        await run('prune', cj('prune', '--apply', '--run-id', `${dailyId}:prune`, '--parent-run-id', dailyId, '--protect', dailyId, '--json'),
          { runId: `${dailyId}:prune` });
        exit = await finish();
        return exit;
      } catch (error) {
        io.err(`Daily run failed: ${error?.name ?? 'Error'} (${frames(error)}); check configuration/stage log`);
        exit = 1;
        await settle();
        if (stages.length) {
          stages.push(['wrapper', 'failed', null]);
          codes.push(1);
          try { exit = await finish(); } catch { exit = 1; }
        }
        return exit;
      }
    } catch (error) {
      io.err(`Daily run failed: ${error?.name ?? 'Error'} (${frames(error)}); check configuration/stage log`);
      exit = 1;
      return exit;
    }
  } finally {
    release?.();
    if (settings) await afterRun({ settings, dailyId, cj, io, env, platform, exec, receipt, json, exit }).catch(() => {});
    // This exact identifier is the final stdout line, also on failure or busy.
    io.out(dailyId);
  }
}

// Optional and bounded, after the receipt is final; none of it can change the run's exit code.
async function afterRun({ settings, dailyId, cj, io, env, platform, exec, receipt, json, exit }) {
  let summary = '';
  const notify = settings.notify && platform === 'darwin' && env.CJ_NOTIFY !== '0';
  if (settings.summary || notify) {
    const result = await exec(cj('review', 'receipt', '--run-id', dailyId, '--summary', settings.lang), SUMMARY_SECONDS);
    summary = result.stdout.trim() || (settings.lang === 'zh' ? `${dailyId}: 收据读取失败（exit ${result.code}）` : `${dailyId}: receipt could not be read (exit ${result.code})`);
    if (settings.summary) io.out(`RECEIPT ${summary}`);
  }
  if (notify) {
    await exec(['/usr/bin/osascript', '-e', 'on run argv\ndisplay notification (item 1 of argv) with title (item 2 of argv) sound name "Glass"\nend run',
      summary, settings.notifyTitle || 'CAREER JOURNAL'], NOTIFY_SECONDS);
  }
  if (settings.after.length) {
    const result = await exec(settings.after, AFTER_SECONDS);
    io.out(`AFTER exit=${result.code}`);
  }
  if (json) io.out(JSON.stringify({ dailyId, exit, receipt }));
}
