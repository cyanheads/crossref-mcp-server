/**
 * @fileoverview The editor's label Crossref prints for a work with no editor. Its citation renderer
 * takes the missing name for a blank one and keeps the words a style puts around it: MLA reads
 * `Science, edited by , vol. 337`, APA opens a work without authors `(Ed.). (2010). News`, AMA reads
 * `. , ed. Science`. One style in three does it to an ordinary article, and nearly every one to a
 * work with no authors, which the styles open with its editors instead.
 *
 * What is left of the label is taken out with the punctuation that belonged to it. A caller applies
 * this to a work it knows to have no editor: `Moyar, Dean, ed.` is a label with its name. A
 * publisher can also deposit the word inside an author's name (`Mrkvicová (ed.)`), where it is the
 * only record that the person edited the work. No style prints a blank label among the authors: it
 * opens the citation in their place, or follows the title. A few styles print the title first and the
 * authors after it, so past the title a label right after a name stays too.
 * @module services/crossref/blank-editor
 */

const NOUN = String.raw`(?:editors?|eds?|éds?|hrsg)(?!\p{L})\.?`;
const EDITED_BY = String.raw`(?:edited|translated)\s+by(?!\p{L})`;

/**
 * The noun where a name could stand. One missing editor makes it singular, and it is in lower case,
 * which no name is: an author can be called Ed, or `Editors`, as `10.5070/cj8.59676` has it.
 */
const BARE_NOUN = String.raw`(?-i:editor|ed|éd|[Hh]rsg)(?!\p{L})`;

/** `BARE_NOUN` with the mark that makes it a label of its own. */
const BARE = String.raw`${BARE_NOUN}(?:\.|(?=\s*[,:–-]))`;

/** A label alone in brackets, with the comma that followed the name or not: `(ed.)`, `(, Ed.)`. */
const BRACKETED = String.raw`[([](?:\s*,)?\s*(?:${NOUN}|${EDITED_BY})\s*[)\]]`;

/** The number of a numbered style, set or not, with nothing of the work before it. */
const NUMBER = String.raw`(?:\[\d+\]\.?|\(\d+\)|〔\d+〕|\d+[.)-]?)`;

/** A label where the names of a work open its citation: `(Ed.). `, `, editor. `, `1. ed. `. */
const OPENING = new RegExp(
  String.raw`^\s*(?:(${NUMBER})(?=[\s,([])\s*)?(?:${BRACKETED}|,\s*${NOUN}|${BARE})\s*[.,:–-]?\s*`,
  'iu',
);

/**
 * A label past the names, which only what stands beside it shows to be blank: brackets with nothing else
 * in them, a comma that follows no word, `in` before it, or a mark right after `edited by`. After a
 * comma that a name can follow, as in a style that opens with the title, it is a `BARE` one or
 * `Ed.,`, and after plain text it is `edited by` alone, since a title can end in the noun (`Letter to
 * the Editor. , ed. Science`). A run of spaces is read from its first, once, so a long one costs one
 * scan.
 */
const WITHIN = new RegExp(
  [
    String.raw`(?<!\s)\s*${BRACKETED}`,
    String.raw`(?<!\s)\s+,\s*${NOUN}`,
    String.raw`(?<=[.)\]”’"]),\s*(?:${BARE}|Ed\.(?=,))`,
    String.raw`(?<=\bin:?,?)\s+${BARE}`,
    String.raw`(?:,|(?<=[”’"]))\s+${BARE_NOUN}\.?(?=\s+[.,])`,
    String.raw`(?:,|(?<![\s,]))\s+${EDITED_BY}(?=\s+[.,])`,
    String.raw`(?<!\s)\s+${EDITED_BY}(?=[.,])`,
  ].join('|'),
  'giu',
);

/** An initial that ends a name: `Peter C.`. */
const INITIAL = /(?<!\p{L})\p{Lu}\.$/u;

/** A word, of a name or not, but not the `in` or `by` that a name follows. */
const WORD = /(?<!(?<!\p{L})(?:in|by))(?<=\p{L})$/iu;

