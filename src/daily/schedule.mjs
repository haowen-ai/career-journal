import { mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runCommand } from './exec.mjs';

export const DAILY_LABEL = 'io.career-journal.daily';
const xml = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const quote = (value) => `'${String(value).replace(/'/g, `'"'"'`)}'`;

export function parseAt(value = '21:00') {
  const match = typeof value === 'string' ? /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value) : null;
  if (!match) throw new Error('--at must be HH:MM (24-hour)');
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

export function dailyArgv({ node, cli, home }) {
  const logs = path.join(path.resolve(home), '.career-journal', 'logs');
  return [node, cli, 'daily', 'run', '--home', path.resolve(home), '--log-dir', logs];
}

// launchd fires at the Mac's local clock time. caffeinate keeps the Mac awake for the whole run. --log-dir already tees
// everything into daily-<date>.log, so launchd keeps only stderr (a crash before the tee starts) in launchd-stderr.log.
export function renderDailyLaunchd({ node, cli, home, at }) {
  const { hour, minute } = parseAt(at);
  const args = ['/usr/bin/caffeinate', '-is', ...dailyArgv({ node, cli, home })];
  const logs = path.join(path.resolve(home), '.career-journal', 'logs');
  const pathEnv = [path.dirname(node), '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${DAILY_LABEL}</string>
<key>ProgramArguments</key><array>${args.map((arg) => `<string>${xml(arg)}</string>`).join('')}</array>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(pathEnv)}</string></dict>
<key>StartCalendarInterval</key><dict><key>Hour</key><integer>${hour}</integer><key>Minute</key><integer>${minute}</integer></dict>
<key>StandardOutPath</key><string>/dev/null</string>
<key>StandardErrorPath</key><string>${xml(path.join(logs, 'launchd-stderr.log'))}</string>
<key>RunAtLoad</key><false/>
</dict></plist>
`;
}

export function renderDailyCron({ node, cli, home, at, timezone }) {
  const { hour, minute } = parseAt(at);
  return `CRON_TZ=${timezone}\n${minute} ${hour} * * * ${dailyArgv({ node, cli, home }).map(quote).join(' ')}\n`;
}

const agentsDirectory = () => path.join(os.homedir(), 'Library', 'LaunchAgents');
const uid = () => process.getuid?.() ?? 0;

// Installs only io.career-journal.daily; every other launchd job is left alone.
export async function installDaily({ node, cli, home, at = '21:00', timezone = 'UTC', platform = process.platform,
  agentsDir = agentsDirectory(), exec = runCommand, user = uid() }) {
  if (platform === 'darwin') {
    await mkdir(path.join(path.resolve(home), '.career-journal', 'logs'), { recursive: true, mode: 0o700 });
    await mkdir(agentsDir, { recursive: true });
    const file = path.join(agentsDir, `${DAILY_LABEL}.plist`);
    await writeFile(file, renderDailyLaunchd({ node, cli, home, at }), { mode: 0o644 });
    await exec(['/bin/launchctl', 'bootout', `gui/${user}/${DAILY_LABEL}`], 30);
    const loaded = await exec(['/bin/launchctl', 'bootstrap', `gui/${user}`, file], 30);
    if (loaded.code !== 0) throw new Error(`launchctl bootstrap failed (exit ${loaded.code}); the plist is at ${file}`);
    return { installed: true, kind: 'launchd', label: DAILY_LABEL, file, at };
  }
  if (platform === 'win32') throw new Error('daily install supports macOS (launchd) and Linux (crontab line) in 3.0');
  return { installed: false, kind: 'cron', at, crontab: renderDailyCron({ node, cli, home, at, timezone }) };
}

export async function uninstallDaily({ platform = process.platform, agentsDir = agentsDirectory(), exec = runCommand, user = uid() }) {
  if (platform !== 'darwin') return { removed: false, note: 'Remove the career-journal daily line from your crontab.' };
  const file = path.join(agentsDir, `${DAILY_LABEL}.plist`);
  await exec(['/bin/launchctl', 'bootout', `gui/${user}/${DAILY_LABEL}`], 30);
  await rm(file, { force: true });
  return { removed: true, label: DAILY_LABEL, file };
}
