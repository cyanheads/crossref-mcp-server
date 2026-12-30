/**
 * @fileoverview crossref_search_works — searches the Crossref works index by free text and/or
 * filters. The result list pages two ways: by offset up to a ~10K ceiling, and by cursor, which
 * has none. A cursor walk with a query term and no sort is sent as `sort=score`, since Crossref
 * otherwise walks in registration order. A cursor walk ends on the first empty page — any token that page carries is withheld
 * rather than relayed, and every empty page carries a notice naming which of its three causes
 * applies; `format()` renders nothing for such a page unless it carries facets, so that notice
 * leads `content[]`. The row itself — its schema, projection, and Markdown — is in
 * `search-works-summary.ts`, and the names `fields` takes, with the `rows` cap a selection gets,
 * in `search-works-fields.ts`. Each work's author, editor, and contributor lists are cut at
 * authorLimit and its funder list at funderLimit, a cut list is disclosed in `notice`, and crossref_get_work is the
 * route to the entries it left out. `facets` returns value counts over the whole match set, and `rows: 0`
 * returns those counts and the total alone, on a page that is empty by request. A blank optional
 * input is read as omitted.
 * @module mcp-server/tools/definitions/search-works.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { isBlank, nonBlank } from '@/mcp-server/tools/blank-input.js';
import { cursorNotice } from '@/mcp-server/tools/cursor-notice.js';
import { GRANT_TITLE_NOTICE, hasUntitledGrant } from '@/mcp-server/tools/grant-rows.js';
import { mdTextInListItem } from '@/mcp-server/tools/markdown-text.js';
import {
  type ClampedPageSize,
  clampPageSize,
  fitWindow,
  isClampLimitsEnabled,
  pageSizeSchema,
  ROWS_CEILING,
  SEARCH_WORKS_AUTHOR_LIMIT_CAP,
  SEARCH_WORKS_FUNDER_LIMIT_CAP,
  SEARCH_WORKS_ROWS_CAP,
} from '@/mcp-server/tools/page-size.js';
import { addRetractionReasons, SUPPLIES_REASONS } from '@/mcp-server/tools/retraction-reasons.js';
import {
  FIELD_OUTPUTS,
  FREE_TEXT_FIELDS,
  listOf,
  OPT_IN_HOLDINGS,
  OPT_IN_SELECTION,
  resolveSelection,
  SELECTABLE_FIELDS,
  type SelectName,
} from '@/mcp-server/tools/search-works-fields.js';
import {
  carriesAuthorDetails,
  projectWorkSummary,
  WorkSummarySchema,
  workSummaryLines,
} from '@/mcp-server/tools/search-works-summary.js';
import { getCrossrefService } from '@/services/crossref/crossref-service.js';
import {
  CURSOR_START,
  INVALID_CURSOR,
  INVALID_PARAMETER,
  PAGE_TOO_LARGE,
  REQUEST_TOO_LONG,
  SORT_CURSOR_CONFLICT,
  UNKNOWN_FILTER,
  UPSTREAM_ERROR_CONTRACT,
} from '@/services/crossref/upstream-errors.js';
import { doiListNotice, exactTitleNotice } from '@/services/crossref/works-filter.js';
import type { WorksSearchOptions } from '@/services/crossref/works-query.js';

/** Offset ceiling enforced by Crossref before cursor paging is required. */
const OFFSET_CAP = 10_000;

const clampLimits = isClampLimitsEnabled();

/** The names that select a list of people, each of them cut at `authorLimit`. */
const PEOPLE_FIELDS = [
  'author',
  'editor',
  'contributor',
  'chair',
] as const satisfies readonly SelectName[];

/** The names that hold a page to the lower `rows` cap, as a caller reads them. */
const FREE_TEXT = listOf(FREE_TEXT_FIELDS, 'or');

/** The facet names Crossref lists for `/works`, in its order; an unlisted name is a 400. */
const FACET_NAMES = [
  'affiliation',
  'license',
  'container-title',
  'publisher-name',
  'link-application',
  'orcid',
  'update-type',
  'published',
  'funder-name',
  'archive',
  'type-name',
  'relation-type',
  'ror-id',
  'issn',
  'source',
  'journal-issue',
  'category-name',
  'assertion',
  'assertion-group',
  'journal-volume',
  'funder-doi',
] as const;
type FacetName = (typeof FACET_NAMES)[number];

/**
 * Names a caller has from elsewhere for a facet that has one reading: `type` is the filter key, and
 * the description counts works by publisher. `funder` is not here, since two facets count funders.
 */
const FACET_ALIASES = new Map<string, FacetName>([
  ['type', 'type-name'],
  ['publisher', 'publisher-name'],
]);

/** The keys `facets` takes: the facet names, then the aliases. */
const FACET_KEYS = [...FACET_NAMES, 'type', 'publisher'] as const;

/** The facet a key of `facets` asks for. */
const facetNamed = (key: string) => FACET_ALIASES.get(key) ?? (key as FacetName);

/**
 * The most values Crossref returns for one facet: `"*"` asks for this many, and a larger count is
 * answered with this many as if it had been asked for.
 */
const FACET_VALUE_CEILING = 1000;

