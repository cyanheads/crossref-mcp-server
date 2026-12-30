/**
 * @fileoverview Works-list requests and answers: the query string of a `/works` search and of the
 * journal and funder works lists, the ISSNs of a journal record a works list can be read under, and
 * the page Crossref answers with, facet counts included. The filter's own rules are in
 * `works-filter.ts`.
 * @module services/crossref/works-query
 */

import { z } from '@cyanheads/mcp-ts-core';
import type { CrossrefListMessage, RawCrossrefWork } from './types.js';
import { MALFORMED_RESPONSE, upstreamError } from './upstream-errors.js';
import { issnRun, worksFilterParam } from './works-filter.js';

/** Crossref works search options. */
export type WorksSearchOptions = {
  query?: string;
  queryBibliographic?: string;
  queryTitle?: string;
  queryAuthor?: string;
  queryContributor?: string;
  queryAffiliation?: string;
  queryContainerTitle?: string;
  filter?: Record<string, string>;
  fields?: readonly string[];
  rows?: number;
  offset?: number;
  cursor?: string;
  sort?: string;
  order?: string;
  /** Facets to count over the match set, sent as `facet=`; an empty list sends none. */
  facets?: readonly WorksFacetRequest[];
};

/** One facet to count: a Crossref facet name and how many values to return (`*` is up to 1000). */
export type WorksFacetRequest = { name: string; limit: number | '*' };

/** One facet's values over the match set, highest count first. */
export type WorksFacet = { name: string; values: Array<{ value: string; count: number }> };

/**
 * Paging options for the journal and funder works lists — `/works` filtered on a journal's ISSNs,
 * and the `/funders/{id}/works` sub-resource. `cursor` and `offset` are alternatives, not a
 * pair — Crossref rejects the combination with
 * `cursor-with-offset-or-sample`, so `cursor` wins here and callers validate ahead of the call.
 * The two modes also order the list differently: an offset page is newest-published first, a
 * cursor walk newest-registered first — see `worksListPageParams`.
 */
export type WorksListOptions = {
  rows: number;
  offset?: number;
  cursor?: string;
};

/** Result of a works search, including pagination metadata. */
export type WorksSearchResult = {
  totalResults: number;
  nextCursor?: string | undefined;
  items: RawCrossrefWork[];
  /** Present when the response carried facet counts, in the order Crossref sent the facets. */
  facets?: WorksFacet[];
  /** Set when the filter was too long with its titles' and DOIs' second spellings, and went without. */
  filterAsTyped?: true;
};

/**
 * A works-list path with its query string. The commas joining filter pairs and select names stay
 * commas, which a query string allows: encoded, each takes three characters of the request length
 * Crossref's web server limits.
 */
export function worksPath(route: string, params: URLSearchParams): string {
  return params.size > 0 ? `${route}?${params.toString().replaceAll('%2C', ',')}` : route;
}

/**
 * The parameters of a `/works` search: queries, filter, field selection, paging, and facets.
 * `filterAsTyped` sends each filter value in the caller's spelling alone (`worksFilterParam`).
 */
export function worksSearchParams(
  opts: WorksSearchOptions,
  filterAsTyped = false,
): URLSearchParams {
  const params = new URLSearchParams();
  if (opts.query) params.set('query', opts.query);
  // Field-specific query.* params scope matching to one indexed field and combine
  // with each other and with the generic query. Keys are hyphenated per Crossref.
  if (opts.queryBibliographic) params.set('query.bibliographic', opts.queryBibliographic);
  if (opts.queryTitle) params.set('query.title', opts.queryTitle);
  if (opts.queryAuthor) params.set('query.author', opts.queryAuthor);
  if (opts.queryContributor) params.set('query.contributor', opts.queryContributor);
  if (opts.queryAffiliation) params.set('query.affiliation', opts.queryAffiliation);
  if (opts.queryContainerTitle) params.set('query.container-title', opts.queryContainerTitle);
  if (opts.rows != null) params.set('rows', String(opts.rows));

  if (opts.cursor) {
    params.set('cursor', opts.cursor);
  } else if (opts.offset != null && opts.offset > 0) {
    params.set('offset', String(opts.offset));
  }

  if (opts.sort) params.set('sort', opts.sort);
  if (opts.order) params.set('order', opts.order);

  if (opts.filter && Object.keys(opts.filter).length > 0) {
    params.set('filter', worksFilterParam(opts.filter, filterAsTyped));
  }

  /**
   * select= on /works (search), never on /works/{doi}, which refuses the parameter.
   * crossref_search_works always names its fields — the caller's selection, or when there is
   * none its default one, every name its summary projects but the opt-in ones — so a page never
   * carries whole records.
   *
   * DOI is force-included in every projection: it is the work summary's only
   * identifier and the sole key that chains into /works/{doi}, so a projection
   * that drops it yields records nothing downstream can resolve. Crossref's
   * select names are case-sensitive ("DOI" is valid, "doi" is rejected as
   * select-not-available), so the dedupe matches exactly. crossref_search_works
   * admits only the names its summary projects: before a name reaches here, one in
   * another case is respelled as listed and an unlisted one is refused.
   */
  if (opts.fields && opts.fields.length > 0) {
    const fields = opts.fields.includes('DOI') ? opts.fields : ['DOI', ...opts.fields];
    params.set('select', fields.join(','));
  }

  // Beside select=, never in place of it: the counts cover the whole match set either way.
  if (opts.facets?.length) {
    params.set('facet', opts.facets.map(({ name, limit }) => `${name}:${limit}`).join(','));
  }
  return params;
}

