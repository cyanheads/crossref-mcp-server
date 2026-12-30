/**
 * @fileoverview What an inline tag leaves behind when it is removed: a space, or nothing. Inline
 * emphasis is a word boundary, so it leaves a space only where the text would otherwise run
 * together (`separateWords`). Small caps are the exception. Publishers set in them the capitals of
 * a word or symbol, so the tag often stands inside one: `<scp>G</scp>od`, `A<scp>utopsy</scp>`,
 * `<scp>CD</scp>4`, `V617<scp>F</scp>`, `<scp>RNA</scp>s`. There it leaves nothing (`insideWord`).
 *
 * Every read ahead here covers a run of adjacent tags once, so a field costs time linear in its
 * length.
 * @module services/crossref/inline-separator
 */

import { INLINE_ELEMENTS } from './markup-elements.js';

/** One tag as the markup passes read it, however the deposit wrote it. */
export interface Tag {
  readonly close: boolean;
  /** Whether the deposit escaped it into its text. */
  readonly escaped: boolean;
  /** The local name, in lower case. */
  readonly name: string;
  readonly selfClose: boolean;
}

/** Letters and digits in any script — Latin, CJK, Greek — not just ASCII `\w`. */
const WORD_CHAR = /[\p{L}\p{N}]/u;

/**
 * The marks a sentence ends on. Text resumes after one rather than continuing through it, so a
 * word that follows one is a new word however tightly the deposit packs it.
 */
const SENTENCE_END = /[.:?!]/;

/**
 * A decimal point, with the whole part before it, which a tag can stand between. Four digits are
 * more likely a year, which a reference puts a point after (`1986.<b>49</b>`).
 */
const DECIMAL_POINT = /(?<!\d)\d{1,3}(?:<[^<>]*>)?\.$/;

/** How far back from the point `DECIMAL_POINT` is read, which bounds what each tag costs. */
const DECIMAL_REACH = 40;

/**
 * A word boundary leaves a space only where the text would otherwise run together: between two
 * word characters, or where a sentence ends and the next word begins. `start` and `end` are the
 * offsets of what is removed.
 *
 * The first case is why an italic journal title followed by a comma closes up instead of gaining
 * a stray space before it. The second is why a heading a publisher marks with `<bold>` rather
 * than `<title>` keeps the space that separates it from the sentence before —
 * `…effectiveness of MOC.<bold>Methods</bold>` is two sentences, not one word. Only a following
 * word character earns the space, so a tag between a period and a bracket still closes up. A
 * digit after a decimal point is the rest of the number (`0<i>.</i>12 eV`), not a new sentence.
 */
function separateWords(text: string, start: number, end: number): string {
  const before = text.charAt(start - 1);
  const after = text.charAt(end);
  if (!WORD_CHAR.test(after)) return '';
  if (
    before === '.' &&
    /\d/.test(after) &&
    DECIMAL_POINT.test(text.slice(Math.max(0, start - DECIMAL_REACH), start))
  ) {
    return '';
  }
  return WORD_CHAR.test(before) || SENTENCE_END.test(before) ? ' ' : '';
}

/** Elements whose name alone says small caps. */
const SMALL_CAPS_ELEMENTS = new Set(['scp', 'sc']);

/**
 * Whether a tag is small caps by its own name and attributes. A `span` is when its class or style
 * says so. `styled-content` is JATS's element for any styling: Wiley writes `style="fixed-case"` on
 * it, in an abstract, around the capitals its titles put in `<scp>`, and the same capitals reach
 * some records with no attribute at all.
 */
function isSmallCaps(source: string, name: string): boolean {
  if (SMALL_CAPS_ELEMENTS.has(name)) return true;
  if (name === 'span') return /small-?caps/i.test(source);
  return (
    name === 'styled-content' && (!source.includes('=') || /fixed-case|small-?caps/i.test(source))
  );
}

/** Any tags side by side, deposited or escaped. */
const TAGS = '(?:<[^<>]*>|&lt;(?:[^<>&]|&(?![lg]t;))*&gt;)*';

