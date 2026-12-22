/**
 * @fileoverview A journal title or funder name as a caller types it, against the one Crossref
 * holds: the respellings worth searching once a query matched nothing, and whether two names are
 * the same name. The two pull apart on purpose. Crossref matches accents and word breaks, so a
 * respelling keeps them; the comparison drops them, along with everything a respelling changes, so
 * the typed query still compares equal to the record a respelling found.
 * @module services/crossref/name-query
 */

import { collapseWhitespace } from './markup-text.js';

/** How one name-search route holds what a typed name can spell another way. */
export type NameSpelling = {
  /** The apostrophes its records hold, the one to try first leading; a space where it dropped them. */
  readonly apostrophes: readonly string[];
  /** A typed character that stands for an apostrophe in no record of the route. */
  readonly unmatchable: RegExp;
  /**
   * Which reading of dotted initials to try first. A journal title holds `U.S.` as `U S`, which
   * `U.S.` matches as typed; a funder name holds it as `US`, which only `US` does.
   */
  readonly initials: 'dotted' | 'joined';
};

export const JOURNAL_SPELLING: NameSpelling = {
  apostrophes: ['\u2019', ' '],
  unmatchable: /['`\u00b4\u201b\u2032\uff07]/,
  initials: 'dotted',
};

export const FUNDER_SPELLING: NameSpelling = {
  apostrophes: ["'", '\u2019'],
  unmatchable: /[`\u00b4\u201b\u2032\uff07]/,
  initials: 'joined',
};

/** The respellings of one query. */
export type Respellings = {
  /** The queries to send, in order, until one matches. */
  readonly queries: readonly string[];
  /**
   * The query under each apostrophe the route's records hold. Records spelled one way are not
   * found by another, so whichever of these went unsent names records the answer leaves out.
   */
  readonly byApostrophe: readonly string[];
};

/** The most respellings one name search sends. */
const RESPELLING_LIMIT = 2;

/**
 * Every character typed for an apostrophe: straight, backtick, acute, the quotation marks, prime,
 * full-width, and the modifier letters transliterated names use.
 */
const APOSTROPHES = /['`\u00b4\u2018\u2019\u201b\u2032\uff07\u02b9\u02bb-\u02bf]/g;

/**
 * Format characters, which show nothing and match nothing: zero-width spaces, soft hyphens,
 * direction marks. The two joiners are spelling in Persian and Indic names, where Crossref matches
 * them, so those go only after a Latin letter.
 */
const INVISIBLE = /(?![\u200c\u200d])\p{Cf}|(?<=\p{Script=Latin})[\u200c\u200d]+/gu;

/**
 * Two to eleven dotted initials, spaced or not (`U.S.`, `U. S.`, `e.V.`), the last with or without
 * its dot. The capture is a letter or digit written straight after the run (`W.K.Kellogg`).
 */
const INITIALS =
  /(?<![\p{L}\p{N}])\p{L}\.(?:(?: ?\p{L}\.){1,9}(?:\p{L}(?![\p{L}\p{N}]))?|\p{L}(?![\p{L}\p{N}]))(?=([\p{L}\p{N}])?)/gu;

const COMBINING_ACCENTS = /[\u0300-\u036f]/g;
const NAME_WORDS = /[\p{L}\p{N}\p{M}]+/gu;

/** Whether `text` holds a letter or digit of any script. */
export function hasLetterOrDigit(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

/**
 * Whether `query` can name a record: it holds a letter, a digit, or a symbol. Crossref indexes
 * symbols as words, so `®` finds the titles that hold it, but it matches nothing for an emoji or
 * for punctuation, and answers some punctuation (`---`) with its whole index.
 */
export function canNameRecord(query: string): boolean {
  return hasLetterOrDigit(query) || /(?!\p{Emoji_Presentation})\p{So}/u.test(query);
}

/** `query` in standard characters, less the words with no letter or digit, such as `&`. */
function plainWords(query: string, initials: NameSpelling['initials']): string {
  const plain = collapseWhitespace(query.replace(INVISIBLE, '').normalize('NFKC'));
  const read =
    initials === 'joined'
      ? plain.replace(
          INITIALS,
          (run, next: string | undefined) => run.replace(/[. ]/g, '') + (next ? ' ' : ''),
        )
      : plain;
  return read.split(' ').filter(hasLetterOrDigit).join(' ');
}

/**
 * The respellings to search once `query` as typed matched nothing. The apostrophe the caller typed
 * leads where the route's records can hold it: a name copied from a record fails on its `&` alone.
 * The other reading of the initials comes last. One equal to `query`, or left with no letter or
 * digit, is no new question and is not among them.
 */
export function respellings(query: string, spelling: NameSpelling): Respellings {
  const other: NameSpelling['initials'] = spelling.initials === 'joined' ? 'dotted' : 'joined';
  const marked = query.replace(APOSTROPHES, "'");
  // Replaced ahead of NFKC, which reads an acute accent typed for an apostrophe as a space.
  const underEach = marked.includes("'")
    ? spelling.apostrophes.map((mark) => marked.replaceAll("'", mark))
    : [query];
  const spelled = spelling.unmatchable.test(query) ? underEach : [query, ...underEach];
  const isNew = (form: string) => form !== query && form !== '';
  const queries = [spelling.initials, other].flatMap((initials) =>
    spelled.map((form) => plainWords(form, initials)).filter(isNew),
  );
  return {
    queries: [...new Set(queries)].slice(0, RESPELLING_LIMIT),
    byApostrophe:
      underEach.length > 1
        ? [...new Set(underEach.map((form) => plainWords(form, spelling.initials)).filter(isNew))]
        : [],
  };
}

/**
 * What is left of a name once case, accents, punctuation, spacing, and a leading "The" are set
 * aside and `&` is read as "and"; empty for a name with no letter or digit. Upper case is the fold
 * because it is the one direction in which both sigmas, both Turkish i's, and `ß` and `ss` meet.
 * Only the accents of U+0300–036F go: the scripts that write vowels as combining marks tell names
 * apart by them.
 */
export function nameKey(name: string): string {
  const words =
    name
      .replace(APOSTROPHES, '')
      .normalize('NFKD')
      .replace(COMBINING_ACCENTS, '')
      .replaceAll('&', ' and ')
      .toUpperCase()
      .match(NAME_WORDS) ?? [];
  return words.slice(words.length > 1 && words[0] === 'THE' ? 1 : 0).join('');
}