/**
 * The lists each work is cut on, in the order a page names them. `noun` names the output pair too
 * (`authors` and `authorCount`), `cap` is the most `limitName` applies, and `route` is how
 * crossref_get_work returns the rest: `to page` a list it pages, `for` one it returns whole.
 */
const CUT_LISTS = [
  {
    noun: 'author',
    limitName: 'authorLimit',
    cap: SEARCH_WORKS_AUTHOR_LIMIT_CAP,
    route: 'to page',
  },
  { noun: 'editor', limitName: 'authorLimit', cap: SEARCH_WORKS_AUTHOR_LIMIT_CAP, route: 'for' },
  {
    noun: 'contributor',
    limitName: 'authorLimit',
    cap: SEARCH_WORKS_AUTHOR_LIMIT_CAP,
    route: 'for',
  },
  { noun: 'funder', limitName: 'funderLimit', cap: SEARCH_WORKS_FUNDER_LIMIT_CAP, route: 'for' },
] as const;

/**
 * The page-level disclosure of a per-work cap. The count on each work says which lists were
 * shortened and by how much; this says a cut happened at all, on both result surfaces, without
 * enumerating DOIs a caller can already read off the works array. Raising the limit is advice
 * only below its cap: at it, a larger value clamps back.
 */
function cutListNotice(
  { noun, limitName, cap, route }: (typeof CUT_LISTS)[number],
  { limit, cutWorks, returned }: { limit: number; cutWorks: number; returned: number },
): string {
  const widen =
    limit < cap
      ? `, or raise ${limitName} to widen the cap here`
      : ` — ${cap} is the most ${limitName} applies, so a larger value widens nothing here`;
  return `${noun.charAt(0).toUpperCase()}${noun.slice(1)} lists were capped at ${limit} per work — ${cutWorks} of the ${returned} ${returned === 1 ? 'work' : 'works'} on this page ${cutWorks === 1 ? 'carries' : 'carry'} more ${noun}s than are shown. Each work reports its full deposited total as ${noun}Count; call crossref_get_work with that work doi ${route} its whole ${noun} list${widen}.`;
}

