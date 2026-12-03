import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const APPLE_MAIL_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'email', 'apple-mail-search.applescript');
export const MAIL_SOURCES = Object.freeze(['apple-mail', 'command', 'none']);
const FIELDS = ['messageId', 'receivedAt', 'sender', 'subject', 'mailbox', 'excerpt', 'searchedTerm'];
// The receivedAt grammar the nightly has always accepted (Python 3.9 datetime.fromisoformat after Z -> +00:00):
// YYYY-MM-DD, any one separator, HH[:MM[:SS[.fff|.ffffff]]], then a required offset Z or ±HH:MM[:SS[.ffffff]].
const ISO_WITH_OFFSET = /^(\d{4})-(\d{2})-(\d{2}).(\d{2})(?::(\d{2})(?::(\d{2})(?:\.(?:\d{3}|\d{6}))?)?)?(?:Z|[+-](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{6})?)?)$/u;

const string = (value) => typeof value === 'string';
const argvList = (value) => Array.isArray(value) && value.length > 0 && value.every(string);

function validDate(value) {
  const match = ISO_WITH_OFFSET.exec(value);
  if (!match) return false;
  const [year, month, day, hour, minute = 0, second = 0, offsetHour = 0, offsetMinute = 0, offsetSecond = 0] = match.slice(1, 10)
    .map((part) => (part === undefined ? undefined : Number(part)));
  const calendar = new Date(Date.UTC(year, month - 1, day));
  return year >= 1 && calendar.getUTCFullYear() === year && calendar.getUTCMonth() === month - 1 && calendar.getUTCDate() === day
    && hour < 24 && minute < 60 && second < 60 && offsetHour < 24 && offsetMinute < 60 && offsetSecond < 60;
}

// MailHit JSONL: one JSON object per line, split on "\n" only (mail text holds raw U+2028, which is not a line end).
// Every field is a string, the excerpt has at most 4000 characters, and receivedAt carries an offset.
// One invalid line rejects the whole search: a partial or malformed search is never annotated.
export function validateMailHits(text) {
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const hit = JSON.parse(line);
    if (!hit || typeof hit !== 'object' || Array.isArray(hit)) throw new Error('invalid MailHit');
    for (const field of FIELDS) if (!string(hit[field])) throw new Error('invalid MailHit');
    if ([...hit.excerpt].length > 4000) throw new Error('oversized excerpt');
    if (!validDate(hit.receivedAt)) throw new Error('receivedAt lacks offset');
  }
  return true;
}

// mail.source in review-policy.json: "apple-mail" (macOS Mail, read-only), "command" (mail.command argv printing
// MailHit JSONL) or "none" (no mail stage). Unset: apple-mail on macOS, none elsewhere. CJ_MAIL_COMMAND_JSON, an argv
// array, overrides the source. Returns { source, argv, prestart }; argv is null for "none".
export function resolveMailSource(policy = {}, { env = process.env, platform = process.platform } = {}) {
  const mail = policy.mail ?? {};
  if (env.CJ_MAIL_COMMAND_JSON !== undefined) {
    const argv = JSON.parse(env.CJ_MAIL_COMMAND_JSON);
    if (!argvList(argv)) throw new Error('mail command must be an argv array');
    return { source: 'command', argv, prestart: false };
  }
  const source = mail.source ?? (platform === 'darwin' ? 'apple-mail' : 'none');
  if (!MAIL_SOURCES.includes(source)) throw new Error(`mail.source must be one of ${MAIL_SOURCES.join(', ')}`);
  if (source === 'none') return { source, argv: null, prestart: false };
  if (source === 'command') {
    if (!argvList(mail.command)) throw new Error('mail command must be an argv array');
    return { source, argv: [...mail.command], prestart: false };
  }
  return { source, prestart: true,
    argv: ['/usr/bin/osascript', APPLE_MAIL_SCRIPT, String(mail.lookbackDays ?? 30), String(mail.maxHits ?? 10000)] };
}
