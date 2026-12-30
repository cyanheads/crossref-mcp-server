/**
 * @fileoverview The `filter` string of a `/works` search, written from a caller's filter object,
 * and what a caller has to know about the values in it. Crossref splits the string on commas into
 * `key:value` pairs, with no escape for a comma inside a value, so everything here reads it the
 * same way, one pair at a time: a pair written inside another value
 * (`0028-0836,issn:1476-4687`, which Crossref reads as two ISSNs) counts like one with a key of
 * its own.
 * @module services/crossref/works-filter
 */

import { BARE_DOI, parseDoi } from './doi.js';
import { decodeHtmlEntities } from './html-entities.js';
import { INVALID_PARAMETER, upstreamError } from './upstream-errors.js';

/**
 * The `filter` parameter for a caller's filter, each pair as Crossref can match it. A comma inside
 * a value can leave a piece that is no pair at all. Crossref refuses that filter and quotes the
 * whole of it, so it goes as the caller wrote it, and that is what the refusal quotes. `asTyped`
 * leaves out the second spellings of titles and DOIs, which can make a long filter too long.
 */
export function worksFilterParam(
  filter: Readonly<Record<string, string>>,
  asTyped = false,
): string {
  const pairs = filterPairs(filter);
  assertIssnFilters(pairs);
  // Crossref reads past the empty piece a comma ending the whole filter leaves, and no other.
  const last = pairs.findLastIndex((pair) => pair !== '');
  const refused = pairs.some((pair, index) => index <= last && !pair.includes(':'));
  if (refused) return pairs.join(',');
  return pairs
    .flatMap((pair) => {
      const [typed, ...added] = sentPairs(pair);
      return asTyped ? [typed] : [typed, ...added];
    })
    .join(',');
}

/** The pairs Crossref splits a filter into. */
function filterPairs(filter: Readonly<Record<string, string>>): string[] {
  return Object.entries(filter)
    .map(([key, value]) => `${key}:${value}`)
    .join(',')
    .split(',');
}

/** The date filters, each one bound of a range: `from-created-date`, `until-pub-date`. */
const DATE_BOUND_KEY = /^(?:from|until)-[a-z-]+-date$/;

/**
 * A date and time in UTC, or with no offset, the part Crossref reads captured. It reads these times
 * as UTC, to the hour, minute, or second, and refuses a `Z`, an offset, and a fraction of a second
 * alike. A time with any other offset does not match, since cutting that would move it; nor does a
 * fraction of a minute or an hour.
 */
const UTC_TIME =
  /^(\d{4}-\d{2}-\d{2}T\d{2}(?::\d{2}(?::\d{2})?)?)(?:(?<=:\d{2}:\d{2})\.\d+)?(?:Z|\+00:00)?$/;

/** The filters whose value is a DOI. Crossref compares it character for character. */
const DOI_KEYS: ReadonlySet<string> = new Set(['doi', 'updates']);

/**
 * The filters Crossref compares against a title as it stores it, where `&`, `<`, and `>` are always
 * `&amp;`, `&lt;`, and `&gt;`. Its other free-text filters (`award.number`, `license.url`) hold the
 * characters themselves.
 */
const ESCAPED_TITLE_KEYS: ReadonlySet<string> = new Set(['container-title', 'group-title']);

/**
 * One pair as sent, the typed spelling first. A date bound loses what `UTC_TIME` leaves out. A
 * title is followed by its stored spelling when that differs, and a DOI by its cleaned-up one,
 * which Crossref ORs with the first: a title copied from a result, where it reads decoded, matches,
 * and one that matched as written still does.
 */
function sentPairs(pair: string): [string, ...string[]] {
  const colon = pair.indexOf(':');
  const key = pair.slice(0, colon);
  const value = pair.slice(colon + 1);
  if (DATE_BOUND_KEY.test(key)) return [`${key}:${value.replace(UTC_TIME, '$1')}`];
  if (DOI_KEYS.has(key)) {
    const [typed, ...cleaned] = doiSpellings(value);
    return [`${key}:${typed}`, ...cleaned.map((doi) => `${key}:${doi}`)];
  }
  if (!ESCAPED_TITLE_KEYS.has(key)) return [pair];
  const stored = storedTitle(value);
  return stored === value ? [pair] : [pair, `${key}:${stored}`];
}

/**
 * What a DOI filter value is matched as: the DOI inside it, then the cleaned-up DOI a lookup by DOI
 * would try after a 404. Text that holds no DOI goes as written, for Crossref to refuse, and a
 * cleaned-up DOI holding a comma is left out, since a filter value cannot carry one.
 */
function doiSpellings(value: string): [string, ...string[]] {
  const { doi, retryDoi } = parseDoi(value);
  if (!BARE_DOI.test(doi)) return [value];
  return retryDoi === undefined || retryDoi.includes(',') ? [doi] : [doi, retryDoi];
}

/** Anything shaped like a character reference, or a character Crossref stores as one. */
const REFERENCE_OR_BARE = /&(?:[A-Za-z][A-Za-z0-9]*|#[0-9]+|#[xX][0-9a-fA-F]+);|[&<>]/g;

const ESCAPED: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };

/**
 * A title with `&`, `<`, and `>` escaped, and each character reference it already holds as it is.
 * `&D;` in `R&D; Reports` names no character, so its ampersand is escaped too.
 */
function storedTitle(title: string): string {
  return title.replace(REFERENCE_OR_BARE, (match) => {
    const escaped = ESCAPED[match];
    if (escaped !== undefined) return escaped;
    return decodeHtmlEntities(match) === match ? `&amp;${match.slice(1)}` : match;
  });
}