/**
 * The distinct ISSNs Crossref reads from `values`, in first-seen order, each the run
 * `issnRun` finds written as `NNNN-NNNX`; a value with no run is left out. The values are a
 * journal record's ISSNs headed for an `issn` filter, which Crossref splits on commas with no
 * escape, so writing each as the one ISSN read from it is what keeps a value carrying
 * `,from-pub-date:…` or `,issn:…` from adding a pair of its own.
 *
 * Exported for `crossref_search_journals`, which decides by the same rule whether a matched
 * journal has a works list to look up at all: a record whose every ISSN entry yields nothing
 * here has none, exactly as a record listing no ISSN.
 */
export function readableIssns(values: readonly string[]): string[] {
  const issns = new Set<string>();
  for (const value of values) {
    const run = issnRun(value);
    if (run) issns.add(`${run.slice(0, 4)}-${run.slice(4)}`);
  }
  return [...issns];
}

/**
 * The select names a row of the journal and funder works lists reads: `DOI`, `title`,
 * `original-title`, `type`, `created`, the three date sources `published` is resolved from, and
 * `is-referenced-by-count`. Both lists project the same row (`projectWorksListRow` in
 * `works-list.ts`), so one list serves both. A raw key the projection starts reading joins this
 * list in the same change, or it reads as absent on every record — the projection tests cut full
 * records to this list and compare.
 *
 * Without a selection Crossref returns whole records, reference lists included: a 1000-row NSF
 * works page is 23.3 MB upstream, 0.39 MB under this one, for identical output.
 */
const WORKS_LIST_SELECT = [
  'DOI',
  'title',
  'original-title',
  'type',
  'created',
  'published',
  'published-print',
  'published-online',
  'is-referenced-by-count',
].join(',');

/**
 * The query string for one page of the journal or funder works list — `/works` filtered on a
 * journal's ISSNs, or `/funders/{id}/works`. Cursor and offset are mutually exclusive upstream,
 * so only one is ever written — the same precedence `worksSearchParams` uses — and an offset of 0 is
 * the start of the list, left off the query string entirely. Every page names
 * `WORKS_LIST_SELECT`, on a cursor walk as on an offset page.
 *
 * Both modes read newest first, by different dates. An offset page sorts by publication date.
 * A cursor walk cannot: Crossref refuses every publication-date sort alongside a cursor
 * (`sort-criteria-incompatible-with-cursor`), and a walk with no sort runs oldest-registered
 * first, which would put decades-old works at the head of a "most recent" list. So a walk sorts
 * by `created` — the date the DOI was first registered — which Crossref walks by cursor and
 * which never changes under a record, so a walk cannot reorder mid-way.
 */
export function worksListPageParams(opts: WorksListOptions): URLSearchParams {
  const params = new URLSearchParams({ rows: String(opts.rows) });
  if (opts.cursor) {
    params.set('cursor', opts.cursor);
    params.set('sort', 'created');
  } else {
    if (opts.offset != null && opts.offset > 0) params.set('offset', String(opts.offset));
    params.set('sort', 'published');
  }
  params.set('order', 'desc');
  params.set('select', WORKS_LIST_SELECT);
  return params;
}

/** One page of a works list as the tools read it. */
export function toWorksSearchResult(
  msg: CrossrefListMessage<RawCrossrefWork>['message'],
): WorksSearchResult {
  const facets = msg.facets === undefined ? undefined : readFacets(msg.facets);
  return {
    totalResults: msg['total-results'],
    items: msg.items,
    ...(msg['next-cursor'] !== undefined && { nextCursor: msg['next-cursor'] }),
    ...(facets !== undefined && { facets }),
  };
}

/**
 * An object read as its own entries. A facet value is upstream text — an affiliation or a
 * container title can be spelled `constructor` or `__proto__` — so it stays a string in a pair:
 * never a key looked up on `{}`, and never one a record schema drops when it copies the object.
 * Anything else reaches the pair schema as `null` and fails it — a list included, which would
 * otherwise pass as pairs already made.
 */
function ownEntries<T extends z.ZodType>(value: T) {
  return z.preprocess(
    (raw) =>
      raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? Object.entries(raw) : null,
    z.array(z.tuple([z.string(), value])),
  );
}

/** `message.facets`: each facet name mapped to `{ "value-count": n, values: { value: count } }`. */
const FacetsSchema = ownEntries(z.object({ values: ownEntries(z.number().int().nonnegative()) }));

/**
 * Each facet with its values highest count first, a tie broken by value in descending code-unit
 * order — the order Crossref sends them in, matched on every facet of every capture taken.
 * `JSON.parse` cannot keep that order: it moves integer-like keys (a year, an issue or volume
 * number) ahead of every other key, ascending, so `published` would otherwise open on its oldest
 * year. A block in any other shape fails the call rather than reading as counts it does not hold.
 */
function readFacets(raw: unknown): WorksFacet[] {
  const parsed = FacetsSchema.safeParse(raw);
  if (!parsed.success) {
    throw upstreamError(
      MALFORMED_RESPONSE,
      'Crossref returned HTTP 200 with facet counts in a shape this server does not read.',
      {
        hint: 'Do not repeat the call unchanged — the same request returns the same facet block. Send it without facets to read the works and totalResults, or report the query that reproduces it.',
        cause: parsed.error,
      },
    );
  }
  return parsed.data.map(([name, { values }]) => ({
    name,
    values: values
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || (a.value < b.value ? 1 : a.value > b.value ? -1 : 0)),
  }));
}
