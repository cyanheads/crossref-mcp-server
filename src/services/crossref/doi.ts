/**
 * @fileoverview A DOI as a caller pastes it, and as Crossref takes it. `parseDoi` reads the two
 * spellings one argument can stand for: the DOI as typed, less the wrapping around it, and the
 * cleaned-up DOI to ask for when Crossref has no record under the first. `resolveWork` is the
 * record lookup that tries them in that order.
 *
 * The typed spelling goes first because every character a paste adds can also belong to a DOI:
 * Crossref publishes its links with the DOI unescaped, so a `%`, `?`, or `#` in one may be the
 * DOI's own (`https://doi.org/10.1002/(sici)1520-6769(199703)20:2<121::aid-nrc193>3.3.co;2-#`).
 * Only what cannot be part of a DOI comes off before the first request.
 * @module services/crossref/doi
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { RequestScope } from './crossref-client.js';
import type { CrossrefService } from './crossref-service.js';
import type { RegistrationLookup } from './doi-registry.js';
import type { RawCrossrefWork } from './types.js';

/** A DOI as a caller gave it, read for the two requests it can take. */
export interface DoiReading {
  /** What the first request sends: the DOI as typed, less the wrapping around it. */
  doi: string;
  /** What to send after a 404: the DOI with every cleanup that applies. Absent when none changes it. */
  retryDoi?: string;
}

/** A bare DOI: the prefix, a slash, and a suffix with no whitespace in it. */
export const BARE_DOI = /^10\.\d{4,9}\/\S+$/;

/** `doi:`, `DOI`, `DOI: `, or `doi = ` ahead of a DOI, but not the `doi` of `doi.org`. */
const LABEL = /^doi(?!\.)[\s\p{Cf}:：=]*/iu;
/** The DOI resolver's hosts. A host that only contains one of these is not the resolver. */
const RESOLVER = /^(?:https?:\/\/)?(?:dx\.|www\.)?doi\.org\//i;
/** A prefix whose slash is percent-encoded, so the text holds no DOI until it is decoded. */
const ENCODED_SLASH = /^10\.\d{4,9}%2f/i;

/** The closing half, or halves, of each mark a DOI is pasted inside. */
const CLOSERS: ReadonlyMap<string, string> = new Map([
  ['<', '>'],
  ['(', ')'],
  ['[', ']'],
  ['{', '}'],
  ['（', '）'],
  ['"', '"'],
  ["'", "'"],
  ['`', '`'],
  ['“', '”'],
  ['‘', '’'],
  ['„', '“”'],
  ['«', '»'],
]);
/** The opening half of each closing bracket a sentence can leave on the end of a DOI. */
const OPENERS: ReadonlyMap<string, string> = new Map([
  [')', '('],
  [']', '['],
  ['}', '{'],
  ['>', '<'],
  ['）', '（'],
]);
/** Punctuation a sentence puts after a DOI. */
const SENTENCE_PUNCTUATION = '.,;:。，、；：…';
/** The same with the closing quotation marks: characters that pair with nothing inside a DOI. */
const TRAILING_PUNCTUATION = `${SENTENCE_PUNCTUATION}"'\`”’»`;

/** One percent-encoded character: a single byte, or a lead byte and the continuation bytes it needs. */
const ESCAPED_CHARACTER =
  /%[0-7][\da-f]|%[cd][\da-f]%[89ab][\da-f]|%e[\da-f](?:%[89ab][\da-f]){2}|%f[0-7](?:%[89ab][\da-f]){3}/gi;
/** The same at the end of a text, and the most characters it can span. */
const LAST_ESCAPED_CHARACTER = new RegExp(`(?:${ESCAPED_CHARACTER.source})$`, 'i');
const LONGEST_ESCAPE = '%f0%9f%9f%9f'.length;

const isWhitespace = (character: string) => /\s/.test(character);
/** Zero-width spaces and joiners, bidi marks, soft hyphens, byte-order marks, control characters. */
const isInvisible = (character: string) => /[\p{Cc}\p{Cf}]/u.test(character);
/** What an escape never turns into: whitespace or a control character. A byte-order mark is neither. */
const isBlank = (character: string) => /[\s\p{Cc}]/u.test(character) && character !== '\ufeff';

/**
 * Where the run of characters at the end of `text` that `inRun` accepts first holds one `isMark`
 * accepts, or the text's length when it holds none. One pass from the right.
 */
