/**
 * @fileoverview A journal title, funder name, or member name as a caller types it, against the one
 * Crossref holds: the respellings worth searching once a query matched nothing, the other spellings
 * of an apostrophe once one matched, and whether two names are the same name. The first two and the last
 * pull apart on purpose. Crossref matches accents and word breaks, so a respelling keeps them; the
 * comparison drops them, along with everything a respelling changes, so the typed query still
 * compares equal to the record a respelling found.
 * @module services/crossref/name-query
 */

import { collapseWhitespace } from './markup-text.js';

/** How one name-search route holds what a typed name can spell another way. */
export type NameSpelling = {
  /**
   * What its records hold for an apostrophe, commonest first: a character, a space, or nothing
   * where the mark was dropped. One query finds the records of one spelling and no other.
   */
  readonly apostrophes: readonly string[];
  /**
   * A typed character that is not worth sending in a respelling: `apostrophes` covers whatever it
   * finds. Crossref reads a backtick, an acute accent, and a prime as a space, in a query and in
   * the few records that hold one, and no record is known to hold the others.
   */
  readonly unmatchable: RegExp;
  /**
   * The readings of dotted initials to try, in order. A journal title holds `U.S.` as `U S`, which
   * `U.S.` matches as typed; a funder name holds it as `US`, which only `US` does. A member's name
   * holds most of them in a form no query matches, the name copied whole included (`U.S. Fish and
   * Wildlife Service`), so there they are left out.
   */
  readonly initials: readonly Initials[];
  /**
   * Whether a name typed with "and", or the "und" of a German house, is also looked for without the
   * word. Crossref matches no query on `&`, and matches no name that holds one on the word, so only
   * the query without either finds it.
   */
  readonly ampersands: boolean;
};

type Initials = 'dotted' | 'joined' | 'omitted';