/** Text that ends a clause already, inside a closing quote or not. */
const CLAUSE_END = /[.,:;?!][”’"]?$/;

/** Whether `text`, a title for one, holds what would be read as a blank label. */
export function holdsBlankLabel(text: string): boolean {
  return OPENING.test(text) || labelFrom(text, 0) !== null;
}

/**
 * Whether a citation opens with what is a blank label on a work without authors. On one that has
 * some it is the first author's name as deposited: `(eds), M. Kochsiek and M. Gläser`, as
 * `10.1088/0957-0233/11/7/704` has it.
 */
export function opensWithLabel(citation: string): boolean {
  return OPENING.test(citation);
}

/**
 * A citation of a work without editors, less every label printed for the missing ones. `titles` are
 * those of the work and `containerTitles` those of what holds it, which show where the names end. A
 * citation that prints neither keeps every label past its opening. One at the opening comes out only
 * where `hasAuthor` is `false`; `undefined` is a work whose authors were not asked for.
 */
export function dropBlankEditor(
  citation: string,
  titles: readonly string[],
  containerTitles: readonly string[],
  hasAuthor: boolean | undefined,
): string {
  const text =
    hasAuthor === false
      ? citation.replace(OPENING, (_, number?: string) => (number ? `${number} ` : ''))
      : citation;
  const start = firstTitle(text, titles) ?? firstTitle(text, containerTitles);
  if (start === undefined) return text;
  const holders = [...titles, ...containerTitles].map((title) => lettersOf(title).letters);
  let rest = text.slice(start);
  let read = 0;
  for (let label = labelFrom(rest, 0); label !== null; label = labelFrom(rest, read)) {
    const before = rest.slice(0, label.index);
    const end = label.index + label[0].length;
    if (followsName(before, label[0], holders)) read = end;
    else rest = join(before, label[0], rest.slice(end));
  }
  return text.slice(0, start) + rest;
}

/** The first label past the names in `text`, from `offset` on. */
function labelFrom(text: string, offset: number): RegExpExecArray | null {
  WITHIN.lastIndex = offset;
  return WITHIN.exec(text);
}

/**
 * Whether a label is part of the name before it: `Title / O. Bertrand (Eds.), Coimbra`. Such a label
 * is in brackets, with no comma, after a word or an initial, or it follows an initial and a comma.
 * Right after the end of a title, given in `holders` as `lettersOf` it, it is blank. After any other
 * word nothing tells it from a name's, so it stays.
 */
function followsName(before: string, label: string, holders: readonly string[]): boolean {
  const tail = before.slice(-2 * TITLE_REACH);
  const bracketed = /^\s*[([](?!\s*,)/.test(label);
  const named = INITIAL.test(tail)
    ? bracketed || label.startsWith(',')
    : bracketed && WORD.test(tail);
  if (!named) return false;
  const { letters } = lettersOf(tail);
  return !holders.some((title) => title !== '' && letters.endsWith(title.slice(-TITLE_REACH)));
}

/**
 * How much of a title is looked for, in letters and digits. A style can print its own short form of
 * the rest, and this much of one is not found among names.
 */
const TITLE_REACH = 20;

/** Where the first of `titles` starts in `text`, whatever case and punctuation the style gave it. */
function firstTitle(text: string, titles: readonly string[]): number | undefined {
  const { letters, offsets } = lettersOf(text);
  const starts = titles.flatMap((title) => {
    const wanted = lettersOf(title).letters.slice(0, TITLE_REACH);
    if (wanted === '') return [];
    for (let at = letters.indexOf(wanted); at !== -1; at = letters.indexOf(wanted, at + 1)) {
      const start = offsets[at] as number;
      // A short title (`Art`) can sit inside a name (`Bart`), so it has to start a word.
      if (!/[\p{L}\p{N}]$/u.test(text.slice(Math.max(0, start - 2), start))) return [start];
    }
    return [];
  });
  return starts.length > 0 ? Math.min(...starts) : undefined;
}

/** The letters and digits of `text` in lower case, with the offset in `text` each comes from. */
function lettersOf(text: string): { letters: string; offsets: number[] } {
  let letters = '';
  const offsets: number[] = [];
  for (const { 0: char, index } of text.matchAll(/[\p{L}\p{N}]/gu)) {
    const lower = char.toLowerCase();
    letters += lower;
    for (let i = 0; i < lower.length; i++) offsets.push(index);
  }
  return { letters, offsets };
}

/**
 * The text either side of a label, with one mark between them. The mark after the label closes the
 * clause unless the text before it is closed already; `edited by` between a full stop and a comma
 * opened a sentence of its own, so there the comma stays. A label that closed the clause with its
 * own full stop (`Title , editor. Science`) leaves that stop behind.
 */
function join(before: string, label: string, after: string): string {
  const left = before.trimEnd();
  const [, mark = '', right = ''] = /^\s*([.,;]?)\s*([\s\S]*)$/.exec(after) ?? [];
  if (/\bin:?,?$/i.test(left)) return `${left.replace(/,$/, '')} ${right}`;
  if (!CLAUSE_END.test(left)) {
    const closed = mark || (/[a-zé]\.$/i.test(label) ? '.' : '');
    return `${left}${closed} ${right}`;
  }
  if (mark === ',' && left.endsWith('.') && /by$/i.test(label)) {
    return `${left.slice(0, -1)}, ${right}`;
  }
  return `${left} ${right}`;
}
