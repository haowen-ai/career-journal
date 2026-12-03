import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { validateMailHits, resolveMailSource, APPLE_MAIL_SCRIPT } from '../../src/daily/mail.mjs';
import { runCommand } from '../../src/daily/exec.mjs';

const hit = (fields = {}) => JSON.stringify({ messageId: '<m1@example.test>', receivedAt: '2026-12-01T09:30:00-06:00',
  sender: 'Recruiting <jobs@example.test>', subject: 'Your application', mailbox: 'Example/INBOX', excerpt: 'Thanks for applying.',
  searchedTerm: 'received-since-window (no keyword filter)', ...fields });

test('valid MailHit JSONL passes, blank lines and CRLF are allowed', () => {
  assert.equal(validateMailHits(`${hit()}\n\n${hit({ messageId: 'b' })}\r\n`), true);
  assert.equal(validateMailHits(''), true);
});

test('a raw U+2028 inside an excerpt is not a line end', () => {
  const text = hit({ excerpt: 'line one line two end' }).replace('\\u2028', ' ');
  assert.ok(text.includes(' '));
  assert.equal(validateMailHits(text), true);
});

test('each invalid MailHit rejects the whole search', () => {
  for (const field of ['messageId', 'receivedAt', 'sender', 'subject', 'mailbox', 'excerpt', 'searchedTerm']) {
    const missing = JSON.parse(hit()); delete missing[field];
    assert.throws(() => validateMailHits(`${hit()}\n${JSON.stringify(missing)}`), /invalid MailHit/, field);
    assert.throws(() => validateMailHits(hit({ [field]: 7 })), /invalid MailHit/, field);
  }
  assert.throws(() => validateMailHits(hit({ excerpt: 'x'.repeat(4001) })), /oversized excerpt/);
  assert.equal(validateMailHits(hit({ excerpt: '😀'.repeat(4000) })), true, 'the 4000 limit counts characters, not UTF-16 units');
  assert.throws(() => validateMailHits('[1,2]'), /invalid MailHit/);
  assert.throws(() => validateMailHits('"text"'), /invalid MailHit/);
  assert.throws(() => validateMailHits('null'), /invalid MailHit/);
  assert.throws(() => validateMailHits(`${hit()}\n{broken`), SyntaxError);
});

test('receivedAt needs an offset, with the grammar the nightly always accepted', () => {
  for (const ok of ['2026-12-03T10:00:00Z', '2026-12-03T10+05:00', '2026-12-03 10:00:00.123+00:00', '2026-12-03x10:00:00+00:00',
    '2026-12-03T10:00:00+05:30:15', '2026-12-03T10:00:00.123456-06:00']) assert.equal(validateMailHits(hit({ receivedAt: ok })), true, ok);
  for (const bad of ['2026-12-03T10:00:00', '2026-12-03T10:00:00-0600', '2026-12-03T10:00:00.12+00:00', '2026-02-30T10:00:00+00:00',
    '2026-12-03T10:00:00+24:00', '2026-12-03', 'yesterday']) assert.throws(() => validateMailHits(hit({ receivedAt: bad })), /receivedAt lacks offset/, bad);
});

test('mail sources: apple-mail, command, none, platform default and the env override', () => {
  const apple = resolveMailSource({ mail: { source: 'apple-mail', lookbackDays: 3, maxHits: 50 } }, { env: {} });
  assert.deepEqual(apple, { source: 'apple-mail', prestart: true, argv: ['/usr/bin/osascript', APPLE_MAIL_SCRIPT, '3', '50'] });
  assert.ok(existsSync(APPLE_MAIL_SCRIPT));
  assert.deepEqual(resolveMailSource({ mail: { source: 'apple-mail' } }, { env: {} }).argv.slice(2), ['30', '10000']);
  assert.deepEqual(resolveMailSource({ mail: { source: 'command', command: ['/bin/echo', 'x'] } }, { env: {} }),
    { source: 'command', argv: ['/bin/echo', 'x'], prestart: false });
  assert.deepEqual(resolveMailSource({ mail: { source: 'none' } }, { env: {} }), { source: 'none', argv: null, prestart: false });
  assert.equal(resolveMailSource({}, { env: {}, platform: 'darwin' }).source, 'apple-mail');
  assert.equal(resolveMailSource({}, { env: {}, platform: 'linux' }).source, 'none');
  assert.deepEqual(resolveMailSource({ mail: { source: 'none' } }, { env: { CJ_MAIL_COMMAND_JSON: '["/bin/cat","f"]' } }).argv, ['/bin/cat', 'f']);
  assert.throws(() => resolveMailSource({}, { env: { CJ_MAIL_COMMAND_JSON: '"/bin/cat"' } }), /argv array/);
  assert.throws(() => resolveMailSource({ mail: { source: 'command', command: [] } }, { env: {} }), /argv array/);
  assert.throws(() => resolveMailSource({ mail: { source: 'imap' } }, { env: {} }), /mail.source/);
});

test('runCommand returns code and output, maps timeouts to 2 and oversized output to 1', async () => {
  assert.deepEqual(await runCommand([process.execPath, '-e', 'console.log("hi"); console.error("e"); process.exit(3)']),
    { code: 3, stdout: 'hi\n', stderr: 'e\n' });
  const slow = await runCommand([process.execPath, '-e', 'setTimeout(() => {}, 60000)'], 0.2);
  assert.deepEqual([slow.code, slow.stderr], [2, 'timeout']);
  const big = await runCommand([process.execPath, '-e', 'process.stdout.write("x".repeat(5000))'], Infinity, { maxBytes: 1000 });
  assert.deepEqual([big.code, big.stderr], [1, 'too_large']);
  assert.deepEqual(await runCommand(['/nonexistent/cj-binary']), { code: 1, stdout: '', stderr: 'spawn_failed' });
  assert.equal((await runCommand(['/bin/true'], 0)).code, 2);
  const killed = await runCommand([process.execPath, '-e', 'process.kill(process.pid, "SIGKILL")']);
  assert.equal(killed.code, 1);
});

test('runCommand kills the whole process group on timeout, SIGKILL after the grace period', async () => {
  const stubborn = 'process.on("SIGTERM", () => {}); require("child_process").spawn(process.execPath, ["-e", "process.on(\'SIGTERM\',()=>{}); setInterval(()=>{},1000)"], { stdio: "inherit" }); setInterval(() => {}, 1000)';
  const started = Date.now();
  const result = await runCommand([process.execPath, '-e', stubborn], 0.3);
  assert.equal(result.code, 2);
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 5000 && elapsed < 9000, `elapsed ${elapsed}`);
});
