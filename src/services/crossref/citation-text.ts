/**
 * @fileoverview What a rendered citation still needs after `/works/{doi}/transform`: the markup,
 * MathML, and character references its deposited values carry turned into plain text, and the
 * citations of a numbered style numbered across the call that asked for them.
 *
 * Crossref copies a deposited value into a citation as it was deposited, so the citation needs the
 * same conversion `crossref_get_work` gives that value (`normalizeMarkupText`), applied inside a
 * record whose own syntax has to survive it. Each format says where a value starts and ends:
 *
 * - **BibTeX** — the braces of a known field. The entry key and the identifier fields stay as
 *   written, and a converted value stays valid inside its braces: see `bibtexValue`.
 * - **RIS** — a tag line and the untagged lines after it. The line breaks between fields stay.
 * - **text** — nothing: a style runs its own words and the deposited ones together, so the whole
 *   citation is converted around its DOIs, which can hold `<` and `>` of their own.
 *
 * A value with no tag, character reference, or line break is never rewritten.
 * @module services/crossref/citation-text
 */

import type { CitationFormat } from './citation-batch.js';
import { decodeHtmlEntities } from './html-entities.js';
import {
  completesSmallCaps,
  continuesCapital,
  isStyledCapital,
  smallCapsReader,
} from './inline-separator.js';
import { collapseWhitespace, normalizeMarkupText } from './markup-text.js';

/**
 * Marks written into a citation while it is converted and taken out again after. All are Unicode
 * noncharacters, which text interchange excludes, and none is whitespace, a letter, or a digit to
 * the passes that read around them.
 */
const DOI_START = '\uFDD0';
const DOI_END = '\uFDD1';
const EDGE = '\uFDD2';
const DEPOSITED_CARET = '\uFDD3';
const DEPOSITED_UNDERSCORE = '\uFDD4';
const TITLE_SCRIPT = '\uFDD5';

/**
 * One citation with its deposited values in plain text. Takes the body with its outer whitespace
 * already settled (`normalizeCitationText`), and returns it byte-identical when nothing in it
 * needs converting.
 */
export function normalizeCitationMarkup(citation: string, format: CitationFormat): string {
  switch (format) {
    case 'bibtex':
      return convertBibtex(citation);
    case 'ris':
      return convertRis(citation);
    case 'text':
      return convertText(citation);
  }
}

/**
 * A tag (captures 1 and 2: its closing slash, and its name with what follows), or one escaped into
 * the text (captures 3 and 4), once or twice, as the conversion reads one. An escaped tag ends at
 * the next escaped bracket, so an opener the deposit never finished costs one short read.
 */
const ANY_TAG_SOURCE = String.raw`<(\/?)([A-Za-z][^<>]*)>|&(?:amp;)?lt;(\/?)([A-Za-z](?:[^<>&]|&(?!(?:amp;)?[lg]t;))*)&(?:amp;)?gt;`;

const ANY_TAG = new RegExp(ANY_TAG_SOURCE, 'g');

/** An attribute value in the typographic quotes Crossref writes for every `"`. */
const CURLED_ATTRIBUTE = /=\s*[“”‘’]([^“”‘’<>]*)[“”‘’]/g;

/**
 * Undo what a style does to the attributes of a deposited tag: the straight quotes a tag is
 * recognized by are curled, and a title-casing style writes `Mathvariant=“Double-Struck”`, the one
 * attribute whose value the MathML reading compares by case.
 */
function restoreAttributes(text: string): string {
  return text.replace(ANY_TAG, (tag) =>
    tag
      .replace(CURLED_ATTRIBUTE, '="$1"')
      .replace(/\smathvariant="[^"]*"/gi, (attribute) => attribute.toLowerCase()),
  );
}

/**
 * A deposited value as `crossref_get_work` reads it, or undefined when it holds nothing to
 * convert. What counts is what the conversion finds, not what looks like markup: `p < 0.05` and
 * `Duncker & Humblot` convert to themselves, so they are not converted at all.
 */
