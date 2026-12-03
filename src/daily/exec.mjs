import { spawn } from 'node:child_process';

export const MAX_OUTPUT_BYTES = 20_000_000;
const KILL_GRACE_MS = 5000;

const killGroup = (child, signal) => {
  try { process.kill(-child.pid, signal); } catch { /* already gone */ }
};

// Run one stage in its own process group. Output is capped (20 MB in total), a timeout sends SIGTERM to the whole
// group and SIGKILL 5 s later. Exit codes: the child's own code; 2 on timeout; 1 on oversized output, a failed spawn,
// or a death by signal. On timeout/oversize/spawn failure, stderr is the reason instead of the child's text.
export function runCommand(argv, timeoutSeconds = Infinity, { env = process.env, maxBytes = MAX_OUTPUT_BYTES } = {}) {
  if (!(timeoutSeconds > 0)) return Promise.resolve({ code: 2, stdout: '', stderr: 'deadline' });
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(argv[0], argv.slice(1), { detached: true, stdio: ['ignore', 'pipe', 'pipe'], env });
    } catch {
      resolve({ code: 1, stdout: '', stderr: 'spawn_failed' });
      return;
    }
    const chunks = { stdout: [], stderr: [] };
    let size = 0;
    let stopped = null;
    let timer = null;
    let killer = null;
    let settled = false;
    const stop = (reason) => {
      stopped ??= reason;
      if (killer) return;
      killGroup(child, 'SIGTERM');
      killer = setTimeout(() => {
        killGroup(child, 'SIGKILL');
        // A process that left the group may still hold the pipes: stop waiting for them.
        killer = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); finish(child.exitCode); }, 1000);
      }, KILL_GRACE_MS);
    };
    const collect = (name) => (block) => {
      if (size + block.length > maxBytes) { stop('too_large'); return; }
      size += block.length;
      chunks[name].push(block);
    };
    child.stdout.on('data', collect('stdout'));
    child.stderr.on('data', collect('stderr'));
    if (Number.isFinite(timeoutSeconds)) timer = setTimeout(() => stop('timeout'), timeoutSeconds * 1000);
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killer);
      // Inherited pipes may outlive the leader: make sure nothing in the group survives the stage.
      if (stopped) killGroup(child, 'SIGKILL');
      const stdout = Buffer.concat(chunks.stdout).toString('utf8');
      const stderr = Buffer.concat(chunks.stderr).toString('utf8');
      if (stopped) resolve({ code: stopped === 'timeout' ? 2 : 1, stdout, stderr: stopped });
      else resolve({ code: Number.isInteger(code) ? code : 1, stdout, stderr });
    };
    child.once('error', () => { stopped ??= 'spawn_failed'; finish(1); });
    child.once('close', (code) => finish(code));
  });
}