function firstMarkInTail(
  text: string,
  inRun: (character: string) => boolean,
  isMark: (character: string) => boolean,
): number {
  let mark = text.length;
  for (let i = text.length - 1; i >= 0; i--) {
    const character = text.charAt(i);
    if (isMark(character)) mark = i;
    else if (!inRun(character)) break;
  }
  return mark;
}

/**
 * `text` without the whitespace around it or the invisible characters before it. Invisible
 * characters after it go only from a whitespace on: one that touches the DOI could be its own.
 */
function trimEdges(text: string): string {
  const start = text.replace(/^[\s\p{Cc}\p{Cf}]+/u, '');
  return start.slice(0, firstMarkInTail(start, isInvisible, isWhitespace));
}

/**
 * `text` without the one pair of brackets or quotation marks around it, sentence punctuation after
 * the closing half included. An opening half that nothing closes comes off alone. Text that goes
 * on after the pair closes is not a wrapped DOI (`[10.1000/x](https://…)`) and comes back whole.
 */
function withoutPair(text: string): string {
  const opener = text.charAt(0);
  const closers = CLOSERS.get(opener);
  if (closers === undefined) return text;
  let end = text.length;
  while (
    end > 1 &&
    (SENTENCE_PUNCTUATION.includes(text.charAt(end - 1)) || isInvisible(text.charAt(end - 1)))
  ) {
    end--;
  }
  let opened = 1;
  let closed = 0;
  for (let i = 1; i < end; i++) {
    const character = text.charAt(i);
    if (closers.includes(character)) closed++;
    else if (character === opener) opened++;
  }
  if (opened > closed) return trimEdges(text.slice(1));
  return closers.includes(text.charAt(end - 1)) ? trimEdges(text.slice(1, end - 1)) : text;
}

/** `raw` down to the DOI inside its wrapping, and whether a resolver link was part of that. */
function unwrap(raw: string): { text: string; link: boolean } {
  const inner = withoutPair(trimEdges(raw).replace(LABEL, '')).replace(LABEL, '');
  const path = inner.replace(RESOLVER, '');
  return { text: trimEdges(path).replace(LABEL, ''), link: path !== inner };
}

/** The character `escaped` encodes, or `undefined` when its bytes are not valid UTF-8. */
function decodeCharacter(escaped: string): string | undefined {
  try {
    return decodeURIComponent(escaped);
  } catch {
    return;
  }
}

/**
 * Decode percent-escapes one character at a time. An escape that encodes no character stays as
 * written (`%su`, a lone `%E9`), and so does one for whitespace or a control character, which a
 * DOI cannot hold.
 */
function decodeEscapes(text: string): string {
  return text.replace(ESCAPED_CHARACTER, (escaped) => {
    const character = decodeCharacter(escaped);
    return character === undefined || isBlank(character) ? escaped : character;
  });
}

/**
 * Where a link's query string or fragment starts. The `#` a SICI ends on (`3.0.co;2-#`) is its
 * check character, so it starts neither.
 */
const LINK_EXTRAS = /\?|(?<!;2-)#/;

/** A link's path without its query string or fragment, or the slashes it ends in. */
function withoutLinkExtras(path: string): string {
  const extras = path.search(LINK_EXTRAS);
  const address = extras === -1 ? path : path.slice(0, extras);
  const slashes = firstMarkInTail(
    address,
    (character) => TRAILING_PUNCTUATION.includes(character) || OPENERS.has(character),
    (character) => character === '/',
  );
  return address.slice(0, slashes);
}

/** For each closing bracket, how many more of it `text` holds than of its opening half. */
function unopenedClosers(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const character of text) counts.set(character, (counts.get(character) ?? 0) + 1);
  return new Map(
    Array.from(OPENERS, ([closer, opener]) => [
      closer,
      (counts.get(closer) ?? 0) - (counts.get(opener) ?? 0),
    ]),
  );
}

/**
 * Drop what a sentence leaves on the end of a DOI copied out of it: punctuation, closing quotation
 * marks, a closing bracket the DOI never opens, and percent-encoded whitespace. Never runs before
 * a 404, so a registered DOI that ends in `.` or a balanced `)` resolves untouched.
 *
 * Brackets are counted once, when the scan from the right first reaches a closing one, and every
 * step reads a bounded number of characters, so the cost is linear in the DOI.
 */