function plainValue(raw: string): string | undefined {
  if (!/[<&\r\n]/.test(raw)) return;
  const plain = normalizeMarkupText(restoreAttributes(raw));
  return /[\r\n]/.test(raw) || plain !== collapseWhitespace(raw) ? plain : undefined;
}

/** The line break before a RIS tag line. Any other line continues the field above it. */
const RIS_FIELD_BREAK = /(\r?\n)(?=[A-Z][A-Z0-9] {2}-(?: |$))/m;

/** Length of `XX  - `, the tag that opens a RIS field. */
const RIS_TAG_LENGTH = 6;

/** RIS fields holding a type, an identifier, or a date rather than deposited text. */
const RIS_VERBATIM = new Set(['TY', 'DO', 'UR', 'SN', 'PY', 'DA', 'ER']);

/** Convert each field between its tag line and the next. */
function convertRis(record: string): string {
  return record
    .split(RIS_FIELD_BREAK)
    .map((part, index) => {
      if (index % 2 === 1 || RIS_VERBATIM.has(part.slice(0, 2))) return part;
      const value = plainValue(part.slice(RIS_TAG_LENGTH));
      return value === undefined ? part : part.slice(0, RIS_TAG_LENGTH) + value;
    })
    .join('');
}

/** Every braced field of the CSL style Crossref renders BibTeX with. */
const BIBTEX_FIELDS =
  'address|chapter|edition|type|series|title|volume|rights|ISBN|ISSN|callNumber|archiveLocation|url|DOI|abstractNote|note|number|booktitle|journal|school|institution|publisher|author|editor|year|pages|collection|keywords|language|annote';

/** BibTeX fields holding an identifier or a link rather than deposited text. */
const BIBTEX_VERBATIM = new Set(['url', 'DOI', 'ISSN', 'ISBN', 'rights']);

/**
 * Where a BibTeX field starts: a comma, then a known name and its opening brace, or `month=`,
 * whose value is bare. Everything up to the next start belongs to the field before it. Neither
 * commas nor brace depth can say that: an entry key can hold a comma, and Crossref drops the
 * closing brace of some values (`volume={1, ISSN={2642-2271}`).
 */
const BIBTEX_FIELD_START = new RegExp(String.raw`,\s+(${BIBTEX_FIELDS})=\{|(?<=\}),\s+month=`, 'g');

/** Convert the value of each field, leaving everything between the values as it is. */
function convertBibtex(entry: string): string {
  const starts = [...entry.matchAll(BIBTEX_FIELD_START)];
  const trimmed = entry.trimEnd();
  const entryEnd = trimmed.endsWith('}') ? trimmed.slice(0, -1).trimEnd().length : entry.length;
  let converted = '';
  let resume = 0;
  for (const [index, start] of starts.entries()) {
    const name = start[1];
    if (name === undefined || BIBTEX_VERBATIM.has(name)) continue;
    const valueStart = start.index + start[0].length;
    const field = entry.slice(valueStart, starts[index + 1]?.index ?? entryEnd);
    const value = field.endsWith('}') ? field.slice(0, -1) : field;
    converted += entry.slice(resume, valueStart) + bibtexValue(value);
    resume = valueStart + value.length;
  }
  return converted + entry.slice(resume);
}

/**
 * A BibTeX value in plain text that is still a BibTeX value. The conversion writes two things
 * LaTeX reads as commands, so those are written the way LaTeX takes them: an `&` as `\&`, and a
 * script (`Co^{2+}`) in math mode. The scripts and TeX a publisher deposited stay as Crossref
 * writes them, held aside so they are not mistaken for the conversion's own.
 *
 * A reference or a formula can stand for a lone brace, which would end the value early or run it
 * into the next field. A value it unbalances keeps Crossref's text.
 */
function bibtexValue(raw: string): string {
  if (plainValue(raw) === undefined) return raw;
  const typeset = scriptsInMathMode(
    normalizeMarkupText(restoreAttributes(holdDepositedScripts(raw))),
  );
  if (typeset === undefined) return raw;
  const value = typeset
    .replace(/\\[\s\S]|&/g, (match) => (match === '&' ? '\\&' : match))
    .replaceAll(DEPOSITED_CARET, '^')
    .replaceAll(DEPOSITED_UNDERSCORE, '_');
  return pairBraces(raw).balanced && !pairBraces(value).balanced ? raw : value;
}

