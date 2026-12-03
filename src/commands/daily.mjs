import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { runDaily, localDateFor } from '../daily/run.mjs';
import { installDaily, uninstallDaily } from '../daily/schedule.mjs';

const usage = ['Usage: career-journal daily run|install|uninstall',
  '  daily run [--home <dir>] [--tag <name>] [--json] [--log-dir <dir>]   the whole nightly: scan, review, fit, mail, report, prune, receipt; the last line is the daily id',
  '  daily install [--at HH:MM] [--home <dir>]   macOS: launchd job io.career-journal.daily (default 21:00 local); Linux: prints the crontab line',
  '  daily uninstall'].join('\n');

const text = (value, name) => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value) throw new Error(`${name} requires a value`);
  return value;
};

function timezoneOf(home) {
  try { return JSON.parse(readFileSync(path.join(home, '.career-journal', 'config.json'), 'utf8')).timezone; } catch { return undefined; }
}

// --log-dir: everything the run prints also goes to <dir>/daily-<date>.log (date in the configured time zone).
function teeIO(io, directory, home) {
  let timezone = timezoneOf(home);
  try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }); } catch { timezone = undefined; }
  const file = path.join(path.resolve(directory), `daily-${localDateFor(new Date(), timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone)}.log`);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const write = (value) => { try { appendFileSync(file, `${value}\n`, { mode: 0o600 }); } catch { /* the run never fails on its log */ } };
  return { out: (value) => { io.out(value); write(value); }, err: (value) => { io.err(value); write(value); } };
}

export async function dailyCommand(parsed, io, runtime = {}) {
  const options = parsed.options;
  const home = path.resolve(text(options.home, '--home') ?? process.cwd());
  const node = runtime.daily?.node ?? process.execPath;
  const cliPath = runtime.daily?.cliPath ?? path.join(runtime.root, 'bin', 'career-journal.mjs');
  switch (parsed.subcommand) {
    case 'run': {
      const tag = text(options.tag, '--tag');
      const logDir = text(options['log-dir'], '--log-dir');
      const output = logDir ? teeIO(io, logDir, home) : io;
      const previous = process.umask(0o077);
      try {
        return await runDaily({ home, cli: runtime.daily?.cli ?? [node, cliPath], io: output, tag, json: options.json === true,
          ...(runtime.daily?.options ?? {}) });
      } finally { process.umask(previous); }
    }
    case 'install': {
      const result = await installDaily({ node, cli: cliPath, home, at: text(options.at, '--at') ?? '21:00', timezone: timezoneOf(home) ?? 'UTC',
        ...(runtime.daily?.schedule ?? {}) });
      io.out(result.kind === 'cron'
        ? `Add this line to your crontab (crontab -e):\n${result.crontab.trimEnd()}`
        : `Installed ${result.label} at ${result.at} (local time): ${result.file}`);
      return 0;
    }
    case 'uninstall': {
      const result = await uninstallDaily({ ...(runtime.daily?.schedule ?? {}) });
      io.out(result.removed ? `Removed ${result.label}` : result.note);
      return 0;
    }
    default:
      io.err(usage);
      return 2;
  }
}
