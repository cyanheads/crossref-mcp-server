/**
 * @fileoverview The editor's label Crossref prints for a work with no editor. Its citation renderer
 * takes the missing name for a blank one and keeps the words a style puts around it: MLA reads
 * `Science, edited by , vol. 337`, APA opens a work without authors `(Ed.). (2010). News`, AMA reads
 * `. , ed. Science`. One style in three does it to an ordinary article, and nearly every one to a
 * work with no authors, which the styles open with its editors instead.
 *
 * What is left of the label is taken out with the punctuation that belonged to it. A caller applies
 * this to a work it knows to have no editor: `Moyar, Dean, ed.` is a label with its name.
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
 * A label further on, which only what stands beside it shows to be blank: brackets with nothing else
 * in them, a comma that follows no word, `in` before it, or a mark right after `edited by`. After a
 * comma that a name can follow (`Lucas, Richard E., Ed Diener`) it is a `BARE` one or `Ed.,`, and
 * after plain text it is `edited by` alone, since a title can end in the noun (`Letter to the
 * Editor. , ed. Science`). A run of spaces is read from its first, once, so a long one costs one scan.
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
  'iu',
);

/** Text that ends a clause already, inside a closing quote or not. */
const CLAUSE_END = /[.,:;?!][”’"]?$/;

/** Whether `text`, a title for one, holds what would be read as a blank label. */
export function holdsBlankLabel(text: string): boolean {
  return OPENING.test(text) || WITHIN.test(text);
}

/** A citation of a work without editors, less every label printed for the missing ones. */
export function dropBlankEditor(citation: string): string {
  let text = citation.replace(OPENING, (_, number?: string) => (number ? `${number} ` : ''));
  for (let blank = WITHIN.exec(text); blank !== null; blank = WITHIN.exec(text)) {
    text = join(text.slice(0, blank.index), blank[0], text.slice(blank.index + blank[0].length));
  }
  return text;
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