/** A letter with its accents, and the tags between it and the next character (capture 2). */
const letterAndTags = (letter: string, flags: string) =>
  new RegExp(String.raw`(${letter})\p{M}*(${TAGS})`, flags);
const CAPITAL = letterAndTags(String.raw`\p{Lu}`, 'uy');
/** In either case, for a letter a title-casing style capitalized. */
const SUFFIX = letterAndTags(String.raw`s|\p{Script=Greek}`, 'iuy');

const GREEK = /\p{Script=Greek}/u;

/** A letter and the letter or digit after it, through any tags between them. */
const WORD_OF_TWO = new RegExp(String.raw`\p{L}\p{M}*${TAGS}[\p{L}\p{N}]`, 'uy');

/**
 * The nouns a single letter names. `hepatitis<scp>C</scp>virus` and `in<scp>G</scp>ermany` have the
 * same shape, a deposit having lost the space on both sides of one and before the other, so nothing
 * but the word after the capital says whether it completes it. These are the ones deposits write
 * that way; none of them makes a word with a capital in front of it.
 */
const LETTERED_NOUN =
  /(?:cells?|virus(?:es)?|receptors?|phases?|types?|mouse|mice)(?![\p{L}\p{M}])/iuy;

/** Inline tags side by side that all open, or all close. */
const inlineRun = (slash: '' | '/') => {
  const name = String.raw`${slash}(?:[a-z][\w.-]*:)?(?:${INLINE_ELEMENTS.join('|')})`;
  return new RegExp(
    String.raw`(?:<${name}(?:\s[^<>]*)?>|&lt;${name}(?:\s(?:[^<>&]|&(?![lg]t;))*)?&gt;)*`,
    'iy',
  );
};
const OPENERS = inlineRun('');
const CLOSERS = inlineRun('/');

/** Match a sticky pattern at one offset. */
function matchAt(pattern: RegExp, text: string, offset: number): RegExpExecArray | null {
  pattern.lastIndex = offset;
  return pattern.exec(text);
}

/** The letter `pattern` finds at `offset` and what stands past it, or undefined when it finds none. */
function readLetter(pattern: RegExp, text: string, offset: number) {
  const match = matchAt(pattern, text, offset);
  if (!match) return;
  const [whole, letter = '', tags = ''] = match;
  return { letter, tags, next: text.charAt(offset + whole.length) };
}

/**
 * Whether the text at `end` can continue the one capital before `start`: that capital is not the
 * last of several letters, and what follows is not a noun it names.
 */
export function continuesCapital(text: string, start: number, end: number): boolean {
  return (
    /\p{Lu}/u.test(text.charAt(start - 1)) &&
    !/[\p{L}\p{M}\p{N}]/u.test(text.charAt(start - 2)) &&
    !matchAt(LETTERED_NOUN, text, end)
  );
}

/**
 * Whether the letter at `end` completes the small caps closed before it at `start`: the `s` of a
 * plural (`RNAs`), or a Greek letter that names one of a family (`PPARγ`, `NFκB`). An `s` with a
 * letter after it opens a word, and so does a Greek letter with a Greek one after it.
 */
export function completesSmallCaps(text: string, start: number, end: number): boolean {
  if (!WORD_CHAR.test(text.charAt(start - 1))) return false;
  const at = readLetter(SUFFIX, text, end);
  if (!at) return false;
  return GREEK.test(at.letter) ? !GREEK.test(at.next) : !/\p{L}/u.test(at.next);
}

/**
 * Whether the letter at `end`, where a title-casing style capitalizes the first one after a tag,
 * reads as the inside of a word in capitals only for that: a lower-case letter follows it, or no
 * letter does. `N` in `</Scp>NA` was deposited, and so was a letter with a tag of its own.
 */
export function isStyledCapital(text: string, end: number): boolean {
  const at = readLetter(CAPITAL, text, end);
  if (!at) return false;
  return (at.tags === '' && /\p{Ll}/u.test(at.next)) || !/\p{L}/u.test(at.next);
}