/** Hold aside each `^` and `_` in a deposited value, written as itself or as a reference. */
function holdDepositedScripts(raw: string): string {
  return raw.replace(/[\^_]|&(?:amp;)*#?\w+;/g, (match) => {
    const character = decodeHtmlEntities(match);
    if (character === '^') return DEPOSITED_CARET;
    return character === '_' ? DEPOSITED_UNDERSCORE : match;
  });
}

/**
 * The closing brace of each opening one, by offset, and whether every brace has its pair. An
 * escaped brace counts, as it does to BibTeX.
 */
function pairBraces(text: string): { closers: Map<number, number>; balanced: boolean } {
  const closers = new Map<number, number>();
  const open: number[] = [];
  let balanced = true;
  for (const { 0: brace, index } of text.matchAll(/[{}]/g)) {
    if (brace === '{') {
      open.push(index);
      continue;
    }
    const opener = open.pop();
    if (opener === undefined) balanced = false;
    else closers.set(opener, index);
  }
  return { closers, balanced: balanced && open.length === 0 };
}

/**
 * Put every `^` and `_` script in math mode, where LaTeX allows one: `Co^{2+}` as `Co$^{2+}$`. A
 * subscript and a superscript side by side share one pair of `$`, so they stack on one base; two
 * of a kind do not, since LaTeX rejects a double script. A script nested in another is already in
 * math mode, as is one between the `$` or `$$` delimiters of deposited TeX. Undefined when a
 * script opens a brace that never closes.
 */
function scriptsInMathMode(text: string): string | undefined {
  const { closers } = pairBraces(text);
  const lastDollar = text.lastIndexOf('$');
  let typeset = '';
  let resume = 0;
  let mathDelimiter: '$' | '$$' | undefined;
  for (let i = 0; i < text.length; i++) {
    const character = text.charAt(i);
    if (character === '\\') {
      i++;
    } else if (character === '$') {
      const delimiter = text.charAt(i + 1) === '$' && mathDelimiter !== '$' ? '$$' : '$';
      mathDelimiter = mathDelimiter === undefined ? delimiter : undefined;
      i += delimiter.length - 1;
    } else if (character === '^' || character === '_') {
      if (mathDelimiter !== undefined && i < lastDollar) continue;
      const marks = new Set<string>();
      let end = i;
      for (let mark = character; /[\^_]/.test(mark) && !marks.has(mark); mark = text.charAt(end)) {
        marks.add(mark);
        const scriptEnd =
          text.charAt(end + 1) === '{'
            ? closers.get(end + 1)
            : end + ((text.codePointAt(end + 1) ?? 0) > 0xffff ? 2 : 1);
        if (scriptEnd === undefined) return;
        end = scriptEnd + 1;
      }
      typeset += `${text.slice(resume, i)}$${text.slice(i, end)}$`;
      resume = end;
      i = end - 1;
    }
  }
  return typeset + text.slice(resume);
}

/**
 * A DOI with everything written onto it, up to the next space or closing tag, or a whole tag, so
 * that a DOI in an attribute is left to the tag it belongs to.
 */
const DOI_RUN_OR_TAG = /<[A-Za-z][^<>]*>|10\.\d{4,9}\/(?:(?!<\/)\S)+/g;

/** A held DOI, by its place in the list of those held. */
const HELD_DOI = new RegExp(`1${DOI_START}(\\d+)${DOI_END}`, 'g');

/** Convert a styled citation whole, around the DOIs in it. */
function convertText(citation: string): string {
  const dois: string[] = [];
  // Held behind a digit, so the text around a DOI is spaced as it would be around the DOI itself.
  const held = citation.replace(DOI_RUN_OR_TAG, (run) =>
    run.startsWith('<') ? run : `1${DOI_START}${dois.push(run) - 1}${DOI_END}`,
  );
  const plain = plainValue(markEdges(lowerStyledCapitals(lowerReferenceNames(held))));
  if (plain === undefined) return citation;
  return closeEdges(plain).replace(HELD_DOI, (mark, index: string) => dois[Number(index)] ?? mark);
}

