/**
 * @fileoverview The `/journals` and `/funders` name searches, and the single-record lookups the
 * same two routes answer by ISSN or funder ID. A name search sends the query as typed. When that
 * matches nothing it tries the respellings of `name-query.ts`, and when it matches more than a
 * first page returns without the page holding the name itself, it reads further down for it. Both
 * are side requests: Crossref failing one leaves the page the typed query got.
 * @module services/crossref/name-search
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { bestEffort, type CrossrefClient, type RequestScope } from './crossref-client.js';
import { normalizeText } from './markup-text.js';
import {
  FUNDER_SPELLING,
  JOURNAL_SPELLING,
  type NameSpelling,
  nameKey,
  respellings,
} from './name-query.js';
import type { CrossrefSingleMessage, RawCrossrefFunder, RawCrossrefJournal } from './types.js';

/**
 * Rows the exact-match read asks for. Crossref ranks by relevance, not by equality, and an exact
 * title sat as deep as match 164 (`Science`, of 16,696) in the names measured; 200 journal records
 * are about 650 KB. A page this size or larger has read as much already.
 */
const EXACT_READ_ROWS = 200;

/** Crossref journals search options. `offset` applies to the title-query path only. */
export type JournalsSearchOptions = {
  query?: string;
  issn?: string;
  rows?: number;
  offset?: number;
};

/** Crossref funders search options. `offset` applies to the name-query path only. */
export type FundersSearchOptions = {
  query?: string;
  funderDoi?: string;
  rows?: number;
  offset?: number;
};

/** What came of a query that matched nothing as typed. */
export type Respelling =
  /** `query` matched, and the page is its page. Records spelled as in `apart` are not among them. */
  | { kind: 'matched'; query: string; apart: readonly string[] }
  /** Nothing in `tried` matched either; empty when the query has no respelling. */
  | { kind: 'unmatched'; tried: readonly string[] }
  /** Crossref did not answer for `query`, so whether it matches is unknown; `tried` did not. */
  | { kind: 'unchecked'; query: string; tried: readonly string[] };

/** A record bearing the query as its name, or as the alternate name given. */
export type ExactMatch = {
  /** 1-based, in Crossref's order. */
  position: number;
  name: string | undefined;
  /** The ISSN or registry ID that looks the record up; undefined when it has none registered. */
  id: string | undefined;
  alternateName?: string;
};

/** What the exact-match read settled. */
export type ExactMatches =
  | { kind: 'found'; matches: readonly ExactMatch[] }
  /** Every match was read, and none bears the name. */
  | { kind: 'none' };

/** Result of a journal/funder name search, carrying the upstream total so callers can page. */
export type ListSearchResult<T> = {
  totalResults: number;
  items: T[];
  /** Set only when the query as typed matched nothing. */
  respelling?: Respelling;
  /** Set only when the exact-match read ran and settled whether a match bears the name. */
  exact?: ExactMatches;
};

/** What a record is called and looked up by. */
export type NameEntry = {
  name: string | undefined;
  alternateNames: readonly string[];
  id: string | undefined;
};

/** One of the two name-search routes. */
type NameRoute = {
  path: '/journals' | '/funders';
  spelling: NameSpelling;
  entry(record: unknown): NameEntry;
};

/** A deposited value in another shape reads as absent rather than failing the page around it. */
const Text = z.string().optional().catch(undefined);
const Texts = z.array(z.string().catch('')).catch([]);
const JournalNames = z.object({ title: Text, ISSN: Texts, 'ISSN-L': Text }).catch({ ISSN: [] });
const FunderNames = z.object({ name: Text, 'alt-names': Texts, id: Text }).catch({
  'alt-names': [],
});

/** A journal's title, and the one ISSN to look it up by. */
export function journalEntry(record: unknown): NameEntry {
  const { title, ISSN, 'ISSN-L': linking } = JournalNames.parse(record);
  return {
    name: title === undefined ? undefined : normalizeText(title),
    alternateNames: [],
    id: linking ?? (ISSN[0] || undefined),
  };
}

/** A funder's canonical name, its alternates, and its registry ID. */
export function funderEntry(record: unknown): NameEntry {
  const { name, 'alt-names': alternates, id } = FunderNames.parse(record);
  return {
    name: name === undefined ? undefined : normalizeText(name),
    alternateNames: alternates.map(normalizeText),
    id,
  };
}

const JOURNALS: NameRoute = { path: '/journals', spelling: JOURNAL_SPELLING, entry: journalEntry };
const FUNDERS: NameRoute = { path: '/funders', spelling: FUNDER_SPELLING, entry: funderEntry };

/**
 * Search journals by query, or fetch one by ISSN. The ISSN path is a single-record lookup,
 * so it reports a total of 1 and ignores `offset`.
 */
export async function searchJournals(
  client: CrossrefClient,
  opts: JournalsSearchOptions,
  ctx: Context,
  scope?: RequestScope,
): Promise<ListSearchResult<RawCrossrefJournal>> {
  if (opts.issn) {
    const envelope = await client.request<CrossrefSingleMessage<RawCrossrefJournal>>(
      `/journals/${encodeURIComponent(opts.issn)}`,
      ctx,
      scope,
    );
    return { totalResults: 1, items: [envelope.message] };
  }
  return searchByName(client, JOURNALS, opts, ctx, scope);
}