/** A comma with no `key:` straight after it. Every Crossref filter key is lower case. */
const COMMA_IN_VALUE = /,(?![a-z][a-z0-9_.-]*:)/;

/**
 * Whether any value holds a comma that does not start another filter, as in `Science, Technology`.
 * Crossref reads the text after such a comma as a filter of its own, and refuses it. A comma before
 * a misspelled key (`,has_abstract:true`) is not one: that rejection names the key to write.
 */
export function hasCommaInValue(filter: Readonly<Record<string, string>>): boolean {
  return Object.values(filter).some((value) => COMMA_IN_VALUE.test(value));
}

/**
 * What the first page of a filter that only lists DOIs adds to its notice: the ones no record
 * matched, or, when `rows` cut the matches short, the `rows` that reads them all. A caller screening
 * a reference list would otherwise have to compare the two lists to see that a work was never
 * checked, and about a million DOIs are aliases, which match no row. `undefined` when each DOI has
 * its record, and for a filter with any other key, which can leave out a DOI Crossref does hold.
 */
export function doiListNotice(
  filter: Readonly<Record<string, string>> | undefined,
  { found, rows, totalResults }: { found: readonly string[]; rows: number; totalResults: number },
): string | undefined {
  if (!filter) return;
  const records = new Set(found.map((doi) => doi.toLowerCase()));
  const listed = new Map<string, boolean>();
  for (const pair of filterPairs(filter)) {
    if (pair === '') continue;
    if (!pair.startsWith('doi:')) return;
    const spellings = doiSpellings(pair.slice('doi:'.length));
    listed.set(
      spellings[0].toLowerCase(),
      spellings.some((doi) => records.has(doi.toLowerCase())),
    );
  }
  if (found.length < totalResults) {
    return `The doi filter lists ${listed.size} DOIs and rows is ${rows}, so ${totalResults - found.length} of the ${totalResults} matching works are not on this page. Set rows to ${listed.size} to read them in one call, with any DOI that matched no record named here.`;
  }
  const unmatched = [...listed].filter(([, matched]) => !matched).map(([doi]) => doi);
  if (unmatched.length === 0) return;
  return `${unmatched.length} of the ${listed.size} ${listed.size === 1 ? 'DOI' : 'DOIs'} in the doi filter matched no record: ${unmatched.join('; ')}. A retired DOI matches none, nor does one another agency registered; crossref_get_work resolves the first and names the agency of the second.`;
}

/** What to say about each title filter when nothing matched, in the order it is said. */
const EXACT_TITLE_NOTICES = {
  'container-title':
    'The container-title filter matches only a whole title exactly as Crossref stores it, letter case included; filter on issn, or pass queryContainerTitle, for a looser match.',
  'group-title':
    "The group-title filter matches only a whole group title exactly as Crossref stores it, letter case included; crossref_get_work returns a work's own as groupTitle.",
} as const;

/**
 * What an empty result adds to its notice when the filter compares titles: how exact the match is,
 * and the way to a looser one. `undefined` for a filter with no title in it.
 */
export function exactTitleNotice(
  filter: Readonly<Record<string, string>> | undefined,
): string | undefined {
  if (!filter) return;
  const pairs = filterPairs(filter);
  const notices = Object.entries(EXACT_TITLE_NOTICES)
    .filter(([key]) => pairs.some((pair) => pair.startsWith(`${key}:`)))
    .map(([, notice]) => notice);
  return notices.length > 0 ? notices.join(' ') : undefined;
}

/**
 * How Crossref reads an `issn` filter value: it keeps only the digits and `X`s, then takes the
 * first run of seven digits and a check character. So it is lenient about separators —
 * `0028–0836`, `0028 0836`, and `ISSN 0028-0836` all resolve to the same journal — and reads
 * `0028-08361` as `0028-0836`. A value with no such run is the one it cannot read.
 */
const NOT_ISSN_CHARACTER = /[^\dX]/gi;
const ISSN_RUN = /\d{7}[\dX]/i;

/** The eight characters Crossref reads as the ISSN in `value`, or `undefined` when it reads none. */
export function issnRun(value: string): string | undefined {
  return ISSN_RUN.exec(value.replace(NOT_ISSN_CHARACTER, ''))?.[0].toUpperCase();
}

/**
 * Refuse an `issn` filter value Crossref cannot read, before the request. Crossref answers one
 * with HTTP 500 and a Java exception rather than a validation failure, which would classify as
 * an outage, be retried, and tell the caller to resend the query unchanged — the one move that
 * cannot work. Everything Crossref does read goes through as written.
 */
function assertIssnFilters(pairs: readonly string[]): void {
  for (const pair of pairs) {
    if (!pair.startsWith('issn:')) continue;
    const value = pair.slice('issn:'.length);
    if (issnRun(value) !== undefined) continue;
    const subject =
      value.trim() === '' ? 'filter "issn" was sent blank' : `filter "issn" value "${value}"`;
    throw upstreamError(
      INVALID_PARAMETER,
      `${subject} is not an ISSN — the issn filter takes NNNN-NNNX: four digits, three digits, then a check digit or X, the hyphen optional.`,
      {
        data: { rejected: [{ type: 'issn-not-valid', value }] },
        hint: 'Pass the issn filter one ISSN in NNNN-NNNX form, for example {"issn":"0028-0836"}; crossref_search_journals lists the ISSNs a journal is registered under.',
      },
    );
  }
}