/** The five references XML itself defines, which escape the markup and references of a deposit. */
const XML_REFERENCES = new Set(['amp', 'lt', 'gt', 'quot', 'apos']);

/** The character a reference name stands for, or undefined when it stands for none. */
function namedCharacter(name: string): string | undefined {
  const reference = `&${name};`;
  const character = decodeHtmlEntities(reference);
  return character === reference ? undefined : character;
}

/**
 * Undo the letter case a style put on a reference name along with the title around it, which
 * leaves a name that stands for nothing (`&Amp;`, `&amp;Nbsp;`) or for another character (`&Gt;`
 * is `≫`). A name counts as re-cased when it is an XML one with a capital, when it follows one in
 * the same reference, or when only its lower-case spelling stands for a character. A name for a
 * letter keeps its capital: `&Eacute;` is what title case makes of `&eacute;`.
 */
function lowerReferenceNames(text: string): string {
  return text.replace(/&((?:amp;)*)([a-z][a-z0-9]*);/gi, (reference, run: string, name: string) => {
    const lowered = [name.charAt(0).toLowerCase() + name.slice(1), name.toLowerCase()].find(
      (spelling) => namedCharacter(spelling) !== undefined,
    );
    if (lowered === undefined) return reference;
    const recased =
      XML_REFERENCES.has(lowered) ||
      ((/[A-Z]/.test(run) || namedCharacter(name) === undefined) &&
        !/\p{L}/u.test(namedCharacter(lowered) ?? ''));
    return `&${run.toLowerCase()}${recased ? lowered : name};`;
  });
}

/** An element name as title case writes it (`Scp`, `Jats:Styled-Content`), and its local part. */
const TITLE_CASED_NAME = /^(?:[\w.-]+:)?([A-Z][a-z][\w.-]*)/;

/**
 * Lower the capital a title-casing style put inside a word. It capitalizes the letter after every
 * tag, so `<scp>K</scp>azakhstan’s` arrives as `<Scp>K</Scp>Azakhstan’s` and would read
 * `KAzakhstan’s` once the tag comes out, and `<scp>NGO</scp>s` as `NGO S`. Only a tag whose own
 * name the style re-cased says that it did: after `<scp>D</scp>NA` or `<scp>M</scp>cConst` every letter is as it was deposited.
 */
function lowerStyledCapitals(text: string): string {
  const read = smallCapsReader(text);
  const letters: number[] = [];
  for (const match of text.matchAll(ANY_TAG)) {
    const [source, close, tag, escapedClose, escapedTag] = match;
    const body = tag ?? escapedTag ?? '';
    const name = TITLE_CASED_NAME.exec(body)?.[1];
    if (name === undefined) continue;
    const isClose = Boolean(close || escapedClose);
    const boundary = read(
      source,
      {
        close: isClose,
        escaped: tag === undefined,
        name: name.toLowerCase(),
        selfClose: body.endsWith('/'),
      },
      match.index,
    );
    if (!boundary || boundary.settled) continue;
    const { start, end } = boundary;
    const isInside = isStyledCapital(text, end) && continuesCapital(text, start, end);
    if (isInside || (isClose && completesSmallCaps(text, start, end))) letters.push(end);
  }
  let lowered = '';
  let resume = 0;
  for (const at of letters) {
    lowered += text.slice(resume, at) + text.charAt(at).toLowerCase();
    resume = at + 1;
  }
  return lowered + text.slice(resume);
}

/** `ANY_TAG`, with its captures, or a character reference. */
const TAG_OR_REFERENCE = new RegExp(String.raw`${ANY_TAG_SOURCE}|&(?:amp;)*#?\w+;`, 'g');