const searchWorksBaseInput = z.object({
  query: z
    .string()
    .optional()
    .describe('Free-text search query, e.g. "CRISPR gene editing" or "climate change adaptation"'),
  queryBibliographic: z
    .string()
    .optional()
    .describe(
      'Whole-citation match to resolve a known reference to its DOI. Combine title, author, year, and container into one string, e.g. "Watson Crick molecular structure of nucleic acids Nature 1953".',
    ),
  queryTitle: z
    .string()
    .optional()
    .describe('Match against work titles only, e.g. "Array programming with NumPy".'),
  queryAuthor: z
    .string()
    .optional()
    .describe('Match against author names only, e.g. "Charles R. Harris".'),
  queryContributor: z
    .string()
    .optional()
    .describe(
      'Match against the names of everyone a work credits: authors, editors, peer reviewers, thesis chairs and readers, grant investigators. Use it for anyone but an author, whom queryAuthor alone finds, e.g. "Saralar" with filter {"type":"peer-review"}.',
    ),
  queryAffiliation: z
    .string()
    .optional()
    .describe(
      'Match against the affiliations of the people a work credits, editors and chairs as well as authors, as the publisher wrote them, e.g. "University of Washington". Any word of the name matches, and any one of those people can be the one it matches, so beside queryAuthor it only narrows namesakes: set authorDetails to see whose affiliation it is. Works that deposit none never match. For one institution exactly, filter on ror-id.',
    ),
  queryContainerTitle: z
    .string()
    .optional()
    .describe('Match against the container title (journal or book name) only, e.g. "Nature".'),
  filter: z
    .record(z.string(), z.string())
    .optional()
    .describe(
      'Crossref filters as an object of hyphenated keys and string values, e.g. {"type":"journal-article","issn":"0028-0836","from-pub-date":"2023-01-01"}; flags such as has-abstract take "true" or "false". A comma ends a value and starts the next filter, so no value can contain one; to match either of two values, repeat the key right after the comma: {"type":"journal-article,type:book"}. One call holds 100 DOIs in a doi filter, or 70 in the long 10.1002/(sici)… form: set rows to their number, and notice names any that matched no record. An aliased DOI matches no row in a doi filter; crossref_get_work resolves it to its prime record. container-title and group-title match the whole title exactly, letter case included; for a journal title matched loosely, filter on issn or pass queryContainerTitle. funder matches only works that name the funder by its Funder Registry ID. ror-id finds the ones that name it by ROR alone, given the ROR crossref_get_work returns in funders[].ror, but also matches author affiliations, so its total is not a funding count; adding has-funder-ror-id "true" narrows it without separating the two. A from-…-date or until-…-date bound takes a date or a UTC time (2025-06-01T10:00:00Z, the form created and deposited come back in). Dissertations and most standards deposit an approval date and no publication date: bound them with from-approved-date and until-approved-date.',
    ),
  fields: z
    .array(z.enum(SELECTABLE_FIELDS).describe('Crossref select name'))
    .optional()
    .describe(
      `Fields to return (reduces payload). Each name fills the output after its arrow: ${FIELD_OUTPUTS}. Omitted or empty, every name but ${listOf(OPT_IN_SELECTION)} is selected; those are returned only when named here. A work's funders are capped at funderLimit, with funderCount the deposited total. A grant record carries no funders: its funder sits under its project, a field a works list cannot select. A selected field absent from a work means the record deposits none or a blank one, or, for original-title, one that repeats title; a work carries titles and subtitles only where it deposits two or more. DOI is always returned whether or not it is listed here, so every result stays resolvable by crossref_get_work, which also returns the fields this list does not cover (institutions, grant projects, peer-review details, and the rest of the record).`,
    ),
  rows: pageSizeSchema(0, ROWS_CEILING, 20).describe(
    `Number of results to return per page (default 20): 0–${SEARCH_WORKS_ROWS_CAP} per call when fields names ${FREE_TEXT}, or is omitted or empty, which selects abstract; 0–${ROWS_CEILING} for every other selection. ${clampLimits ? `A value above ${SEARCH_WORKS_ROWS_CAP} under the first kind of selection returns ${SEARCH_WORKS_ROWS_CAP} and says so in notice, and one above ${ROWS_CEILING} under any other returns ${ROWS_CEILING} the same way — on an offset page the notice also names the offset that continues after the records returned.` : 'Values above the active cap are rejected.'} 0 returns no works, only totalResults and any facets, and does not advance a cursor walk.`,
  ),
  facets: z
    .partialRecord(
      z.enum(FACET_KEYS).describe('Crossref facet name'),
      z
        .union([
          z.literal(''),
          z.literal('*'),
          z.number().int().min(1),
          z
            .string()
            .regex(/^[1-9]\d*$/)
            .describe('A number of values written as a decimal string, e.g. "10"'),
        ])
        .describe(
          `"*" for up to ${FACET_VALUE_CEILING} values, or a number of values; a number above ${FACET_VALUE_CEILING} is applied as ${FACET_VALUE_CEILING}`,
        ),
    )
    .superRefine((facets, ctx) => {
      for (const [alias, name] of FACET_ALIASES) {
        if (Object.hasOwn(facets, alias) && Object.hasOwn(facets, name)) {
          ctx.addIssue({
            code: 'custom',
            path: [alias],
            message: `${alias} is read as ${name}; send one of them, not both.`,
          });
        }
      }
    })
    .optional()
    .describe(
      `Value counts over the whole match set — the records totalResults counts, not just this page — keyed by facet name, each set to "*" or a number of values. The names: ${FACET_NAMES.join(', ')}; type is read as type-name, and publisher as publisher-name. Crossref returns the values with the highest counts, at most ${FACET_VALUE_CEILING} per facet; a facet whose values reach its limit may have more, and notice names it. category-name counts only works registered through 2024, and the category-name filter matches nothing. Example: {"published":"*","publisher-name":10} counts works per publication year and for the 10 publishers with the most. Pair with rows: 0 for the counts alone.`,
    ),
  authorLimit: pageSizeSchema(1, SEARCH_WORKS_AUTHOR_LIMIT_CAP, 25).describe(
    `Maximum number of authors, of editors, and of contributors to return per work (1–${SEARCH_WORKS_AUTHOR_LIMIT_CAP} per call, default 25${clampLimits ? `; a larger value applies ${SEARCH_WORKS_AUTHOR_LIMIT_CAP} and says so in notice` : ''}). Ordinary records fit under the default; large-collaboration papers deposit thousands, and a page of them is large enough to exhaust a client context. Each work reports its full deposited totals as authorCount, editorCount, and contributorCount — call crossref_get_work with that work doi for what this cap left out: it pages the authors and returns every editor and contributor.`,
  ),
  authorDetails: z
    .boolean()
    .default(false)
    .describe(
      'Also return the ORCID, affiliations, and roles deposited for each author, editor, and contributor, as crossref_get_work does. It tells namesakes apart and shows which author is at an institution, and can make a page of names alone up to five times larger. authorLimit still cuts each list. No effect when fields selects none of author, editor, contributor, and chair.',
    ),
  funderLimit: pageSizeSchema(1, SEARCH_WORKS_FUNDER_LIMIT_CAP, 25).describe(
    `Maximum number of funders to return per work (1–${SEARCH_WORKS_FUNDER_LIMIT_CAP} per call, default 25${clampLimits ? `; a larger value applies ${SEARCH_WORKS_FUNDER_LIMIT_CAP} and says so in notice` : ''}). Read only when fields names funder. Ordinary records fit under the default; a large-collaboration paper can deposit several hundred. Each work reports its full deposited total as funderCount — raise this, or call crossref_get_work with that work doi, for the funders this cap left out.`,
  ),
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      'Zero-based result offset for offset-based paging. Cannot be used with cursor. Capped at ~10K: offset + rows cannot pass it, so a page that would returns the rows that fit and says so in notice, and an offset at or past it is refused. Use cursor for deeper paging. Offset pages hold no fixed order: works that tie on the sort value, and all works in a search with filters only and no sort, can change places between identical requests, so successive offsets can repeat or skip some. To read every match once, use cursor="*" with sort="created".',
    ),
  cursor: z
    .string()
    .optional()
    .describe(
      'Cursor token for deep paging. Pass "*" to start cursor-based paging (required past ~10K results), then pass the nextCursor value from each response until a response omits it, which means the list is exhausted. A walk with a query term runs by relevance unless sort is set; a walk with filters only runs in Crossref registration order. Relevance scores shift slightly between identical requests, so a relevance walk can repeat or skip a record at a page boundary — sort:"created" walks every match without repeats. Cannot be combined with offset, or with a publication-date sort (published, published-print, published-online), which Crossref does not walk by cursor.',
    ),
  sort: z
    .union([
      z.literal(''),
      z
        .enum([
          'relevance',
          'score',
          'is-referenced-by-count',
          'published',
          'published-print',
          'published-online',
          'deposited',
          'indexed',
          'created',
          'updated',
          'references-count',
        ])
        .describe('Crossref sort field'),
    ])
    .optional()
    .describe(
      'Sort field. Omitted, an offset page with a query term is ranked by relevance, and so is a cursor walk with one. Works that tie on the sort value can change places between requests, so offset pages can repeat or skip some under any sort; cursor="*" with sort="created" reads every match once. The publication-date sorts (published, published-print, published-online) work with offset paging only — Crossref refuses them alongside cursor; every other sort works with either.',
    ),
  order: z
    .union([z.literal(''), z.enum(['asc', 'desc']).describe('Sort direction')])
    .optional()
    .describe(
      'Sort direction (asc or desc). Applies only alongside sort; without one it has no effect.',
    ),
});

