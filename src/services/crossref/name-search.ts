/**
 * @fileoverview The `/journals`, `/funders`, and `/members` name searches, and the single-record
 * lookups the first two answer by ISSN or funder ID. A name search sends the query as typed. When that
 * matches nothing it tries the respellings of `name-query.ts`, and the first query to match
 * answers. What the answer leaves out — the exact name further down its list, and the records
 * that spell the name's apostrophe another way — is read by `name-checks.ts`. Every request after
 * the typed one is a side request: Crossref failing it leaves the page already in hand.
 * @module services/crossref/name-search
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { bestEffort, type CrossrefClient, type RequestScope } from './crossref-client.js';
import { checkNames, NAME_READ_ROWS, type NameChecks } from './name-checks.js';
import {
  FUNDER_SPELLING,
  JOURNAL_SPELLING,
  MEMBER_SPELLING,
  type NameSpelling,
  respellings,
} from './name-query.js';
import { funderEntry, journalEntry, memberEntry, type NameEntry } from './name-records.js';
import type { RawCrossrefFunder, RawCrossrefJournal, RawCrossrefMember } from './types.js';

/** The parameters of a name search. */
export type NameSearchOptions = {
  query?: string;
  rows?: number;
  offset?: number;
  /**
   * Set when a lone match is to be taken as the record named, as the source of a works list is.
   * Every other spelling of the name is then read first, and `identifiesOne` says what came of it.
   */
  mustIdentify?: boolean;
};

/** Crossref journals search options. Everything but `issn` applies to the title-query path only. */
export type JournalsSearchOptions = NameSearchOptions & { issn?: string };

/** Crossref funders search options. All but `funderDoi` apply to the name-query path only. */
export type FundersSearchOptions = NameSearchOptions & { funderDoi?: string };

/** What came of a query that matched nothing as typed. */
export type Respelling =
  /** `query` matched, and the page is its page. */
  | { kind: 'matched'; query: string }
  /** Nothing in `tried` matched either; empty when the query has no respelling. */
  | { kind: 'unmatched'; tried: readonly string[] }
  /**
   * Crossref did not answer for `query`, so whether it matches is unknown, and `untried`, the
   * respellings after it, were not sent; `tried`, those before it, matched nothing.
   */
  | {
      kind: 'unchecked';
      query: string;
      untried: readonly string[];
      tried: readonly string[];
    };

/**
 * Result of a name search, carrying the upstream total so callers can page.
 * `exact` is set only when the exact-match read ran and settled whether a match bears the name;
 * `spellings`, only when another spelling of the name can hold records the page's list does not.
 */
export type ListSearchResult<T> = NameChecks & {
  totalResults: number;
  items: T[];
  /** Set only when the query as typed matched nothing. */
  respelling?: Respelling;
};

/** One of the three name-search routes. */
type NameRoute = {
  path: '/journals' | '/funders' | '/members';
  spelling: NameSpelling;
  entry(record: unknown): NameEntry;
};

const JOURNALS: NameRoute = { path: '/journals', spelling: JOURNAL_SPELLING, entry: journalEntry };
const FUNDERS: NameRoute = { path: '/funders', spelling: FUNDER_SPELLING, entry: funderEntry };
const MEMBERS: NameRoute = { path: '/members', spelling: MEMBER_SPELLING, entry: memberEntry };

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
    const record = await client.requestRecord<RawCrossrefJournal>(
      `/journals/${encodeURIComponent(opts.issn)}`,
      ctx,
      scope,
    );
    return { totalResults: 1, items: [record] };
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
    const record = await client.requestRecord<RawCrossrefFunder>(
      `/funders/${encodeURIComponent(opts.funderDoi)}`,
      ctx,
      scope,
    );
    return { totalResults: 1, items: [record] };
  }
  return searchByName(client, FUNDERS, opts, ctx, scope);
}

/** Search members by name. Each item is the whole record `/members/{id}` returns. */
export function searchMembers(
  client: CrossrefClient,
  opts: NameSearchOptions,
  ctx: Context,
  scope?: RequestScope,
): Promise<ListSearchResult<RawCrossrefMember>> {
  return searchByName(client, MEMBERS, opts, ctx, scope);
}

/**
 * Whether a `mustIdentify` search named one record: its query matched one, and no other spelling
 * that was read holds another. One that went unread or unanswered does not decide it, and is the
 * caller's to mention.
 */
export function identifiesOne({ totalResults, spellings = [] }: ListSearchResult<unknown>) {
  return (
    totalResults === 1 &&
    spellings.every((other) => other.kind !== 'read' || other.totalResults <= other.repeats)
  );
}

/** The parameters of one name-search page. */
type NamePage = Pick<NameSearchOptions, 'query' | 'rows' | 'offset'>;

/** The page of the first query to match: `query` as typed, then its respellings. */
async function searchByName<T>(
  client: CrossrefClient,
  route: NameRoute,
  { query, rows, offset, mustIdentify = false }: NameSearchOptions,
  ctx: Context,
  scope: RequestScope = {},
): Promise<ListSearchResult<T>> {
  const window = { ...(rows !== undefined && { rows }), ...(offset !== undefined && { offset }) };
  if (query === undefined) return listNames<T>(client, route, window, ctx, scope);

  const sideRead = (page: NamePage, deadline = scope.deadline) => {
    const side = { ...scope, deadline, sideRequest: true };
    return bestEffort(listNames<T>(client, route, page, ctx, side), ctx);
  };
  /** The page `matched` answered with, and what the reads beside it settled. */
  const answer = async (
    page: ListSearchResult<T>,
    matched: string,
    empty: readonly string[],
  ): Promise<ListSearchResult<T>> => {
    // A works list follows a lone match. It keeps the whole time one request may take, retries
    // included, so a slow check never costs a caller the works of the record in hand.
    const precedesWorks = mustIdentify && page.totalResults === 1;
    const deadline = scope.deadline && {
      ...scope.deadline,
      endsAt: scope.deadline.endsAt - (precedesWorks ? client.requestDeadlineMs : 0),
    };
    const checks = await checkNames(
      {
        typed: query,
        matched,
        empty,
        totalResults: page.totalResults,
        entries: page.items.map(route.entry),
        rows: rows ?? 0,
        offset: offset ?? 0,
        mustIdentify,
      },
      route.spelling,
      async (name) => {
        if (deadline && deadline.endsAt <= Date.now()) return;
        const list = await sideRead({ query: name, rows: NAME_READ_ROWS }, deadline);
        return list && { totalResults: list.totalResults, entries: list.items.map(route.entry) };
      },
    );
    return { ...page, ...checks };
  };

  const typed = await listNames<T>(client, route, { ...window, query }, ctx, scope);
  if (typed.totalResults > 0) return answer(typed, query, []);

  const forms = respellings(query, route.spelling);
  for (const [i, form] of forms.entries()) {
    const tried = forms.slice(0, i);
    const page = await sideRead({ ...window, query: form });
    // The next form is not tried in its place: were this one to match on the call for the next
    // page, the two pages would be cut from different lists.
    if (!page) {
      const untried = forms.slice(i + 1);
      return { ...typed, respelling: { kind: 'unchecked', query: form, untried, tried } };
    }
    if (page.totalResults > 0) {
      const respelling = { kind: 'matched', query: form } as const;
      return { ...(await answer(page, form, [query, ...tried])), respelling };
    }
  }
  return { ...typed, respelling: { kind: 'unmatched', tried: forms } };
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
