/**
 * @fileoverview What a name search reads beside the page that answered it: further down the same
 * list for a record bearing the exact name, then the lists of the other spellings of the name's
 * apostrophe, and of an "and" that can be registered as `&`, since one query finds the records of
 * one spelling. Neither changes the page or which query answers it, so every page of a list is cut
 * from the same one. Both are side requests: one Crossref does not answer leaves what is in hand,
 * and is reported as unanswered.
 * @module services/crossref/name-checks
 */

import {
  asksTheSame,
  type NameSpelling,
  nameKey,
  otherApostrophes,
  RESPELLING_LIMIT,
  withoutAnd,
} from './name-query.js';
import type { NameEntry } from './name-records.js';

/**
 * Rows one of these reads asks for. Crossref ranks by relevance, not by equality, and an exact
 * title sat as deep as match 164 (`Science`, of 16,696) in the names measured; 200 journal records
 * are about 650 KB. A page this size or larger has read as much already.
 */
export const NAME_READ_ROWS = 200;

/** A record as one query's list holds it. */
type ListedName = NameEntry & {
  /** 1-based, in Crossref's order. */
  position: number;
};

/** A record bearing the query as its name, or as the alternate name given. */
export type ExactMatch = Pick<ListedName, 'position' | 'name' | 'id' | 'totalDois'> & {
  alternateName?: string;
};

/** What the exact-match read settled. */
type ExactMatches =
  | { kind: 'found'; matches: readonly ExactMatch[] }
  /** Every match was read, and none bears the name. */
  | { kind: 'none' };

/** What became of one spelling of the name whose records the answer leaves out. */
export type OtherSpelling =
  /** Crossref answered for it. */
  | {
      kind: 'read';
      query: string;
      /** How many records it matches. */
      totalResults: number;
      /** How many of those read the answer, or a spelling before this one, holds as well. */
      repeats: number;
      /** The rest of those read. */
      records: readonly ListedName[];
      /** The ones of `records` bearing the exact name. */
      exact: readonly ExactMatch[];
    }
  /** It was to be read, and Crossref gave no answer in the time there was. */
  | { kind: 'unanswered'; query: string }
  /** It was not asked for. */
  | { kind: 'unread'; query: string };

/** The page that answered a name search. */
type AnsweredPage = {
  /** The name as the caller typed it. The one names are compared with: a respelling drops its `&`. */
  typed: string;
  /** The query that matched. */
  matched: string;
  /** The queries that matched nothing before it, the typed one first. */
  empty: readonly string[];
  totalResults: number;
  entries: readonly NameEntry[];
  rows: number;
  offset: number;
  /** See `NameSearchOptions` in `name-search.ts`. */
  mustIdentify: boolean;
};

/** Up to `NAME_READ_ROWS` records of one query, or `undefined` when Crossref gave no answer. */
type ReadNames = (
  query: string,
) => Promise<{ totalResults: number; entries: readonly NameEntry[] } | undefined>;

/** What the reads beside a page settled. Absent fields are questions that did not arise. */
export type NameChecks = {
  exact?: ExactMatches;
  spellings?: readonly OtherSpelling[];
};

/** Make both reads for `page`, each only where the page leaves its question open. */
export async function checkNames(
  page: AnsweredPage,
  spelling: NameSpelling,
  read: ReadNames,
): Promise<NameChecks> {
  const key = nameKey(page.typed);
  if (key === '') return {};
  const { exact, ...answer } = await findExactName(page, key, read);
  const isOpen = page.offset === 0 && !answer.hasExact;
  const others = [
    ...(isOpen ? [{ query: withoutAnd(page.matched, spelling), common: true }] : []),
    ...otherApostrophes(page.typed, page.matched, spelling),
  ].filter(
    (other) => ![page.matched, ...page.empty].some((query) => asksTheSame(query, other.query)),
  );
  /**
   * Whose spellings are read. A lone match about to stand for the name is checked against all of
   * them. A list is checked against the common ones: it is there to choose from, and a rare
   * spelling is named instead. A later page follows a first one that checked, and a record with
   * the exact name leaves nothing to check for.
   */
  const isLone = page.mustIdentify && page.totalResults === 1;
  const spellings = await readSpellings(
    others.map(({ query, common }) => ({ query, wanted: isOpen && (isLone || common) })),
    { key, held: answer.entries, limit: RESPELLING_LIMIT - page.empty.length },
    read,
  );
  return { ...(exact && { exact }), ...(spellings.length > 0 && { spellings }) };
}