export function stripTrailingDoiPunctuation(doi: string): string {
  let end = doi.length;
  let unopened: Map<string, number> | undefined;
  while (end > 0) {
    const character = doi.charAt(end - 1);
    if (TRAILING_PUNCTUATION.includes(character)) {
      end--;
      continue;
    }
    if (OPENERS.has(character)) {
      unopened ??= unopenedClosers(doi.slice(0, end));
      const count = unopened.get(character) ?? 0;
      if (count <= 0) break;
      unopened.set(character, count - 1);
      end--;
      continue;
    }
    const tail = doi.slice(Math.max(0, end - LONGEST_ESCAPE), end);
    const escaped = LAST_ESCAPED_CHARACTER.exec(tail)?.[0] ?? '';
    if (!isBlank(decodeCharacter(escaped) ?? '')) break;
    end -= escaped.length;
  }
  return doi.slice(0, end);
}

/**
 * Read a DOI argument. Wrapping comes off for the first request: whitespace, one pair of brackets
 * or quotation marks, a `doi:` label, the resolver. The rest goes as typed, unless the slash after
 * the prefix is itself percent-encoded, since the text holds no DOI until that is decoded.
 *
 * `retryDoi` carries every other cleanup at once, so a miss costs at most one more request. On a
 * link the query string, fragment, and trailing slashes go first, before a `%3F` decodes to a `?`
 * that belongs to the DOI; a bare DOI is never cut at any of them. Then percent-escapes are
 * decoded, twice for a link encoded twice, invisible characters are dropped, and trailing sentence
 * punctuation is stripped.
 *
 * Text that holds no DOI is not refused here: its `doi` is not a `BARE_DOI`, which is what the
 * tool schemas check.
 */
export function parseDoi(raw: string): DoiReading {
  const { text, link } = unwrap(raw);
  const doi = ENCODED_SLASH.test(text) ? decodeEscapes(text) : text;
  const decoded = decodeEscapes(decodeEscapes(link ? withoutLinkExtras(text) : text));
  const cleaned = stripTrailingDoiPunctuation(decoded.replace(/[\p{Cc}\p{Cf}]/gu, ''));
  return { doi, ...(cleaned !== doi && BARE_DOI.test(cleaned) && { retryDoi: cleaned }) };
}

/**
 * Read a funder argument as `/funders/{id}` takes it: the bare registry ID or its full
 * `10.13039/` DOI, with the same wrapping taken off. `undefined` for anything else, a label or a
 * link around a bare ID included: both name a DOI, which an ID alone is not.
 */
export function parseFunderId(raw: string): string | undefined {
  const id = withoutPair(trimEdges(raw));
  if (/^\d+$/.test(id)) return id;
  const { doi } = parseDoi(raw);
  return /^10\.13039\/\d+$/.test(doi) ? doi : undefined;
}

/** Outcome of looking up a DOI under the spelling given and, after a 404, the cleaned-up one. */
export type WorkResolution =
  | { found: true; raw: RawCrossrefWork; resolvedDoi: string; retriedFrom?: string }
  | { found: false; lookup: RegistrationLookup; lookupDoi?: string };

/**
 * Look a DOI up as typed, and as `retryDoi` when Crossref answers 404 and the reading has one. Any
 * other failure propagates from either request. When Crossref has neither, the DOI registry is
 * asked about the spelling tried last, and `lookupDoi` names it when that was the cleaned-up one.
 * Every request runs under `scope`.
 */
export async function resolveWork(
  svc: Pick<CrossrefService, 'getWork' | 'getDoiRegistration'>,
  { doi, retryDoi }: DoiReading,
  ctx: Context,
  scope?: RequestScope,
): Promise<WorkResolution> {
  const typed = await svc.getWork(doi, ctx, scope);
  if (typed) return { found: true, raw: typed, resolvedDoi: doi };

  if (retryDoi === undefined) {
    return { found: false, lookup: await svc.getDoiRegistration(doi, ctx, scope) };
  }
  const cleaned = await svc.getWork(retryDoi, ctx, scope);
  if (cleaned) return { found: true, raw: cleaned, resolvedDoi: retryDoi, retriedFrom: doi };
  return {
    found: false,
    lookup: await svc.getDoiRegistration(retryDoi, ctx, scope),
    lookupDoi: retryDoi,
  };
}
