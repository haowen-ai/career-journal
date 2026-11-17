const BULLET = /^\s*(?:[•*+-]|\d+[.)])\s+/;
const clauseBody = (text) => text.replace(BULLET, '').replace(/^(?:TITLE|Eligibility):\s*/i, '');
const indentation = (line) => line.match(/^[ \t]*/)[0].length;

// A heading is a short line; a long prose or HTML line that merely mentions "preferred" is not one.
const MAX_HEADING_LENGTH = 80;
const stripTags = (line) => line.replace(/<[^>]*>/g, ' ');

function headingKind(line) {
  const raw = stripTags(line).trim();
  if (raw.length > MAX_HEADING_LENGTH) return null;
  const heading = raw.replace(/^#{1,6}\s+/, '').replace(/^\*\*(.*?)\*\*$/, '$1')
    .replace(/^[^\p{L}\p{N}]+/u, '').replace(/:\s*$/, '').trim();
  const conversational = /^(?:what (?:you (?:will bring|bring|need to succeed)|we(?: require|(?: are|['’]re)? looking for))|student qualities we['’]re seeking)\b/i.test(heading);
  if ((conversational || /qualifications|requirements|skills|experience|education/i.test(heading)) && /\b(?:preferred|desired|nice.to.have|bonus)\b/i.test(heading)
    || /^(?:preferred|desired|nice.to.have|bonus)$/i.test(heading)) return 'preferred';
  if (conversational) return 'required';
  if (/^(?:(?:required|minimum|basic|essential|mandatory)\s+(?:qualifications|requirements|skills|experience|knowledge,\s*skills and experience)|requirements|required qualifications|qualifications)$/i.test(heading)) return 'required';
  // Education blocks state degree eligibility ("Education:", "REQUIRED EDUCATION:", "Minimum Education").
  if (/^(?:(?:required|minimum|basic)\s+)?education(?:\s+(?:requirements?|qualifications))?$/i.test(heading)) return 'required';
  if (/^(?:eligibility|eligibility requirements|who (?:can|may) apply)$/i.test(heading)) return 'eligibility';
  if (/^(?:responsibilities|(?:your|key) responsibilities|what you(?:'|’)ll do|duties)$/i.test(heading)) return 'responsibilities';
  if (/^(?:about (?:the role|us|the team)|benefits|compensation|equal opportunity|how to apply)$/i.test(heading)) return 'other';
  if (/^#{1,6}\s+/.test(line.trim())) return 'unknown';
  return null;
}

// HTML snapshots (often one long line) are read through two views of the same length as the original, so
// offsets index the original text in both. Block containers (p, li, div, ul, ol, h1-h6, tr, table, section)
// end a line in both views. Soft breaks (<br>, <strong>, <b>) end a line in the section view, so a heading
// written as "Education<br>…" or "<strong>Education</strong> …" still starts a section. In the clause view a
// soft break ends a line only next to such a heading line; otherwise it is a space, so "X<br>or Y" stays one
// clause. Every other tag is blanked.
const HTML_HINT = /<\/?(?:p|div|li|ul|ol|h[1-6]|tr|table|section|br)\b[^>]*>/i;
const LINE_TAG = /<\/?(?:p|div|li|ul|ol|h[1-6]|tr|table|section)\b[^>]*>|<\/?(?:br|strong|b)\b[^>]*>/gi;
const SOFT_BREAK = /^<\/?(?:br|strong|b)\b/i;
const blankTags = (text) => text.replace(/<\/?[a-z][^>]*>/gi, (tag) => ' '.repeat(tag.length));
const viewCache = { text: null, views: null };

function views(text) {
  if (viewCache.text === text) return viewCache.views;
  let result = { section: text, clause: text };
  if (HTML_HINT.test(text)) {
    const softBreaks = [];
    const section = blankTags(text.replace(LINE_TAG, (tag, index) => {
      if (SOFT_BREAK.test(tag)) softBreaks.push(index + tag.length - 1);
      return `${' '.repeat(tag.length - 1)}\n`;
    }));
    const clause = section.split('');
    const lineAround = (newline, before) => {
      const start = before ? section.lastIndexOf('\n', newline - 1) + 1 : newline + 1;
      const end = before ? newline : (section.indexOf('\n', newline + 1) + 1 || section.length + 1) - 1;
      return section.slice(start, end);
    };
    for (const newline of softBreaks) {
      if (headingKind(lineAround(newline, true)) === null && headingKind(lineAround(newline, false)) === null) clause[newline] = ' ';
    }
    result = { section, clause: clause.join('') };
  }
  viewCache.text = text;
  viewCache.views = result;
  return result;
}

export function segmentSections(text) {
  text = views(String(text)).section;
  const sections = [];
  let offset = 0;
  for (const line of text.split('\n')) {
    const kind = headingKind(line);
    if (kind !== null) {
      if (!sections.length && offset > 0) sections.push({ kind: 'unknown', start: 0, end: offset, heading: '' });
      if (sections.length) sections.at(-1).end = offset;
      sections.push({ kind, start: offset, end: text.length, heading: line.trim() });
    }
    offset += line.length + 1;
  }
  return sections.length ? sections : [{ kind: 'unknown', start: 0, end: text.length, heading: '' }];
}

export function clauseAt(text, offset) {
  const raw = String(text);
  text = views(raw).clause;
  if (!Number.isInteger(offset) || offset < 0 || offset > text.length) throw new RangeError('Clause offset must be inside the snapshot');
  const section = segmentSections(raw).find((item) => item.start <= offset && offset < item.end) ?? { start: 0, end: text.length };
  const lines = [];
  let position = section.start;
  for (const line of text.slice(section.start, section.end).split('\n')) {
    lines.push({ text: line, start: position, end: Math.min(section.end, position + line.length) });
    position += line.length + 1;
  }
  const lineIndex = lines.findIndex((line) => line.start <= offset && offset <= line.end);
  if (lineIndex >= 0) {
    let bulletIndex = lineIndex;
    while (bulletIndex > 0 && !BULLET.test(lines[bulletIndex].text) && /^[ \t]+\S/.test(lines[bulletIndex].text)) bulletIndex -= 1;
    const continuation = (line) => line.text.trim() && !BULLET.test(line.text)
      && indentation(line.text) > indentation(lines[bulletIndex].text);
    if (BULLET.test(lines[bulletIndex].text) && lines.slice(bulletIndex + 1, lineIndex + 1).every(continuation)) {
      let endIndex = bulletIndex + 1;
      while (endIndex < lines.length && continuation(lines[endIndex])) endIndex += 1;
      const start = lines[bulletIndex].start;
      const end = lines[endIndex - 1].end;
      return { start, end, text: text.slice(start, end) };
    }
  }
  // A new prose line starts a new clause, even without sentence punctuation.
  const start = lines[lineIndex]?.start ?? section.start;
  const end = lines[lineIndex]?.end ?? section.end;
  const paragraph = text.slice(start, end);
  for (const sentence of new Intl.Segmenter('en', { granularity: 'sentence' }).segment(paragraph)) {
    const from = start + sentence.index;
    const to = from + sentence.segment.length;
    if (from <= offset && offset < to) {
      const trimmed = sentence.segment.trimEnd();
      return { start: from, end: from + trimmed.length, text: trimmed };
    }
  }
  return { start, end, text: text.slice(start, end) };
}

function normalizedWithOffsets(text) {
  let value = '';
  const starts = [];
  const ends = [];
  let offset = 0;
  for (const character of String(text)) {
    const normalized = character.normalize('NFKC').replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"');
    for (const char of normalized) {
      if (/\s/u.test(char)) {
        if (value && !value.endsWith(' ')) { value += ' '; starts.push(offset); ends.push(offset + character.length); }
        else if (value.endsWith(' ')) ends[ends.length - 1] = offset + character.length;
      } else {
        // One entry per UTF-16 unit of value, so value indexes (emoji are two units) map back correctly.
        value += char;
        for (let unit = 0; unit < char.length; unit += 1) { starts.push(offset); ends.push(offset + character.length); }
      }
    }
    offset += character.length;
  }
  if (value.endsWith(' ')) { value = value.slice(0, -1); starts.pop(); ends.pop(); }
  return { value, starts, ends };
}

export function normalizeQuote(text) { return normalizedWithOffsets(text).value; }

// An exact match first; otherwise a match after normalizing both sides the way
// normalizeQuote does (any Unicode space such as U+202F or U+00A0, and any run of
// whitespace, is one plain space), mapped back to offsets in the original text.
export function findQuote(text, quote) {
  if (typeof quote !== 'string' || !quote.trim()) return null;
  text = String(text);
  const position = text.indexOf(quote);
  if (position >= 0) return { start: position, end: position + quote.length, text: quote };
  const needle = normalizeQuote(quote);
  if (!needle) return null;
  const haystack = normalizedWithOffsets(text);
  const index = haystack.value.indexOf(needle);
  if (index < 0) return null;
  const start = haystack.starts[index];
  const end = haystack.ends[index + needle.length - 1];
  return { start, end, text: text.slice(start, end) };
}

// Degree clauses outside preferred sections: mandatory triggers and soft markers, by position within each part of a clause
// (split on ";" and sentence ends). A part is mandatory when a trigger comes before its first soft marker, unless a soft marker is the
// part's predicate ("… is a plus"). Attributive "a preferred graduation date" is not a soft marker.
const TRIGGER = /\b(?:must|required|(?:currently )?enrolled in)\b/i;
const SOFT = /\b(?:preferred|preferably|optional|nice.to.have|bonus|a plus|an advantage|advantageous|ideally|desired|desirable|not required|could (?:include|be required)|depending on the role)\b/i;
const ATTRIBUTIVE = /\b(?:a|an|the|with|our|your|their)\s+(?:preferred|desired)\s+(?=\w)/gi;
const SOFT_PREDICATE = /\b(?:is|are|would be|will be|considered)\s+(?:also\s+)?(?:a plus|preferred|desired|desirable|nice.to.have|a bonus|an advantage|advantageous|optional|not required|helpful|beneficial)\b/i;
function clauseWording(main) {
  const parts = main.replace(ATTRIBUTIVE, (match) => ' '.repeat(match.length)).split(/;|(?<=[.!?])\s+/);
  const mandatory = parts.some((part) => {
    const t = part.search(TRIGGER);
    const m = part.search(SOFT);
    return t >= 0 && (m < 0 || t < m) && !SOFT_PREDICATE.test(part);
  });
  return { mandatory };
}

// Parts of a clause split on line breaks, and on ";" and sentence ends outside parentheses, with offsets
// into the snapshot.
function clauseParts(clause) {
  const parts = [];
  let depth = 0;
  let from = 0;
  const text = clause.text;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '(') depth += 1;
    else if (char === ')') depth = Math.max(0, depth - 1);
    else if (char === '\n' || (depth === 0 && (char === ';' || (/[.!?]/.test(char) && /\s/.test(text[index + 1] ?? ''))))) {
      parts.push({ start: clause.start + from, end: clause.start + index + 1, text: text.slice(from, index + 1) });
      from = index + 1;
    }
  }
  if (from < text.length) parts.push({ start: clause.start + from, end: clause.start + text.length, text: text.slice(from) });
  return parts.filter((part) => part.text.trim());
}

// A soft marker counts only in the part(s) the quote covers; every covered part needs one. The range checked
// is the clause widened to the whole quote, so a quote running past the clause is checked over its full span.
// It is read in the section view, where <br>, block tags and <strong> boundaries are line breaks.
// A quote that covers no part cannot be placed, so it is not soft.
function quotedPartsAreSoft(text, clause, found) {
  const start = Math.min(clause.start, found.start);
  const end = Math.max(clause.end, found.end);
  const covered = clauseParts({ start, end, text: text.slice(start, end) })
    .filter((part) => part.start < found.end && found.start < part.end);
  return covered.length > 0 && covered.every((part) => SOFT.test(part.text.replace(ATTRIBUTIVE, ' ')));
}

export function validateCriterion(text, criterion, facts) {
  const found = findQuote(text, criterion?.quote);
  const base = { valid: false, reason: 'quote_not_found', section: null, clause: null, confirmedConflict: false };
  if (!found) return base;
  const raw = String(text);
  text = views(raw).clause;
  const section = segmentSections(raw).find((item) => item.start <= found.start && found.start < item.end)?.kind ?? 'unknown';
  let clause = clauseAt(raw, found.start);
  // A whole prose line may contain several sentences. Keep fragments and
  // partial wrapped bullets subject to the whole-clause check below.
  const lineStart = text.lastIndexOf('\n', found.start - 1) + 1;
  const nextLine = text.indexOf('\n', found.end);
  const lineEnd = nextLine < 0 ? text.length : nextLine;
  if (!BULLET.test(clause.text) && !clauseBody(text.slice(lineStart, found.start)).trim()
    && !text.slice(found.end, lineEnd).trim()) {
    clause = { start: lineStart, end: lineEnd, text: text.slice(lineStart, lineEnd) };
  }
  const result = { ...base, valid: true, reason: null, section, clause };
  // Parentheticals and attributive wording such as "Preferred Graduation Date"
  // do not make the main requirement optional. Check its own predicate instead.
  let main = clauseBody(clause.text);
  while (/\([^()]*\)/.test(main)) main = main.replace(/\([^()]*\)/g, '');
  const softWording = /\b(?:preferred|optional|nice.to.have|bonus(?: points)?|not required|a plus)\b\s*[.!?]?\s*$/i.test(main)
    || /\b(?:could (?:include|be required)|depending on the role)\b/i.test(main);
  if (criterion.key === 'degree') {
    // Degree only: heading detection can mislabel a section, so a degree conflict under a preferred heading
    // passes as non_mandatory only when every part of the clause that the quote covers carries an explicit
    // soft marker (parentheticals included). Otherwise it is held for a person (unclear), whatever the wording; it is never confirmed on
    // the label. Degree conflicts are confirmed only outside preferred sections, e.g. under Education headings.
    if (section === 'preferred') {
      const soft = criterion.status !== 'conflicts' || quotedPartsAreSoft(views(raw).section, clause, found);
      return { ...result, reason: soft ? 'non_mandatory' : 'soft_and_mandatory' };
    }
    if (softWording && !clauseWording(main).mandatory) return { ...result, reason: 'non_mandatory' };
  } else if (section === 'preferred' || softWording) return { ...result, reason: 'non_mandatory' };
  if (criterion.status !== 'conflicts') return result;
  const body = normalizeQuote(clauseBody(clause.text)).trim();
  const quote = normalizeQuote(clauseBody(blankTags(criterion.quote))).trim();
  if (found.end > clause.end || quote !== body) return { ...result, valid: false, reason: 'partial_clause' };
  const cited = (criterion.fact_ids ?? []).map((id) => facts.find((fact) => fact.id === id));
  const conflicting = cited.filter((fact) => ['lacks', 'constraint'].includes(fact?.polarity));
  if (!conflicting.length && cited.some((fact) => fact?.polarity === 'has')) return { ...result, reason: 'contradictory_fact' };
  if (!conflicting.length || cited.some((fact) => !fact || !['has', 'lacks', 'constraint'].includes(fact.polarity))) return { ...result, reason: 'missing_fact' };
  // The model decides whether the cited facts contradict this whole requirement.
  // Word overlap, degree levels and OR-branch semantics cannot validate that claim.
  return { ...result, confirmedConflict: true };
}