/**
 * The records of the answering query that bear the exact name, read for on a first page that
 * returns only some of its matches and has no record so titled. An alternate name on the page does
 * not stop the read, since an unrelated funder can hold the abbreviation. `entries` are the most
 * of the list that was read.
 */
async function findExactName(
  { matched, totalResults, entries, rows, offset }: AnsweredPage,
  key: string,
  read: ReadNames,
): Promise<{ exact?: ExactMatches; entries: readonly NameEntry[]; hasExact: boolean }> {
  const isWhole = entries.length >= totalResults;
  const isTitled = entries.some(({ name }) => bears(name, key));
  const list =
    offset > 0 || isWhole || isTitled || rows >= NAME_READ_ROWS ? undefined : await read(matched);
  if (!list) return { entries, hasExact: exactMatches(listed(entries), key).length > 0 };

  const matches = exactMatches(listed(list.entries), key);
  if (matches.length > 0) {
    return { exact: { kind: 'found', matches }, entries: list.entries, hasExact: true };
  }
  return {
    ...(list.entries.length >= totalResults && { exact: { kind: 'none' } }),
    entries: list.entries,
    hasExact: false,
  };
}

/**
 * Read the wanted spellings in order, up to `limit`, until one holds the exact name. One Crossref
 * does not answer does not end the reads: how long a name search takes depends on the name (a
 * tenth of them took 6 to 14 s when measured, the rest far less), so it says little of the next,
 * and each that is answered can still show that a lone match is not the record meant. `read` ends
 * them all in time for the answer.
 */
async function readSpellings(
  others: readonly { query: string; wanted: boolean }[],
  { key, held, limit }: { key: string; held: readonly NameEntry[]; limit: number },
  read: ReadNames,
): Promise<OtherSpelling[]> {
  const known = new Set(held.flatMap(({ identity }) => identity));
  const spellings: OtherSpelling[] = [];
  let left = limit;
  let isFound = false;
  for (const { query, wanted } of others) {
    if (!wanted || isFound || left <= 0) {
      spellings.push({ kind: 'unread', query });
      continue;
    }
    left -= 1;
    const list = await read(query);
    if (!list) {
      spellings.push({ kind: 'unanswered', query });
      continue;
    }
    const records = listed(list.entries).filter(({ identity }) =>
      identity.every((id) => !known.has(id)),
    );
    for (const { identity } of records) for (const id of identity) known.add(id);
    const exact = exactMatches(records, key);
    isFound = exact.length > 0;
    const repeats = list.entries.length - records.length;
    spellings.push({
      kind: 'read',
      query,
      totalResults: list.totalResults,
      repeats,
      records,
      exact,
    });
  }
  return spellings;
}

const listed = (entries: readonly NameEntry[]): ListedName[] =>
  entries.map((entry, i) => ({ ...entry, position: i + 1 }));

const bears = (name: string | undefined, key: string) =>
  name !== undefined && nameKey(name) === key;

function exactMatches(records: readonly ListedName[], key: string): ExactMatch[] {
  return records.flatMap(({ position, name, id, totalDois, alternateNames }): ExactMatch[] => {
    const match = { position, name, id, ...(totalDois !== undefined && { totalDois }) };
    if (bears(name, key)) return [match];
    const alternateName = alternateNames.find((alternate) => bears(alternate, key));
    return alternateName === undefined ? [] : [{ ...match, alternateName }];
  });
}