const searchWorksInput = clampLimits
  ? searchWorksBaseInput
  : searchWorksBaseInput.strict().superRefine((val, ctx) => {
      // Above ROWS_CEILING the schema's own maximum has already refused the value.
      const { rowsCap } = resolveSelection(val.fields);
      if (val.rows > rowsCap && val.rows <= ROWS_CEILING) {
        ctx.addIssue({
          code: 'too_big',
          origin: 'number',
          maximum: rowsCap,
          inclusive: true,
          path: ['rows'],
          message: `Too big: expected number to be <=${rowsCap}`,
        });
      }
    });

export const searchWorksTool = tool('crossref_search_works', {
  title: 'Search Works',
  description: `Searches the Crossref works index by free text, structured filters, or both. query matches loosely across all fields; queryTitle, queryAuthor, queryContributor, queryAffiliation, and queryContainerTitle each match one, queryBibliographic resolves a whole citation to its DOI, and all combine. A text query ranks by relevance and matches works holding any of its words, so its total does not count relevant works: list and count with filter. Its doi key reads up to 100 known DOIs in one call, with rows set to their number. updatedBy on a work names each retraction, correction, or other update Crossref records against it; an absent one does not prove there was none. facets counts the matches per publication year, publisher, type, funder, affiliation, and more; rows: 0 returns the counts alone. Each work names its authors, editors, and contributors (peer reviewers, thesis chairs), each list cut at authorLimit beside its full total; authorDetails adds ORCIDs and affiliations, and crossref_get_work returns the rest. Only when fields names them, a work also carries ${OPT_IN_HOLDINGS}. Offset pages stop at ~10K and can repeat or skip works. To read every match once, use cursor="*" with sort="created" and chain nextCursor until a response omits it.`,
  annotations: { readOnlyHint: true, openWorldHint: true },

  input: searchWorksInput,

  /**
   * Crossref's own names for these parameters — the ones the service sends upstream — and `limit`,
   * the page size of `crossref_get_references`: `authorLimit` and `funderLimit` cut lists inside a
   * work, so a bare limit can only mean the works.
   */
  inputAliases: {
    select: 'fields',
    'query.bibliographic': 'queryBibliographic',
    'query.title': 'queryTitle',
    'query.author': 'queryAuthor',
    'query.contributor': 'queryContributor',
    'query.affiliation': 'queryAffiliation',
    'query.container-title': 'queryContainerTitle',
    limit: 'rows',
  },

  output: z.object({
    works: z
      .array(WorkSummarySchema)
      .describe(
        'Matching works. Empty when nothing matched the query, when an offset runs past the end of the results, or on the page that ends a cursor walk — the notice enrichment says which — and on every page requested with rows: 0.',
      ),
    nextCursor: z
      .string()
      .optional()
      .describe(
        'Cursor token to pass as cursor on the next call to continue a cursor walk. Present only on a page requested with cursor that returned works: absent once the walk reaches the end of the list, and on a rows: 0 page, which does not advance it.',
      ),
    facets: z
      .array(
        z
          .object({
            name: z
              .enum(FACET_NAMES)
              .describe(
                'Facet name: type-name for one requested as type, publisher-name for publisher',
              ),
            values: z
              .array(
                z
                  .object({
                    value: z
                      .string()
                      .describe(
                        'The value as Crossref indexes it — a year for published, a name for publisher-name or affiliation, an ORCID or ROR URL for orcid or ror-id, and for type-name a label such as "Conference Paper", which the type-name filter takes and the type filter does not',
                      ),
                    count: z.number().describe('Matching works that carry this value'),
                  })
                  .describe('One facet value'),
              )
              .describe(
                'The values with the highest counts, highest first; a tie is ordered by value, descending, as Crossref sends it. Empty when no matching work carries the facet.',
              ),
          })
          .describe('One facet'),
      )
      .optional()
      .describe(
        'One entry per facet requested, in the order requested. Counts cover every record totalResults counts, not just this page, so every page of a cursor walk carries the same ones. A work that deposits no value for the facet is in no count, and one that carries several (several affiliations, a retraction that is also an erratum) is in each. Absent when facets was not set or was empty.',
      ),
  }),

  enrichment: {
    totalResults: z.number().describe('Total matching records in Crossref'),
    returned: z.number().describe('Number of records returned in this response'),
    truncated: z
      .boolean()
      .optional()
      .describe(
        'True when authorLimit cut the author, editor, or contributor list of at least one work on this page. Absent when it cut none.',
      ),
    cap: z
      .number()
      .optional()
      .describe(
        'The per-work cap applied to the author, editor, and contributor lists on this page. Absent when it cut none.',
      ),
    notice: z
      .string()
      .optional()
      .describe(
        `What a caller has to know about this page, every caveat in one string: why an empty page is empty (nothing matched, an offset past the end, or a finished cursor walk); which DOIs of a doi filter matched no record; which lists or facets were cut and how to read the rest;${clampLimits ? ' a size input above its cap and the value applied;' : ''} a page cut at the ~10K offset ceiling and the route past it; a grant row without its title;${SUPPLIES_REASONS ? ' where the reasons on retraction-watch entries come from and when they were read, why an entry carries none, and any record Retraction Watch files as something other than the type of its entry, such as a reinstatement;' : ''} a filter matched only as typed; or a search whose every term was blank, which lists the whole index. Absent when none applies.`,
      ),
  },

  errors: [
    ...UPSTREAM_ERROR_CONTRACT,
    UNKNOWN_FILTER,
    SORT_CURSOR_CONFLICT,
    INVALID_CURSOR,
    INVALID_PARAMETER,
    REQUEST_TOO_LONG,
    PAGE_TOO_LARGE,
    {
      reason: 'cursor_offset_conflict',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Both cursor and offset were supplied in the same request.',
      recovery:
        'Use cursor or offset, not both. Pass cursor="*" to start cursor-based paging; use offset only for the first ~10K results.',
    },
    {
      reason: 'offset_too_large',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The requested offset is at or past the ~10K limit Crossref puts on offset + rows, so no page of any size starts there.',
      recovery:
        'Switch to cursor-based paging by passing cursor="*" on the first request, then chaining the nextCursor token from each response.',
    },
  ],

  async handler(input, ctx) {
    /**
     * A blank string is not a cursor. Form-based clients send `""` for an optional field
     * nobody filled in, and the service picks its selector by truthiness — so a blank never
     * reaches Crossref and the page comes back through the offset path. Normalizing here is
     * what keeps every guard below reading the value the request will actually carry: the
     * conflict guard stops refusing an offset that has no cursor to conflict with, and the
     * empty-page notice stops calling an offset page a cursor walk.
     */
    const cursor = input.cursor?.trim() || undefined;
    /**
     * The same reading for every other optional string: a blank query term, filter value,
     * `sort`, or `order` is omitted rather than sent. Sent, a blank `query` is ignored upstream
     * but a blank field query matches nothing, and a blank filter value is rejected on a
     * type-checked key and applied as a match on a free-text one — three different answers to
     * a field nobody filled in. A non-blank value goes through exactly as supplied.
     */
    const terms = {
      query: nonBlank(input.query),
      queryBibliographic: nonBlank(input.queryBibliographic),
      queryTitle: nonBlank(input.queryTitle),
      queryAuthor: nonBlank(input.queryAuthor),
      queryContributor: nonBlank(input.queryContributor),
      queryAffiliation: nonBlank(input.queryAffiliation),
      queryContainerTitle: nonBlank(input.queryContainerTitle),
    };
    const filterEntries = Object.entries(input.filter ?? {}).filter(([, value]) => !isBlank(value));
    const filter = filterEntries.length > 0 ? Object.fromEntries(filterEntries) : undefined;
    /**
     * A cursor walk with no sort runs in Crossref registration order, ranking nothing, so a walk
     * with a query term asks for `sort=score` — the ranking an offset page applies by default.
     * `order` is dropped on that walk: Crossref ignores it without a caller sort today, and
     * beside `sort=score` an `asc` would put the least relevant records first. A filter-only
     * walk has no ranking to keep, and an offset page is already ranked.
     */
    const hasQueryTerm = Object.values(terms).some((term) => term !== undefined);
    const relevanceWalk =
      cursor !== undefined && nonBlank(input.sort) === undefined && hasQueryTerm;
    const sort = relevanceWalk ? 'score' : nonBlank(input.sort);
    const order = relevanceWalk ? undefined : nonBlank(input.order);
    /**
     * Dropping blanks can leave a request that searches nothing — `{"queryTitle": ""}` becomes
     * a listing of the whole index. That is only worth saying when a blank was dropped: a call
     * that names no term at all asked for the listing.
     */
    const onlyBlankTerms =
      filter === undefined &&
      !hasQueryTerm &&
      [
        input.query,
        input.queryBibliographic,
        input.queryTitle,
        input.queryAuthor,
        input.queryContributor,
        input.queryAffiliation,
        input.queryContainerTitle,
        ...Object.values(input.filter ?? {}),
      ].some(isBlank);

    // Validate: cursor and offset cannot coexist
    if (cursor !== undefined && input.offset !== undefined) {
      throw ctx.fail(
        'cursor_offset_conflict',
        'Provide cursor or offset, not both.',
        undefined,
        CURSOR_START,
      );
    }

    /**
     * Crossref's ceiling is on offset + rows, so an offset below it still reaches the records up
     * to it with a smaller page — the one reading such a request has, applied the way the
     * per-call cap is rather than refused. Only an offset at or past the ceiling, where no row
     * fits, is refused. Checked before clamping so a refused offset logs no clamp.
     */
    const offset = input.offset;
    if (offset !== undefined && offset >= OFFSET_CAP) {
      throw ctx.fail(
        'offset_too_large',
        `Offset ${offset} is at or past the ~${OFFSET_CAP} limit Crossref puts on offset + rows, so no page starts there.`,
        { offset },
        CURSOR_START,
      );
    }

    // No selection is the default one, never Crossref's whole record.
    const { names: selection, rowsCap } = resolveSelection(input.fields);
    const selects = (name: SelectName) => selection.includes(name);
    /**
     * Clamped once, here, so the offset window, the upstream request, the per-work slices, and
     * the `cap` enrichment all read the sizes actually used. A per-work limit on a list the
     * selection leaves out is applied to nothing, so it is held to its cap without a clamp to
     * report.
     */
    const clampContext = { tool: 'crossref_search_works', log: ctx.log } as const;
    const rowsClamp = clampPageSize('rows', input.rows, rowsCap, clampContext);
    const perWorkLimit = (
      name: 'authorLimit' | 'funderLimit',
      cap: number,
      isRead: boolean,
    ): ClampedPageSize =>
      isRead
        ? clampPageSize(name, input[name], cap, clampContext)
        : { value: Math.min(input[name], cap) };
    const authorLimit = perWorkLimit(
      'authorLimit',
      SEARCH_WORKS_AUTHOR_LIMIT_CAP,
      PEOPLE_FIELDS.some(selects),
    );
    const funderLimit = perWorkLimit(
      'funderLimit',
      SEARCH_WORKS_FUNDER_LIMIT_CAP,
      selects('funder'),
    );
    /**
     * Facets in the order the caller listed them, each with the limit sent. A blank limit is a
     * facet a form left unfilled, read as omitted like a blank filter value, and a count written
     * as a decimal string ("10") is the number it spells. Crossref answers a count above its
     * per-facet ceiling with the ceiling and says nothing, so the clamp is made here, where the
     * page can name the count requested and the one applied. An alias is sent as the facet it names.
     */
    const facetRequests = Object.entries(input.facets ?? {})
      .filter(([, value]) => value !== '')
      .map(([key, value]) => {
        const requested: '*' | number = value === '*' ? '*' : Number(value);
        return {
          name: facetNamed(key),
          requested,
          limit: requested === '*' ? requested : Math.min(requested, FACET_VALUE_CEILING),
        };
      });

    // A cursor page carries no offset, so it has no window.
    const { rows, cut: windowCut } =
      offset === undefined
        ? { rows: rowsClamp.value, cut: undefined }
        : fitWindow(
            'offset',
            offset,
            OFFSET_CAP,
            `~${OFFSET_CAP} limit Crossref puts on offset + rows`,
            input.rows,
            rowsClamp,
          );

    ctx.log.info('Searching works', {
      query: terms.query,
      filter,
      rows,
      cursor,
      offset: input.offset,
    });

    const svc = getCrossrefService();
    const searchOpts: WorksSearchOptions = {
      rows,
      ...(terms.query !== undefined && { query: terms.query }),
      ...(terms.queryBibliographic !== undefined && {
        queryBibliographic: terms.queryBibliographic,
      }),
      ...(terms.queryTitle !== undefined && { queryTitle: terms.queryTitle }),
      ...(terms.queryAuthor !== undefined && { queryAuthor: terms.queryAuthor }),
      ...(terms.queryContributor !== undefined && { queryContributor: terms.queryContributor }),
      ...(terms.queryAffiliation !== undefined && { queryAffiliation: terms.queryAffiliation }),
      ...(terms.queryContainerTitle !== undefined && {
        queryContainerTitle: terms.queryContainerTitle,
      }),
      ...(filter !== undefined && { filter }),
      fields: selection,
      ...(input.offset !== undefined && { offset: input.offset }),
      ...(cursor !== undefined && { cursor }),
      ...(sort !== undefined && { sort }),
      ...(order !== undefined && { order }),
      ...(facetRequests.length > 0 && {
        facets: facetRequests.map(({ name, limit }) => ({ name, limit })),
      }),
    };
    const result = await svc.searchWorks(searchOpts, ctx);

    const works = result.items.map((raw) =>
      projectWorkSummary(raw, {
        selection,
        authorLimit: authorLimit.value,
        authorDetails: input.authorDetails,
        funderLimit: funderLimit.value,
      }),
    );

    const returned = works.length;
    /** Whether this page came back through the cursor, on the normalized value the request carried. */
    const isCursorPage = cursor !== undefined;
    /**
     * The walk is over when a page comes back empty, and this page's item count is the one
     * quantity that says so. Crossref's `next-cursor` is a search-after key — it decodes to
     * `<sort-value>,<DOI>` and changes on every page — and the last partial page of a list
     * still carries one, so a token's presence does not mean more records remain. Crossref
     * has at times also handed a token back on the empty page past the end, which a caller
     * chaining it would re-send forever; today that page carries none, and withholding any it
     * does carry keeps "no continuation field means the list is exhausted" true on every
     * cursor surface this server exposes whichever way upstream answers. `totalResults`
     * cannot serve as the guard: it describes the query and stays at its full value on an
     * exhausted page.
     */
    const nextCursor = returned > 0 ? result.nextCursor : undefined;
    /**
     * Each requested facet as Crossref counted it, in the caller's order, beside the limit it was
     * sent with. Crossref's own facet order is not the request's, and its `value-count` counts
     * the values it returned rather than the distinct values that exist.
     */
    const facets = facetRequests.flatMap(({ name, limit }) => {
      const counted = result.facets?.find((facet) => facet.name === name);
      return counted ? [{ name, limit, values: counted.values }] : [];
    });

    ctx.enrich({ totalResults: result.totalResults, returned });
    /**
     * `notice` is last-wins, and a page can need more than one caveat — an unfiltered listing
     * whose author lists were also capped. Collected and emitted as one string so none
     * silently overwrites another.
     */
    const notices: string[] = [];
    /**
     * The restart advisory asks the caller to compare this page's records with the last and
     * chain the token it returns; a rows: 0 page has neither, and the cursor it was given is
     * still the one to send next, where the advisory then applies.
     */
    const restart = rows === 0 ? undefined : cursorNotice(cursor);
    if (restart) notices.push(restart);
    const next = (offset ?? 0) + returned;
    const walk = `walk the list with cursor="*"${sort?.startsWith('published') ? ' and sort="created" (a cursor cannot walk a publication-date sort)' : ''} and chain nextCursor`;
    if (windowCut) {
      // A window-cut page ends at the ceiling unless the list ends first; only then is there a
      // record past it to route to the cursor.
      notices.push(
        next >= OFFSET_CAP && next < result.totalResults
          ? `${windowCut} — the last records offset paging reaches. To read past them, ${walk}; the walk starts at the first record, not after these.`
          : `${windowCut}.`,
      );
    } else if (rowsClamp.notice) {
      /**
       * This tool has no nextOffset field, so a caller continuing an offset walk adds what it
       * asked for — and offset + the requested rows would skip every record between the cap
       * and the request. The page names the offset that actually follows it; a page there that
       * would pass the ceiling is cut to the rows that fit when it is requested.
       */
      const continuation =
        isCursorPage || returned === 0 || next >= result.totalResults
          ? ''
          : next < OFFSET_CAP
            ? ` Pass offset=${next} for the next page — the offset after the ${returned} records returned, not after the ${input.rows} requested.`
            : ` Records past offset ${next} are beyond the ~${OFFSET_CAP} offset limit. To read them, ${walk}; the walk starts at the first record, not at offset ${next}.`;
      /**
       * A selection the caller wrote is told how a larger page is reached. An omitted or empty
       * `fields` selects every default field and gets the clamp notice alone.
       */
      const tier =
        input.fields?.length && rowsCap < ROWS_CEILING
          ? ` That cap holds for a fields selection including ${FREE_TEXT}; one naming neither takes rows up to ${ROWS_CEILING}.`
          : '';
      notices.push(`${rowsClamp.notice}${tier}${continuation}`);
    }
    if (authorLimit.notice) notices.push(authorLimit.notice);
    if (funderLimit.notice) notices.push(funderLimit.notice);
    for (const { name, requested, limit } of facetRequests) {
      if (requested !== limit) {
        notices.push(
          `facets.${name} ${requested} is above the ${FACET_VALUE_CEILING} values Crossref returns per facet, so ${limit} was applied.`,
        );
      }
    }
    if (result.filterAsTyped) {
      notices.push(
        'With the cleaned-up spelling of its DOIs and titles added, the filter was too long for Crossref, so its values were matched only as typed. Split them across calls to match both spellings.',
      );
    }
    if (onlyBlankTerms) {
      notices.push(
        `Every search term supplied was blank, so none was sent — this page is an unfiltered listing of the whole Crossref works index (${result.totalResults} records), not a match. Supply a non-blank query term or filter value to search.`,
      );
    }
    /**
     * Every empty page says why. `returned === 0` is what makes a page empty; `totalResults`
     * only separates the causes, and keying the notice on it alone left the two commonest
     * empty pages — a walk past the end of a list, an offset past the end of one — carrying
     * no explanation on either result surface. Without facets this tool's whole payload is
     * `works`, so an unannotated empty page renders as nothing at all for a client reading
     * content[], where the journal and funder works lists at least still render their own record.
     *
     * A rows: 0 page is empty by request, so neither past-the-end cause is true of it: its offset
     * is past nothing, and a cursor page it ends is not the end of the walk. Only a match set
     * with nothing in it is still worth naming; with records matched and a cursor, the notice
     * says the walk has not moved.
     */
    if (returned === 0) {
      const total = result.totalResults;
      if (total === 0) {
        notices.push(
          'No results matched the query. Try broadening the search terms or removing filters.',
        );
        const exactTitle = exactTitleNotice(filter);
        if (exactTitle) notices.push(exactTitle);
      } else if (rows === 0) {
        if (isCursorPage) {
          notices.push(
            'rows 0 returns no works, so this page does not advance the cursor walk: nextCursor is absent because no record was read, not because the walk is complete. Pass the same cursor with rows of 1 or more to continue it.',
          );
        }
      } else if (isCursorPage) {
        notices.push(
          `This cursor walk is complete — ${total === 1 ? 'the 1 matching record has' : `all ${total} matching records have`} been returned. nextCursor is withheld on this page; stop chaining it.`,
        );
      } else {
        notices.push(
          `Offset ${input.offset ?? 0} is past the end of this result list — ${total} ${total === 1 ? 'record' : 'records'} matched. Request an offset below ${total}.`,
        );
      }
    }

    /**
     * Read on the first page alone, since a later one says nothing of the DOIs before it, and only
     * where nothing but Crossref's records can leave a DOI out: with no query term, and a filter
     * that went out in full.
     */
    const isFirstPage = !isCursorPage && rows > 0 && (offset ?? 0) === 0;
    if (isFirstPage && !hasQueryTerm && !result.filterAsTyped) {
      const doiList = doiListNotice(filter, {
        found: works.map((work) => work.doi),
        rows,
        totalResults: result.totalResults,
      });
      if (doiList) notices.push(doiList);
    }

    // `truncated` and `cap` report the lists authorLimit cuts; `notice` alone names a funder cut.
    const limits = { authorLimit: authorLimit.value, funderLimit: funderLimit.value };
    for (const list of CUT_LISTS) {
      const { noun, limitName } = list;
      const cutWorks = works.filter(
        (w) => (w[`${noun}Count` as const] ?? 0) > (w[`${noun}s` as const]?.length ?? 0),
      ).length;
      if (cutWorks === 0) continue;
      const limit = limits[limitName];
      if (limitName === 'authorLimit') ctx.enrich({ truncated: true, cap: limit });
      notices.push(cutListNotice(list, { limit, cutWorks, returned }));
    }
    // Only a page that asked for both can tell an untitled grant from a row whose title was not selected.
    if (selects('type') && selects('title') && hasUntitledGrant(works)) {
      notices.push(GRANT_TITLE_NOTICE);
    }
    /**
     * Crossref says how many values it returned, never how many exist, so a facet that returned
     * as many as its limit may have stopped short — and one that returned fewer has none left.
     * The route to the rest depends on the limit: below the ceiling a larger count reaches them,
     * and at it only a narrower match set does.
     */
    const filled = facets
      .map(({ name, limit, values }) => ({
        name,
        limit: limit === '*' ? FACET_VALUE_CEILING : limit,
        returnedValues: values.length,
      }))
      .filter(({ limit, returnedValues }) => returnedValues >= limit);
    const belowCeiling = filled.filter(({ limit }) => limit < FACET_VALUE_CEILING);
    const atCeiling = filled.filter(({ limit }) => limit === FACET_VALUE_CEILING);
    if (belowCeiling.length > 0) {
      const one = belowCeiling.length === 1;
      notices.push(
        `${one ? 'Facet' : 'Facets'} ${listOf(belowCeiling.map(({ name, limit }) => `${name} (${limit})`))} returned as many values as ${one ? 'its limit' : 'their limits'} and may have more: a larger count, up to ${FACET_VALUE_CEILING}, or "*" returns more.`,
      );
    }
    if (atCeiling.length > 0) {
      const one = atCeiling.length === 1;
      notices.push(
        `${one ? 'Facet' : 'Facets'} ${listOf(atCeiling.map(({ name }) => name))} returned ${FACET_VALUE_CEILING} values, the most Crossref returns per facet, and may have more: only a narrower query or filter reaches the rest.`,
      );
    }
    notices.push(...(await addRetractionReasons(works, ctx)));
    if (notices.length > 0) ctx.enrich.notice(notices.join(' '));

    return {
      works,
      ...(nextCursor && { nextCursor }),
      ...(facetRequests.length > 0 && {
        facets: facets.map(({ name, values }) => ({ name, values })),
      }),
    };
  },

  format: (result) => {
    const lines: string[] = [];
    if (result.nextCursor) lines.push(`**Next cursor:** \`${result.nextCursor}\``, '');

    /**
     * Facets lead, since they describe the whole match set rather than this page. A value opens
     * its list item's content, where a leading `#`, `-`, or `19.` would open a block inside the
     * item and lose its marker, and it is unnormalized, so it can carry line breaks that begin
     * more lines: it takes the list-item escape.
     */
    for (const facet of result.facets ?? []) {
      const n = facet.values.length;
      lines.push(
        `**Facet:** ${facet.name} — ${n === 0 ? 'no values' : `${n} ${n === 1 ? 'value' : 'values'}`}`,
        ...facet.values.map(({ value, count }) => `- ${mdTextInListItem(value)}: ${count}`),
        '',
      );
    }

    const onePersonPerLine = carriesAuthorDetails(result.works);
    for (const work of result.works) lines.push(...workSummaryLines(work, onePersonPerLine));

    /**
     * A page with neither a work nor a facet renders nothing of its own. Its counts and the
     * notice naming its cause ride the enrichment trailer, which the framework appends after
     * this — so emitting a block here would put an empty `content[0]` ahead of the only text the
     * page has, and a client that shows the first block would show nothing. nextCursor is never
     * set on an empty page, so nothing else is lost.
     */
    return lines.length === 0 ? [] : [{ type: 'text', text: lines.join('\n') }];
  },
});