/**
 * Search funders by query, or fetch one by funder DOI. The DOI path is a single-record
 * lookup, so it reports a total of 1 and ignores `offset`.
 */
export async function searchFunders(
  client: CrossrefClient,
  opts: FundersSearchOptions,
  ctx: Context,
  scope?: RequestScope,
): Promise<ListSearchResult<RawCrossrefFunder>> {
  if (opts.funderDoi) {
    const envelope = await client.request<CrossrefSingleMessage<RawCrossrefFunder>>(
      `/funders/${encodeURIComponent(opts.funderDoi)}`,
      ctx,
      scope,
    );
    return { totalResults: 1, items: [envelope.message] };
  }
  return searchByName(client, FUNDERS, opts, ctx, scope);
}

/** The parameters of one name-search page. */
type NamePage = { query?: string; rows?: number; offset?: number };

/** The page of the first query to match: `query` as typed, then its respellings. */
async function searchByName<T>(
  client: CrossrefClient,
  route: NameRoute,
  { query, rows, offset }: NamePage,
  ctx: Context,
  scope: RequestScope = {},
): Promise<ListSearchResult<T>> {
  const window = { ...(rows !== undefined && { rows }), ...(offset !== undefined && { offset }) };
  if (query === undefined) return listNames<T>(client, route, window, ctx, scope);

  const sideRead = (page: NamePage) =>
    bestEffort(listNames<T>(client, route, page, ctx, { ...scope, singleAttempt: true }), ctx);

  const typed = await listNames<T>(client, route, { ...window, query }, ctx, scope);
  if (typed.totalResults > 0) {
    return withExactMatches(route, typed, { typed: query, sent: query, window }, sideRead);
  }

  const { queries, byApostrophe } = respellings(query, route.spelling);
  const tried: string[] = [];
  for (const form of queries) {
    const page = await sideRead({ ...window, query: form });
    // The next form is not tried in its place: were this one to match on the call for the next
    // page, the two pages would be cut from different lists.
    if (!page) return { ...typed, respelling: { kind: 'unchecked', query: form, tried } };
    if (page.totalResults > 0) {
      const apart = byApostrophe.filter((other) => other !== form && !tried.includes(other));
      const search = { typed: query, sent: form, window };
      return {
        ...(await withExactMatches(route, page, search, sideRead)),
        respelling: { kind: 'matched', query: form, apart },
      };
    }
    tried.push(form);
  }
  return { ...typed, respelling: { kind: 'unmatched', tried } };
}

/**
 * `page` with the records that bear the typed name below it, on a first page that returns only
 * some of its matches and has no record so titled. An alternate name on the page does not stop the
 * read, since an unrelated funder can hold the abbreviation. The names are compared with the query
 * as typed, whose `&` a respelling has dropped.
 */
async function withExactMatches<T>(
  route: NameRoute,
  page: ListSearchResult<T>,
  search: { typed: string; sent: string; window: NamePage },
  sideRead: (page: NamePage) => Promise<ListSearchResult<T> | undefined>,
): Promise<ListSearchResult<T>> {
  const { rows = 0, offset = 0 } = search.window;
  const key = nameKey(search.typed);
  const isWhole = page.items.length >= page.totalResults;
  if (offset > 0 || isWhole || key === '' || rows >= EXACT_READ_ROWS) return page;
  const bears = (name: string | undefined) => name !== undefined && nameKey(name) === key;
  if (page.items.some((record) => bears(route.entry(record).name))) return page;

  const read = await sideRead({ query: search.sent, rows: EXACT_READ_ROWS });
  if (!read) return page;
  const matches = read.items.flatMap((record, i): ExactMatch[] => {
    const { name, alternateNames, id } = route.entry(record);
    if (bears(name)) return [{ position: i + 1, name, id }];
    const alternateName = alternateNames.find(bears);
    return alternateName === undefined ? [] : [{ position: i + 1, name, id, alternateName }];
  });
  if (matches.length > 0) return { ...page, exact: { kind: 'found', matches } };
  return read.items.length >= page.totalResults ? { ...page, exact: { kind: 'none' } } : page;
}

/** One page of a name-search route, or of its unfiltered listing when there is no `query`. */
async function listNames<T>(
  client: CrossrefClient,
  route: NameRoute,
  { query, rows, offset }: NamePage,
  ctx: Context,
  scope: RequestScope,
): Promise<ListSearchResult<T>> {
  const params = new URLSearchParams();
  if (query) params.set('query', query);
  if (rows !== undefined) params.set('rows', String(rows));
  if (offset !== undefined && offset > 0) params.set('offset', String(offset));
  const path = `${route.path}${params.size > 0 ? `?${params}` : ''}`;
  const list = await client.requestList<T>(path, ctx, scope);
  return { totalResults: list['total-results'], items: list.items };
}
