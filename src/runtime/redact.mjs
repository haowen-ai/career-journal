export const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9-]+\.)+([A-Za-z]{2,}))(?![A-Za-z0-9-])/g;
// file@2x.png and similar asset names look like addresses but are file names.
export const FILE_EXTENSION_TLDS = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico', 'js', 'mjs', 'cjs', 'ts', 'json', 'css', 'html', 'map']);
// US numbers: (212) 555-0100, 212-555-0100, 212.555.0100, 212 555 0100 with an optional +1 or 1
// prefix, +1 555 0100, and +12125550100.
export const PHONE_PATTERN = /(?<![\w.+-])(?:\+?1[\s.-]?)?(?:\(\d{3}\)[\s.-]?|\d{3}[\s.-])\d{3}[\s.-]\d{4}(?![\w-])|(?<![\w.+-])\+1[\s.-]?\d{3}[\s.-]?\d{4}(?![\w-])|(?<![\w.+-])\+1\d{10}(?!\d)/g;
// /Users/<name>, /home/<name>, and C:\Users\<name> (also with escaped backslashes or forward slashes).
export const HOME_PATH_PATTERN = /(?<![A-Za-z0-9_.~-])(?:\/Users\/|\/home\/|[A-Za-z]:(?:\\+|\/)Users(?:\\+|\/))([A-Za-z0-9][A-Za-z0-9._-]*)/g;


// Runtime redaction preserves documentation domains, but never exempts synthetic personal values.
const EXAMPLE_DOMAINS = ['example.com', 'example.org', 'example.net', 'example.edu', 'school.edu', 'your-domain.edu', 'users.noreply.github.com'];
export function redact(text) {
  return String(text)
    .replace(EMAIL_PATTERN, (address, domain, topLevel) => {
      const host = domain.toLowerCase();
      return FILE_EXTENSION_TLDS.has(topLevel.toLowerCase())
        || ['test', 'example', 'invalid', 'localhost'].includes(topLevel.toLowerCase())
        || EXAMPLE_DOMAINS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`))
        ? address : '<email>';
    })
    .replace(PHONE_PATTERN, '<phone>')
    .replace(HOME_PATH_PATTERN, '<home>');
}

// Credentials in captured process output (timeout tails of external commands): header and scheme tokens, NAME=value
// assignments whose name says key/token/secret/password, JSON fields of that kind, and well-known token shapes. The name
// stays and the value becomes <secret>. Linear time: a name starts only at the start of a word (lookbehind) and is
// at most ~130 characters, so a long run of letters (base64, keykeykey...) is not rescanned from every position.
const NAME_START = '(?<![A-Za-z0-9_.-])';
const SECRET_NAME = '[A-Za-z0-9_.-]{0,64}(?:key|token|secret|passw(?:or)?d|pwd|credential|auth(?:orization)?|cookie|session)[A-Za-z0-9_.-]{0,64}';
const CREDENTIAL_PATTERNS = [
  // A Cookie / Set-Cookie header loses its whole value (every pair and attribute), not pair by pair.
  [/(?<![A-Za-z0-9_-])((?:Set-)?Cookie[ \t]*:[ \t]*)[^\r\n]*/gi, '$1<secret>'],
  [/\b(Bearer|Basic|Token|Digest)(\s+)[A-Za-z0-9._~+/=:-]{6,}/gi, '$1$2<secret>'],
  [new RegExp(`("${SECRET_NAME}"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"`, 'gi'), '$1"<secret>"'],
  [new RegExp(`('${SECRET_NAME}'\\s*:\\s*)'(?:[^'\\\\]|\\\\.)*'`, 'gi'), "$1'<secret>'"],
  [new RegExp(`(${NAME_START}${SECRET_NAME}\\s*[=:]\\s*)(?!(?:(?:Bearer|Basic|Token|Digest)\\s+)?<secret>)(?:"[^"\\n]*"|'[^'\\n]*'|(?:(?:Bearer|Basic|Token)\\s+)?[^\\s"',;]+)`, 'gi'), '$1<secret>'],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}|\bgh[pousr]_[A-Za-z0-9]{16,}|\bgithub_pat_[A-Za-z0-9_]{20,}|\bxox[abposr]-[A-Za-z0-9-]{10,}|\bAKIA[0-9A-Z]{16}\b|\bAIza[0-9A-Za-z_-]{30,}|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '<secret>'],
];
export function redactCredentials(text) {
  return CREDENTIAL_PATTERNS.reduce((result, [pattern, replacement]) => result.replace(pattern, replacement), String(text));
}
