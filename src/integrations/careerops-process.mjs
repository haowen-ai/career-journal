import { spawn } from 'node:child_process';
import { redact, redactCredentials } from '../runtime/redact.mjs';

export const MAX_RAW_SCAN_BYTES = 200_000_000;

const active = new Set();
// How much of each stream a timeout keeps for diagnosis (the end of the output, redacted).
export const TIMEOUT_TAIL_CHARS = 4096;
// The window of the capture that credential redaction reads: far larger than the tail, so a secret whose prefix lies
// before the tail is still recognised, but bounded so a large capture costs the same as a small one.
export const TIMEOUT_REDACT_WINDOW = 65536;

// What a tail shows when the kept part is the inside of one long line: where that line began (and what it was) is
// unknown, so none of it is shown.
export const LONG_LINE_OMITTED = '[output truncated: single long line omitted]';
// Drop a partial first line when `cut` was cut from the longer `whole`; null when the cut has no line start at all.
const fromLineStart = (whole, cut) => {
  if (cut.length === whole.length || whole[whole.length - cut.length - 1] === '\n') return cut;
  const newline = cut.indexOf('\n');
  return newline < 0 ? null : cut.slice(newline + 1);
};
// The redacted end of a captured stream: the last TIMEOUT_REDACT_WINDOW characters from a line start, credentials
// redacted on that whole window, then the last TIMEOUT_TAIL_CHARS from a line start, then personal data redacted. A cut
// that falls inside one long line (no line start in what is kept) gives LONG_LINE_OMITTED instead.
// Credential redaction runs before the tail is cut, so a cut cannot strip the prefix that marks a secret.
export function timeoutTail(text) {
  const raw = String(text ?? '');
  const window = fromLineStart(raw, raw.slice(-TIMEOUT_REDACT_WINDOW));
  if (window === null) return LONG_LINE_OMITTED;
  const clean = redactCredentials(window);
  const tail = fromLineStart(clean, clean.slice(-TIMEOUT_TAIL_CHARS));
  return tail === null ? LONG_LINE_OMITTED : redact(tail);
}

// Each wrapper owns its child's group. Bridge signal handlers also stop nested groups.
// `label` names the process in a timeout message (default "CareerOps request"; other callers name their command, such
// as "codex exec"). A timeout (code PROCESS_TIMEOUT) signals the child, then keeps the redacted end of stdout and stderr
// (timeoutTail) as error.stdoutTail / error.stderrTail and at the end of its message, so a hang can be diagnosed afterwards.
export function executeCareerOpsProcess({ command, args, cwd, env, stdin, timeoutMs, maxBytes = 50_000_000, signal, onStdout, onStderr, onLimit, label = 'CareerOps request' }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, detached: process.platform !== 'win32',
      stdio: [stdin == null ? 'ignore' : 'pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = ''; let stderr = ''; let bytes = 0; let failure; let stopping; let settled = false;
    let timer;
    const signalTree = (signal) => {
      try {
        if (process.platform === 'win32') {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).unref();
        } else if (child.pid) process.kill(-child.pid, signal);
      } catch (error) { if (error.code !== 'ESRCH') { try { child.kill(signal); } catch { /* already gone */ } } }
    };
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      active.delete(handle);
      if (error) reject(error); else resolve(result);
    };
    const stop = (message, graceMs = 400, code = 'PROCESS_CANCELLED') => {
      if (stopping) return stopping;
      failure = Object.assign(new Error(message), { code });
      clearTimeout(timer);
      signalTree('SIGTERM');
      stopping = new Promise((done) => setTimeout(() => {
        // Do this even if the parent exited: descendants can still own its group and pipes.
        signalTree('SIGKILL');
        child.stdout.destroy(); child.stderr.destroy(); child.stdin?.destroy();
        finish(failure);
        done();
      }, graceMs));
      return stopping;
    };
    const handle = { stop };
    const onAbort = () => stop('Process cancelled');
    active.add(handle);
    // Signal the child first, then build the diagnosis: the error is settled only after the kill grace period.
    const timedOut = () => {
      stop(`${label} timed out after ${timeoutMs}ms`, 400, 'PROCESS_TIMEOUT');
      if (failure?.code !== 'PROCESS_TIMEOUT') return;
      const stdoutTail = timeoutTail(stdout);
      const stderrTail = timeoutTail(stderr);
      const tails = [[stderrTail, 'stderr'], [stdoutTail, 'stdout']].filter(([text]) => text.trim()).map(([text, name]) => `; ${name} tail: ${text.trim()}`).join('');
      failure.message += tails;
      Object.assign(failure, { stdoutTail, stderrTail });
    };
    if (timeoutMs != null) timer = setTimeout(timedOut, timeoutMs);
    const append = (chunk, stream) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > maxBytes) { stop('CareerOps output exceeds byte limit', 400, 'PROCESS_TOO_LARGE'); onLimit?.(); return; }
      if (stream === 'stdout') stdout += chunk; else stderr += chunk;
      (stream === 'stdout' ? onStdout : onStderr)?.(chunk);
    };
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => append(chunk, 'stdout'));
    child.stderr.on('data', (chunk) => append(chunk, 'stderr'));
    child.once('error', (error) => { if (!failure) finish(error); });
    child.once('close', (exitCode, signal) => {
      if (!failure) finish(null, { exitCode, signal, stdout, stderr });
    });
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
    if (child.stdin) {
      child.stdin.on('error', (error) => { if (error.code !== 'EPIPE') stop(error.message); });
      child.stdin.end(stdin);
    }
  });
}

// A raw worker may own a detached legacy scan group. Propagate TERM before exiting,
// with a shorter grace period than the caller so its KILL timer can finish.
export function installCareerOpsShutdown() {
  let stopping = false;
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    Promise.all([...active].map((child) => child.stop(`CareerOps stopped (${signal})`, 100)))
      .finally(() => process.exit(signal === 'SIGTERM' ? 143 : 130));
  });
}

// The raw scan worker prints one `{"event":"partition",...}` line per finished entry while it runs and
// its result object as the last line. Each hop reads the output as lines.
export const PARTITION_EVENT = 'partition';

// Returns a chunk handler that calls onLine with every complete line (without its newline); a partial
// line waits for the rest of it in a later chunk.
export function splitLines(onLine) {
  let pending = '';
  return (chunk) => {
    // Only the new chunk is searched, so a long result line is not rescanned on every chunk.
    const newline = chunk.lastIndexOf('\n');
    if (newline < 0) { pending += chunk; return; }
    const lines = `${pending}${chunk.slice(0, newline)}`.split('\n');
    pending = chunk.slice(newline + 1);
    for (const line of lines) if (line.trim()) onLine(line);
  };
}

// The partition report of a progress line, or null for any other line.
export function partitionEvent(line) {
  if (!line.startsWith('{"event"')) return null;
  try {
    const event = JSON.parse(line);
    return event?.event === PARTITION_EVENT && event.partition && typeof event.partition === 'object' ? event.partition : null;
  } catch { return null; }
}

// The result object: the last non-empty line (earlier lines are progress events). Output that is one
// pretty-printed object (an adapter bridge) is read whole.
export function parseResultLine(stdout) {
  const text = String(stdout ?? '');
  const last = text.trimEnd().split('\n').at(-1) ?? '';
  try { return JSON.parse(last); } catch { return JSON.parse(text); }
}