/**
 * Whether a small-caps boundary falls inside one word or symbol:
 *
 * - between a capital that stands alone and the letters after it, unless they are a noun the
 *   capital names (`C virus`) or a second capital opens a word of its own (`D Cemetery`);
 * - between small caps ending in a capital and the digit after them (`CD4`);
 * - between small caps and the lower-case letter that completes them (`RNAs`, `PPARγ`). A capital
 *   `S` there can be an author's initial, as reference lists set it (`SMITH S`);
 * - between a digit and small caps that are one capital (`CYP3A4`, `V617F`), unless a letter
 *   follows it (`2004 National`). A Greek letter after a Latin capital names a chain of the same
 *   molecule (`IL‐2Rα`), so it does not count as one.
 */
function insideWord(text: string, start: number, end: number, close: boolean): boolean {
  const before = text.charAt(start - 1);
  const after = text.charAt(end);
  if (close && /\p{Ll}/u.test(after) && completesSmallCaps(text, start, end)) return true;
  if (/\p{N}/u.test(before)) {
    const one = close ? undefined : readLetter(CAPITAL, text, end);
    if (!one || !/^(?:<|&lt;)\//.test(one.tags)) return false;
    return !/\p{L}/u.test(one.next) || (GREEK.test(one.next) && !GREEK.test(one.letter));
  }
  if (/\p{N}/u.test(after)) return close && /\p{Lu}/u.test(before);
  if (!continuesCapital(text, start, end)) return false;
  if (/\p{Ll}/u.test(after)) return true;
  const second = readLetter(CAPITAL, text, end);
  return second !== undefined && !/\p{Ll}/u.test(second.next);
}

/** Where the run of tags a small-caps tag stands in begins and ends. */
interface SmallCapsBoundary {
  readonly end: number;
  /** Whether an earlier small-caps tag of the same run already spoke for it. */
  readonly settled: boolean;
  readonly start: number;
}

/**
 * Read the removed inline tags of one field in document order, and give the boundary of each that
 * is small caps; undefined for any other. A closing tag is small caps when the opener it closes
 * was, deposited and escaped tags pairing apart.
 *
 * Inline tags that open together, or close together, are one boundary, decided by the text at its
 * two ends: `species of<i><scp>D</scp>imophora</i>` has the gap that `of<scp>D</scp>imophora` has.
 */
export function smallCapsReader(
  text: string,
): (source: string, tag: Tag, offset: number) => SmallCapsBoundary | undefined {
  const open = new Map<string, boolean[]>();
  let run = { start: 0, end: -1, close: false };
  let settledTo = -1;
  return (source, { close, escaped, name, selfClose }, offset) => {
    const start = offset === run.end && close === run.close ? run.start : offset;
    run = { start, end: offset + source.length, close };
    const key = escaped ? `&${name}` : name;
    const openers = open.get(key) ?? [];
    open.set(key, openers);
    const smallCaps = (close ? openers.pop() : undefined) ?? isSmallCaps(source, name);
    if (!close && !selfClose) openers.push(smallCaps);
    if (!smallCaps) return;
    if (offset < settledTo) return { start, end: settledTo, settled: true };
    const pattern = close ? CLOSERS : OPENERS;
    matchAt(pattern, text, run.end);
    settledTo = pattern.lastIndex;
    return { start, end: settledTo, settled: false };
  };
}

/**
 * The separator each removed inline tag of `text` leaves, given the tags in document order. A
 * comma before small caps is a lost space when a word follows it (`Acapulco,<scp>M</scp>exico`),
 * and part of the name when one letter does (`poly(<scp>D</scp>,<scp>L</scp>‐lactic acid)`).
 */
export function inlineSeparators(
  text: string,
): (source: string, tag: Tag, offset: number) => string {
  const read = smallCapsReader(text);
  return (source, tag, offset) => {
    const boundary = read(source, tag, offset);
    if (!boundary) return separateWords(text, offset, offset + source.length);
    const { start, end, settled } = boundary;
    if (settled || insideWord(text, start, end, tag.close)) return '';
    if (!tag.close && text.charAt(start - 1) === ',' && matchAt(WORD_OF_TWO, text, end)) return ' ';
    return separateWords(text, start, end);
  };
}