export const JOURNAL_SPELLING: NameSpelling = {
  apostrophes: ['\u2019', ' ', '', '\u02bc'],
  unmatchable: /['`\u00b4\u201b\u2032\uff07]/,
  initials: ['dotted', 'joined'],
  ampersands: false,
};

export const FUNDER_SPELLING: NameSpelling = {
  apostrophes: ["'", '\u2019', '', ' '],
  unmatchable: /[`\u00b4\u201b\u2032\uff07]/,
  initials: ['joined', 'dotted'],
  ampersands: false,
};

export const MEMBER_SPELLING: NameSpelling = {
  apostrophes: ["'", '\u2019'],
  unmatchable: /[`\u00b4\u201b\u2032\uff07]/,
  initials: ['joined', 'omitted'],
  ampersands: true,
};

/**
 * How many of a route's `apostrophes`, from the first, are common. Of the possessives read, they
 * hold 266 of 285 in journal titles, 346 of 360 in funder names, and all 66 in member names, so a
 * list page is checked against these alone.
 */
const COMMON_APOSTROPHES = 2;

/** An answered query with its apostrophe spelled as other records hold it. */
type OtherApostrophe = {
  readonly query: string;
  /** Whether the spelling is a common one on its route. */
  readonly common: boolean;
};

/**
 * The most queries one name search sends beside the one typed, to find a match and then to check
 * the spellings the match left out: one for each way a route spells an apostrophe.
 */
export const RESPELLING_LIMIT = 4;

/**
 * Every character typed for an apostrophe: straight, backtick, acute, the quotation marks, prime,
 * full-width, and the modifier letters transliterated names use.
 */
const APOSTROPHES = /['`\u00b4\u2018\u2019\u201b\u2032\uff07\u02b9\u02bb-\u02bf]/g;

/**
 * The gap before a possessive `s` cut from its word, which is how most journal titles hold one
 * (`Women s Health`). A capital counts only after a word that ends in one (`WOMEN S HEALTH`): in
 * the names Crossref holds, `S` after a lower-case word is a middle initial or a series letter
 * (`James S McDonnell`, `Ecological Chemistry and Engineering S`). A single letter before either
 * (`T S Eliot`) or an ampersand after it (`S&T`) makes it an initial too.
 */
const POSSESSIVE_GAP =
  /(?<=[\p{L}\p{M}]{2})\s+(?=s(?![\p{L}\p{N}.&]))|(?<=[\p{L}\p{M}]\p{Lu})\s+(?=S(?![\p{L}\p{N}.&]))/gu;

/**
 * A French or Italian article elided onto its word (`L'Homme`, `d'Ivoire`). No record is known to
 * drop this mark: `LHomme` matches nothing, and `DEvolution` matches another word.
 */
const ELIDED_ARTICLE = /(?<![\p{L}\p{M}\p{N}])[dl]'(?=\p{L}[\p{L}\p{M}])/iu;

/** What Crossref reads as a space, so that a query holding one is already the spaced spelling. */
const READ_AS_SPACE = /[`\u00b4\u2032]/g;

/**
 * An apostrophe that ends a word, which Crossref drops: `Nurses'`, `Nurses\u2019`, and `Nurses`
 * match the same records.
 */
const WORD_END_APOSTROPHE = /['\u2019](?![\p{L}\p{N}])/gu;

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

/**
 * `query` in standard characters, less the words with no letter or digit, such as `&`. An
 * apostrophe standing alone is such a word, though Unicode counts U+02BC as a letter.
 */
function plainWords(query: string, initials: Initials): string {
  const plain = collapseWhitespace(query.replace(INVISIBLE, '').normalize('NFKC'));
  const read =
    initials === 'dotted'
      ? plain
      : plain.replace(
          INITIALS,
          (run, next: string | undefined) =>
            (initials === 'joined' ? run.replace(/[. ]/g, '') : '') + (next ? ' ' : ''),
        );
  return read
    .split(' ')
    .filter((word) => hasLetterOrDigit(word.replace(APOSTROPHES, '')))
    .join(' ');
}

/** `query` less each "and" or "und" between two words, where a route's records can hold `&` for it. */
export function withoutAnd(query: string, { ampersands }: NameSpelling): string {
  if (!ampersands) return query;
  const words = query.split(/\s+/);
  return words
    .filter((word, i) => i === 0 || i === words.length - 1 || !/^(?:and|und)$/i.test(word))
    .join(' ');
}

/** `form` as a respelling sends it. */
const respelled = (form: string, initials: Initials, spelling: NameSpelling) =>
  withoutAnd(plainWords(form, initials), spelling);

/** `query` with every apostrophe, and the gap a possessive `s` was cut at, written as `'`. */
const withApostrophes = (query: string) =>
  query.replace(APOSTROPHES, "'").replace(POSSESSIVE_GAP, "'");

/** Whether `query` holds an apostrophe, typed or cut out of a possessive. */
export function hasApostrophe(query: string): boolean {
  return withApostrophes(query).includes("'");
}

/**
 * `query` under each spelling of the route that a record can hold it in, commonest first; empty
 * when it has no apostrophe.
 */
function underEachApostrophe(query: string, { apostrophes }: NameSpelling): string[] {
  const marked = withApostrophes(query);
  if (!marked.includes("'")) return [];
  const marks = ELIDED_ARTICLE.test(marked)
    ? apostrophes.filter((mark) => mark !== '')
    : apostrophes;
  return marks.map((mark) => marked.replaceAll("'", mark));
}

const asCrossrefReads = (query: string) =>
  query.replace(READ_AS_SPACE, ' ').replace(WORD_END_APOSTROPHE, '');

/** Whether two queries differ only in what Crossref reads the same way, so one answers both. */
export function asksTheSame(a: string, b: string): boolean {
  return collapseWhitespace(asCrossrefReads(a)) === collapseWhitespace(asCrossrefReads(b));
}

/**
 * The respellings to search once `query` as typed matched nothing, in order, until one matches.
 * The apostrophe the caller typed leads where the route's records can hold it: a name copied from
 * a record fails on its `&` alone. The second reading of the initials comes last. One that asks
 * Crossref what `query` did, or is left with no letter or digit, is not among them.
 */
export function respellings(query: string, spelling: NameSpelling): readonly string[] {
  // Replaced ahead of NFKC, which reads an acute accent typed for an apostrophe as a space.
  const underEach = underEachApostrophe(query, spelling);
  const spelled = spelling.unmatchable.test(query) ? underEach : [query, ...underEach];
  const forms = spelling.initials.flatMap((initials) =>
    spelled.map((form) => respelled(form, initials, spelling)),
  );
  // Spacing is compared as typed: putting it in standard form is a respelling of its own.
  const asked = [query, ...forms].map(asCrossrefReads);
  return forms
    .filter((form, i) => form !== '' && asked.indexOf(asCrossrefReads(form)) === i + 1)
    .slice(0, RESPELLING_LIMIT);
}

/**
 * The other ways `matched`, the spelling of `query` that Crossref answered, can write its
 * apostrophe, commonest first. The records spelled in one of them are missing from that answer.
 * Only the apostrophe changes: initials stay as `matched` reads them, and so do the words it kept.
 */
export function otherApostrophes(
  query: string,
  matched: string,
  spelling: NameSpelling,
): readonly OtherApostrophe[] {
  const underEach = underEachApostrophe(query, spelling);
  // Undefined where the query answered as typed, whose words are then left as they are.
  const initials =
    matched === query
      ? undefined
      : spelling.initials.find((reading) =>
          [query, ...underEach].some((form) => respelled(form, reading, spelling) === matched),
        );
  const forms = underEach.map((form) =>
    initials === undefined ? collapseWhitespace(form) : respelled(form, initials, spelling),
  );
  return forms.flatMap((form, i) =>
    form === '' || [matched, ...forms.slice(0, i)].some((asked) => asksTheSame(asked, form))
      ? []
      : [{ query: form, common: i < COMMON_APOSTROPHES }],
  );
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