/** The end of the text before a title's first word: an opening bracket, or a quote after a space. */
const OPENING_MARK = /\p{Ps}$|(?:^|\s)[\p{Pi}"']$/u;

/** What a style writes onto the end of a title. A point or comma before a digit is the title's. */
const CLOSING_MARK =
  /^(?:[.,](?!\d)|[;:?!…。，、；：？！]|\p{Pe}|[\p{Pi}\p{Pf}"'](?![\p{L}\p{N}]))/u;

/**
 * The same two for a space reference. Its space can be the publisher's own typography inside a
 * guillemet or before a colon or a question mark, as French sets them, so those stay.
 */
const OPENING_MARK_BEFORE_SPACE = /[([]$|(?:^|\s)[“‘"']$/;
const CLOSING_MARK_AFTER_SPACE = /^(?:[.,](?!\d)|[)\]”])/;

const SUPERSCRIPT = /^(?:[\w.-]+:)?sup(?:erscript)?\b/i;

/** What a style writes before an unquoted title, ahead of the space between them. */
const BEFORE_TITLE = /(?:[.,:;?!…。，、；：？！«]|\(\d{4}\p{L}?\))$/u;

/**
 * Whether the superscript at `offset` opens a title, as in `(2011). <sup>18</sup>F-FDG PET`. The
 * conversion joins a script to the word before a space (`Ca <sup>2+</sup>`), and in a citation what
 * stands before that space can be the name or the year.
 */
function opensTitle(text: string, offset: number): boolean {
  let end = offset;
  while (end > 0 && /\s/.test(text.charAt(end - 1))) end--;
  return end < offset && BEFORE_TITLE.test(text.slice(Math.max(0, end - 7), end));
}

/**
 * Mark where a style's punctuation touches the markup at either end of a title. A formula or a
 * block element reads as text with a space on both sides, and escaped HTML is often padded with
 * `&nbsp;`. Alone, a title loses that space to a trim; in a citation it would stay, as in
 * `“ Title .”`. A script that opens a title is marked too, so that it keeps the space before it.
 */
function markEdges(text: string): string {
  return text.replace(
    TAG_OR_REFERENCE,
    (
      markup: string,
      close: string | undefined,
      tag: string | undefined,
      escapedClose: string | undefined,
      escapedTag: string | undefined,
      offset: number,
    ) => {
      const end = offset + markup.length;
      const before = text.slice(Math.max(0, offset - 2), offset);
      const after = text.slice(end, end + 2);
      const body = tag ?? escapedTag;
      let opens: boolean;
      let closes: boolean;
      let script = false;
      if (body === undefined) {
        const space = /^\s$/.test(decodeHtmlEntities(markup));
        opens = space && OPENING_MARK_BEFORE_SPACE.test(before);
        closes = space && CLOSING_MARK_AFTER_SPACE.test(after);
      } else {
        const closer = Boolean(close || escapedClose);
        const empty = body.endsWith('/') || /^(?:[\w.-]+:)?br\b/i.test(body);
        opens = !closer && OPENING_MARK.test(before);
        script = !closer && SUPERSCRIPT.test(body) && opensTitle(text, offset);
        closes = (closer || empty) && CLOSING_MARK.test(after);
      }
      return `${opens ? EDGE : ''}${script ? TITLE_SCRIPT : ''}${markup}${closes ? EDGE : ''}`;
    },
  );
}

/**
 * Close the space at each mark, and drop a full stop the style added after a title that already
 * ends a sentence. Crossref leaves that stop out itself when it can see the title's last
 * character, which markup hides from it (`<i>Rosa</i> <i>sp.</i>.`).
 */
function closeEdges(text: string): string {
  return text
    .replace(new RegExp(`([.?!]) ?${EDGE}\\.`, 'g'), '$1')
    .replace(new RegExp(` ?${EDGE} ?`, 'g'), '')
    .replaceAll(TITLE_SCRIPT, '');
}

/** The citations of one call after numbering. */
export interface NumberedCitations {
  /** Same length and order as the input. */
  readonly citations: readonly string[];
  /**
   * `set`: each citation carries its place in the call. `none`: there is nothing to number, the
   * style printing no label or the call holding fewer than two citations. `undecided`: every
   * citation opens with a 1 that can be a label or a title's own, and no title was there to tell.
   * Both leave the citations as they came.
   */
  readonly numbering: 'set' | 'none' | 'undecided';
}

/** A label of value 1, as one family of numbered styles prints it. */
interface LabelForm {
  /** Whether the brackets around it are enough to number by when no title can be read. */
  readonly bracketed?: true;
  /** The label, without the space a style may leave after it. */
  readonly label: string;
  /** What every citation in the call starts with. */
  readonly opens: RegExp;
  /** What a citation starts with where `opens` alone could be a year or a decimal. */
  readonly settles?: RegExp;
}

/** Every label Crossref prints but the `{r/1/` of `qeios`, the longer of two that start alike first. */
const LABEL_FORMS: readonly LabelForm[] = [
  { label: '[1].', opens: /^\[1\]\./, bracketed: true },
  { label: '[1]', opens: /^\[1\]/, bracketed: true },
  { label: '(1)', opens: /^\(1\)/, bracketed: true },
  { label: '〔1〕', opens: /^〔1〕/, bracketed: true },
  { label: '1)', opens: /^1\)/ },
  { label: '1.', opens: /^1\./, settles: /^1\.(?!\d)/ },
  { label: '1-', opens: /^1-\s/ },
  { label: '1', opens: /^1\s/ },
  // A name, or the `, editor` some styles print for a missing one.
  { label: '1', opens: /^1/, settles: /^1(?:,\s)?\p{L}/u },
];

/** Letters and digits of a title that settle whether a citation opens with it. */
const DECISIVE_LENGTH = 12;

/** The letters and digits of a text, in one case: what a style leaves of a title it re-cases. */
const lettersAndDigits = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();

/**
 * How a citation can open with one of its work's titles, each cut to what is decisive. A title
 * that is nothing but ones reads the same as a label before a number, so it is left out.
 */
function titleOpenings(titles: readonly string[]): string[] {
  return titles
    .map((title) => lettersAndDigits(normalizeMarkupText(title)))
    .filter((title) => !/^1*$/.test(title))
    .map((title) => title.slice(0, DECISIVE_LENGTH));
}

/**
 * The label every citation of a call carries, `undecided` when only a title could tell a label
 * from the opening of one, or undefined when the style prints none.
 *
 * A label is a property of the style, so the call decides it as a whole, and it stands before the
 * title. One citation that opens with its own title therefore clears the style of labels
 * (`1. Introduction`, `1er semestre 2011`, in the styles that open a work without names with its
 * title), and one whose work is known and that does not is evidence of a label.
 */
function labelForm(
  citations: readonly string[],
  titles: readonly (readonly string[] | undefined)[],
): LabelForm | 'undecided' | undefined {
  const form = LABEL_FORMS.find(({ opens }) => citations.every((citation) => opens.test(citation)));
  if (form === undefined) return;
  const settles = (citation: string) => form.settles?.test(citation) ?? true;

  let labelled = false;
  for (const [index, citation] of citations.entries()) {
    const known = titles[index];
    if (known === undefined) continue;
    const openings = titleOpenings(known);
    const opensWithTitle = (text: string) => {
      const start = lettersAndDigits(text);
      return openings.some((title) => start.startsWith(title));
    };
    if (opensWithTitle(citation)) return;
    labelled ||= settles(citation) || opensWithTitle(citation.slice(form.label.length));
  }
  if (labelled || form.bracketed) return form;
  return citations.some((citation, index) => titles[index] === undefined && settles(citation))
    ? 'undecided'
    : undefined;
}

/**
 * Number the citations of a numbered style 1, 2, 3… in the order given. Crossref renders each one
 * as a bibliography of its own, so all of them arrive numbered 1. The style's punctuation stays,
 * and one space follows the label. `titles` holds the deposited titles of each citation's work,
 * undefined for a work that could not be read.
 */
export function numberCitations(
  citations: readonly string[],
  titles: readonly (readonly string[] | undefined)[],
): NumberedCitations {
  const form = citations.length < 2 ? undefined : labelForm(citations, titles);
  if (form === undefined) return { citations, numbering: 'none' };
  if (form === 'undecided') return { citations, numbering: 'undecided' };
  return {
    citations: citations.map((citation, index) => {
      const label = form.label.replace('1', String(index + 1));
      return `${label} ${citation.slice(form.label.length).trimStart()}`;
    }),
    numbering: 'set',
  };
}
