/**
 * @fileoverview crossref_search_funders — finds funders in the Crossref Funder Registry by name or
 * DOI, optionally returning a page of works funded by the matched funder. The funder list and the
 * funded-works list page independently, and their upstream offset ceilings differ by an order of
 * magnitude; the funded-works list also pages by cursor, which has no ceiling and runs
 * newest-registered first rather than newest-published first. A name query
 * matching more than one funder is rejected rather than silently resolved, and a funder the
 * registry has deprecated is reported with its successor's ID rather than redirected to it. A
 * `funder_doi` lookup relays the funder's registry descendants, whose works the funded-works list
 * counts and a `funder` filter on the ID alone does not, and the registry's two work counts, which
 * leave out the grant records both of those count. Every one of these counts reads Funder Registry
 * IDs alone, so none sees a work that names the funder only by ROR. A blank `query` or
 * `funder_doi` is read as omitted, and a page with no funder renders nothing of its own, so the
 * notice naming why leads `content[]`.
 * @module mcp-server/tools/definitions/search-funders.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { isBlank, nonBlank } from '@/mcp-server/tools/blank-input.js';
import { doiFormsText, funderDoiSchema, readFunderDoi } from '@/mcp-server/tools/doi-input.js';
import { GRANT_TITLE_NOTICE, hasUntitledGrant } from '@/mcp-server/tools/grant-rows.js';
import { mdText, mdTextInHeading } from '@/mcp-server/tools/markdown-text.js';
import {
  ambiguousMatch,
  nameSearchNotices,
  noMatchNotice,
  renderNotice,
} from '@/mcp-server/tools/name-search-notice.js';
import {
  CLAMP_CAVEAT,
  listWindowNotice,
  pastEndNotice,
  unfilteredNotice,
  unusedInputNotices,
} from '@/mcp-server/tools/name-search-page.js';
import {
  type ClampedPageSize,
  clampPageSize,
  fitWindow,
  isClampLimitsEnabled,
  pageSizeSchema,
  ROWS_CEILING,
} from '@/mcp-server/tools/page-size.js';
import {
  projectWorksListRow,
  readWorksPage,
  WorksListRowSchema,
  worksListLines,
} from '@/mcp-server/tools/works-list.js';
import { getCrossrefService } from '@/services/crossref/crossref-service.js';
import { normalizeNonEmptyText, normalizeNonEmptyTexts } from '@/services/crossref/markup-text.js';
import { canNameRecord } from '@/services/crossref/name-query.js';
import {
  type FundersSearchOptions,
  identifiesOne,
  type ListSearchResult,
} from '@/services/crossref/name-search.js';
import {
  NAME_SEARCH_OFFSET_CAP,
  nextPageOffset,
  WORKS_OFFSET_CAP,
} from '@/services/crossref/paging.js';
import type { RawCrossrefFunder } from '@/services/crossref/types.js';
import {
  INVALID_CURSOR,
  INVALID_PARAMETER,
  REQUEST_TOO_LONG,
  UPSTREAM_ERROR_CONTRACT,
} from '@/services/crossref/upstream-errors.js';

/** The works every funder count and the funded-works list cover, and the route to the rest. */
const ROR_SCOPE =
  'Covers works that name the funder by Funder Registry ID; one that names it only by ROR is not included. crossref_search_works finds those with filter {"ror-id": "<ROR>"}, taking the ROR that crossref_get_work returns in funders[].ror, but that filter also matches author affiliations, so its total is not a funding count.';

const ROR_NARROWING =
  'Adding "has-funder-ror-id": "true" narrows that filter without separating the two.';

const FunderSchema = z
  .object({
    id: z.string().optional().describe('Funder registry ID'),
    name: z.string().optional().describe('Funder canonical name'),
    altNames: z.array(z.string()).optional().describe('Alternate names for this funder'),
    country: z
      .string()
      .optional()
      .describe(
        'Free-text place the registry records for this funder. Usually a country name, but supranational entries carry values like "European Union" — there is no machine-readable country code on the record.',
      ),
    uri: z.string().optional().describe('Funder registry URI'),
    worksCount: z
      .number()
      .optional()
      .describe(
        `The Funder Registry record's own work count for this ID: the works a crossref_search_works funder filter on the ID matches, less the grant records among them, and not counting the funder's registry descendants (descendantWorksCount adds those). That filter counts every grant DOI the funder registers and this count does not. To count without grants under other filters, call crossref_search_works with filter {"funder": "<id>"} and rows: 0, then subtract from totalResults the Grant count of facets {"type-name": "*"} or the totalResults of the same call with "type": "grant" added to the filter. ${ROR_SCOPE} Returned on a funder_doi lookup; name-query rows omit it.`,
      ),
    descendantWorksCount: z
      .number()
      .optional()
      .describe(
        `The Funder Registry record's work count across this funder and its registry descendants, less grant records: the funded-works list's total (fundedWorksTotal, with include_works) minus the grant records that list counts. ${ROR_SCOPE} Returned on a funder_doi lookup; name-query rows omit it.`,
      ),
    replacedBy: z
      .array(z.string())
      .optional()
      .describe(
        'Registry IDs that supersede this funder. Present only on a deprecated entry — a deprecated funder carries a fraction of its successor\'s works, so re-run with funder_doi set to one of these IDs to reach the current entry. Pass a bare ID ("501100004543") or the full DOI.',
      ),
    replaces: z
      .array(z.string())
      .optional()
      .describe(
        'Registry IDs this funder supersedes. Present only when the funder has absorbed a deprecated entry. A work asserting only one of these IDs is counted by neither the funded-works list nor a crossref_search_works funder filter on this ID; OR them with this ID in that filter to count the funder\'s whole history: {"funder": "<id>,funder:<replaced>,…"}.',
      ),
    descendants: z
      .array(z.string())
      .optional()
      .describe(
        'Registry IDs of every funder below this one in the Funder Registry hierarchy, at every depth, bare as Crossref lists them ("100000054"). Present on a funder_doi lookup of a funder that has any; name-query rows never carry it. The funded-works list counts their works; to count that scope with filters, OR this funder\'s ID and each of these in a crossref_search_works funder filter: {"funder": "<id>,funder:<descendant>,…"}.',
      ),
  })
  .describe('Funder record');

export const searchFundersTool = tool('crossref_search_funders', {
  title: 'Search Funders',
  description:
    'Finds funders registered in the Crossref Funder Registry by name or funder DOI. Provide funder_doi for an exact single-funder lookup — the full DOI ("10.13039/100000001"), with or without a doi: or https://doi.org/ prefix, or the bare registry ID ("100000001") — or query for name-based search. Name-query results page with offset — the nextOffset enrichment carries the value for the following page, up to offset + rows = 100000. Set include_works to true to also return a page of the most recent works funded by the matched funder; that list pages two ways, in two orders. works_offset is the simple one: newest published first, capped ten times lower at works_offset + rows = 10000, and its pages can repeat or skip works that share a publication date. works_cursor has no ceiling and reaches the whole funded-works list without repeats, newest registered first — ordered by the date each DOI was registered with Crossref: pass works_cursor="*" on the first call, then chain the nextWorksCursor token from each response. The two cannot be combined, and a cursor walk always starts at the most recently registered work — it cannot resume from an offset. This list also counts works funded by the funder\'s registry descendants, which a crossref_search_works filter on {"funder": "10.13039/<id>"} does not; a funder_doi lookup returns those descendants\' registry IDs as descendants, and the funder\'s own ID OR\'d with each of them in the funder filter ({"funder": "<id>,funder:<descendant>,…"}) counts the same scope with date, type, or other filters. Both it and that filter count the grant DOIs a funder registers as funded works. Returns funder name, registry ID, country, and alternate names, plus, on a funder_doi lookup, the Funder Registry\'s own work count for the ID and the same with its descendants (descendantWorksCount), both less grant records. The Funder Registry supersedes entries, and a deprecated one answers to the same names as its successor while carrying only a fraction of its works: such a record carries replacedBy with the superseding registry ID and the response carries a notice naming it. The replacement is never followed automatically — re-run with funder_doi set to that ID to get the current entry.',
  annotations: { readOnlyHint: true, openWorldHint: true },

  errors: [
    ...UPSTREAM_ERROR_CONTRACT,
    INVALID_CURSOR,
    INVALID_PARAMETER,
    REQUEST_TOO_LONG,
    {
      reason: 'funder_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'No funder in the Crossref Funder Registry has the ID.',
      recovery:
        'Verify the registry ID (100000001) or full funder DOI (10.13039/100000001) is correct, or use a name query instead.',
    },
    {
      reason: 'ambiguous_funder',
      code: JsonRpcErrorCode.ValidationError,
      when: 'include_works is true but the name query matched more than one funder, or one with a different name while another apostrophe spelling of the query matched others, making the target ambiguous.',
      recovery:
        'Re-run with funder_doi set to one of the registry IDs listed in the error message and in the candidates field of the error data, or narrow the query when the funder you want is not among them.',
    },
    {
      reason: 'offset_too_large',
      code: JsonRpcErrorCode.ValidationError,
      when: 'offset is at or past the 100000-record ceiling Crossref puts on offset + rows on funder name search, so no funder page starts there.',
      recovery:
        'Narrow the name query so the funders you want fall within the first 100000 matches.',
    },
    {
      reason: 'works_offset_too_large',
      code: JsonRpcErrorCode.ValidationError,
      when: 'works_offset is at or past the 10000-record ceiling Crossref puts on works_offset + rows on a funded-works list, so no works page starts there.',
      recovery:
        'Restart the funded-works list with works_cursor="*" and chain the nextWorksCursor token from each response — cursor paging has no offset ceiling and reaches the whole list.',
    },
    {
      reason: 'works_cursor_offset_conflict',
      code: JsonRpcErrorCode.ValidationError,
      when: 'include_works is true and works_cursor was supplied alongside a works_offset above zero.',
      recovery:
        'Page the funded-works list one way or the other. Keep works_cursor and drop works_offset to walk the whole list, or drop works_cursor to stay on offset paging.',
    },
  ],

  input: z.object({
    query: z
      .string()
      .optional()
      .describe(
        'Funder name search query, e.g. "National Science Foundation" or "Wellcome Trust". Each word matches the beginnings of words in a funder\'s name and alternate names, so "Found" also finds "Foundation", but an abbreviation may find nothing: write "National", not "Natl". Accents must match the registered name. A query that matches nothing as typed is tried again respelled (apostrophes, symbols such as "&", dotted initials), and notice names the spelling that matched. Crossref holds an apostrophe as \', ’, a space, or nothing, and one search finds one of these: notice gives an exact name held under another, and names the spellings not searched. Must hold a letter or digit. Ignored when funder_doi is set.',
      ),
    funder_doi: z
      .union([
        z.literal(''),
        funderDoiSchema().describe('Funder registry ID or funder DOI, e.g. "100000001"'),
      ])
      .optional()
      .describe(
        `Funder DOI for exact lookup — the full DOI "10.13039/100000001" (NSF) or the bare registry ID "100000001". ${doiFormsText()} Takes precedence over query.`,
      ),
    include_works: z
      .boolean()
      .default(false)
      .describe(
        `When true, also return a page of works funded by the matched funder. Requires an unambiguous funder — pass funder_doi when a name query matches more than one, or one with a different name while another apostrophe spelling matches others. ${ROR_SCOPE} ${ROR_NARROWING}`,
      ),
    rows: pageSizeSchema(1, ROWS_CEILING, 10).describe(
      isClampLimitsEnabled()
        ? `Maximum funders to return for name queries, or works when include_works is true (1–${ROWS_CEILING} per call, default 10; a larger value returns ${ROWS_CEILING} and says so in notice); a funder_doi lookup without include_works returns its one funder and ignores rows.`
        : `Maximum funders to return for name queries, or works when include_works is true (1–${ROWS_CEILING}, default 10); a funder_doi lookup without include_works returns its one funder and ignores rows.`,
    ),
    offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe(
        'Zero-based offset into the name-query funder list. Pass the nextOffset value from the previous response to continue. Capped at offset + rows = 100000: a page that would pass it returns the funders that fit and says so in notice, and an offset at or past it is refused. Ignored when funder_doi is set, which resolves exactly one record.',
      ),
    works_offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe(
        'Zero-based offset into the funded-works list. Pass the nextWorksOffset value from the previous response to continue. Offset pages can repeat or skip works that share a publication date; use works_cursor to read the whole list. Capped at works_offset + rows = 10000: a page that would pass it returns the works that fit and says so in notice, and a works_offset at or past it is refused. Cannot be combined with works_cursor. Not used without include_works.',
      ),
    works_cursor: z
      .string()
      .optional()
      .describe(
        'Cursor token for reading the whole funded-works list, without repeats and with no offset ceiling. Pass "*" to start the walk at the most recently registered work, then pass the nextWorksCursor value from each response. A walk runs by the date each DOI was registered with Crossref, newest first, not by publication date; created on each row is that date, so it shows how far back a walk has reached. Cannot be combined with works_offset. Not used without include_works.',
      ),
  }),

  /** The name `crossref_get_references` gives its page size; this tool has the one. */
  inputAliases: { limit: 'rows' },

  output: z.object({
    funders: z.array(FunderSchema).describe('Matching funder records'),
    fundedWorks: z
      .array(WorksListRowSchema)
      .optional()
      .describe(
        `Page of works funded by the matched funder, newest first — by publication date on an offset page, by Crossref registration date on a works_cursor page. ${ROR_SCOPE} Only present when include_works is true.`,
      ),
  }),

  enrichment: {
    funderCount: z.number().describe('Number of funder records returned in this page'),
    fundersTotal: z.number().describe('Total funder records matching the query in Crossref'),
    nextOffset: z
      .number()
      .optional()
      .describe(
        'Value to pass as offset on the next call for the following page of funders. Absent when this page ends the matches or reaches the 100000-record offset ceiling.',
      ),
    fundedWorksTotal: z
      .number()
      .optional()
      .describe(
        `Total of the matched funder's funded-works list when include_works is true: works funded by it or its registry descendants, grant records included — every grant DOI the funder and its descendants register counts as a funded work. A funder_doi lookup's descendantWorksCount is this total less those grant records. To count that scope without grants under other filters, OR the funder's ID with its descendants in a crossref_search_works funder filter with rows: 0, then subtract from totalResults the Grant count of facets {"type-name": "*"} or the totalResults of the same call with "type": "grant" added to the filter. ${ROR_SCOPE} ${ROR_NARROWING}`,
      ),
    nextWorksOffset: z
      .number()
      .optional()
      .describe(
        'Value to pass as works_offset on the next call for the following page of funded works, which can repeat or skip works that share a publication date. Absent when this page ends the works list, reaches the 10000-record offset ceiling, or was requested with works_cursor.',
      ),
    nextWorksCursor: z
      .string()
      .optional()
      .describe(
        'Value to pass as works_cursor on the next call for the following page of funded works. Present only on a page requested with works_cursor, and absent once the walk reaches the end of the works list.',
      ),
    notice: z
      .string()
      .optional()
      .describe(
        `Guidance on a page that needs a caveat: an input that was not used (works_offset or works_cursor without include_works, query beside funder_doi), a query that matched only once respelled (naming the spelling searched), a name search whose exact name is not on this first page (naming the registry ID and position of each match that has it, or that none does), a query whose funders can sit under another apostrophe spelling (naming what that one holds, or that it was not searched or not answered), a query nothing matched, an offset or works_offset past the end of a list that did match,${CLAMP_CAVEAT} a page whose offset + rows would pass one of the route offset ceilings, cut to the rows that fit (naming the rows requested and applied), a page that reaches one of those ceilings with records still unretrieved (naming the route to them), a returned funder that the Funder Registry has deprecated in favor of another entry, a funded-works row of type grant, which carries no title (naming crossref_get_work as the call that returns it), a later works_offset page, since offset pages can repeat or skip works (naming the route that does not), or a query or funder_doi supplied blank with nothing else to search by, so the page lists every funder unfiltered. Absent otherwise. A page needing more than one caveat carries them all in this one string.`,
      ),
  },

  enrichmentTrailer: { notice: { render: renderNotice } },

  async handler(input, ctx) {
    /**
     * A blank `query` or `funder_doi` is read as omitted — form-based clients send `""` for a
     * field nobody filled in. Normalized once, here, so every guard below reads the value the
     * request will carry: a blank `funder_doi` must not skip the name-search offset ceiling or
     * stand in as the works-list ID.
     */
    const query = nonBlank(input.query);
    const givenFunderDoi = nonBlank(input.funder_doi);
    const funderDoi =
      givenFunderDoi &&
      readFunderDoi(givenFunderDoi, { tool: 'crossref_search_funders', log: ctx.log });
    const onlyBlankTerms =
      query === undefined &&
      funderDoi === undefined &&
      (isBlank(input.query) || isBlank(input.funder_doi));
    // Beside a funder_doi the query is not sent, so there is nothing to refuse.
    if (funderDoi === undefined && query !== undefined && !canNameRecord(query)) {
      throw ctx.fail(
        'invalid_parameter',
        `query "${query}" has no letter or digit, so it names no funder.`,
        {
          rejected: [{ type: 'query-not-valid', value: query }],
          recovery: {
            hint: 'Pass part of the funder name as query, or a funder_doi to look one funder up.',
          },
        },
      );
    }
    /**
     * A blank string is not a cursor. Form-based clients send `""` for an optional field the
     * user never filled in, and taking that as a cursor picks the cursor path with nothing to
     * send upstream: the request carries neither selector, Crossref answers page one with no
     * `next-cursor`, and the response then withholds every continuation field — which this
     * tool documents as meaning the list is exhausted. Normalized to absent so a blank falls
     * back to offset paging instead of truncating the list to its first page.
     */
    const worksCursor = input.works_cursor?.trim() || undefined;
    /**
     * `notice` is last-wins, and a page can need more than one caveat at once — a deprecated
     * match on a page that also stops at an offset ceiling, or a grant row on the last works page
     * offset paging reaches. Collected and emitted as a single string so neither silently
     * overwrites the other.
     */
    const notices = unusedInputNotices('funder', {
      query,
      id: funderDoi,
      includeWorks: input.include_works,
      worksOffset: input.works_offset,
      worksCursor,
    });
    const flushNotices = () => {
      if (notices.length > 0) ctx.enrich.notice(notices.join(' '));
    };
    /**
     * Both ceilings are on offset + rows, so an offset below one still reaches the records up to
     * it with a smaller page — the one reading such a request has, applied rather than refused.
     * Only an offset at or past a ceiling, where no row fits, is refused. Guards run before
     * clamping so refused requests record no clamp. `rows` is shared by the two lists, capped at
     * `ROWS_CEILING` when either list reads it, and ignored on a single-record `funder_doi` lookup
     * without `include_works`.
     */
    if (!funderDoi && input.offset >= NAME_SEARCH_OFFSET_CAP) {
      throw ctx.fail(
        'offset_too_large',
        `offset ${input.offset} is at or past the ${NAME_SEARCH_OFFSET_CAP}-record ceiling Crossref puts on offset + rows on funder name search, so no funder page starts there.`,
        { offset: input.offset, cap: NAME_SEARCH_OFFSET_CAP },
      );
    }
    /**
     * The guard keys on whether an offset would actually be spent, not on whether the field
     * arrived: `works_offset` carries a schema default of 0, so an omitted field and an
     * explicit 0 are the same value here. Zero is the start of the list and is never sent
     * upstream, so pairing it with a cursor discards nothing — every combination that would
     * have silently dropped one of the two inputs has a nonzero offset and fails here.
     */
    if (input.include_works && worksCursor !== undefined && input.works_offset > 0) {
      throw ctx.fail(
        'works_cursor_offset_conflict',
        `works_cursor and works_offset ${input.works_offset} cannot be combined — Crossref rejects the pair, and the funded-works list pages one way or the other.`,
        { worksOffset: input.works_offset },
      );
    }
    // Unconditional: the guard above leaves works_offset at 0 whenever a cursor is present, and
    // a page at 0 fits the window for every rows after the cap is applied.
    if (input.include_works && input.works_offset >= WORKS_OFFSET_CAP) {
      throw ctx.fail(
        'works_offset_too_large',
        `works_offset ${input.works_offset} is at or past the ${WORKS_OFFSET_CAP}-record ceiling Crossref puts on works_offset + rows on a funded-works list, so no works page starts there.`,
        { worksOffset: input.works_offset, cap: WORKS_OFFSET_CAP },
      );
    }
    const usesRows = !funderDoi || input.include_works;
    const rowsClamp: ClampedPageSize = usesRows
      ? clampPageSize('rows', input.rows, ROWS_CEILING, {
          tool: 'crossref_search_funders',
          log: ctx.log,
        })
      : { value: input.rows };
    const listWindow = funderDoi
      ? { rows: rowsClamp.value }
      : fitWindow(
          'offset',
          input.offset,
          NAME_SEARCH_OFFSET_CAP,
          `${NAME_SEARCH_OFFSET_CAP} ceiling Crossref puts on offset + rows on funder name search`,
          input.rows,
          rowsClamp,
        );
    // Without include_works, works_offset is never sent and has no window.
    const worksWindow = input.include_works
      ? fitWindow(
          'works_offset',
          input.works_offset,
          WORKS_OFFSET_CAP,
          `${WORKS_OFFSET_CAP} ceiling Crossref puts on works_offset + rows on a funded-works list`,
          input.rows,
          rowsClamp,
        )
      : { rows: rowsClamp.value };
    // A page its window cut names the clamp in that sentence.
    const clampNotice = listWindow.cut ? undefined : rowsClamp.notice;

    ctx.log.info('Searching funders', { query, funderDoi, offset: input.offset });
    const svc = getCrossrefService();
    const scope = { deadline: svc.openCall() };

    const funderOpts: FundersSearchOptions = {
      rows: listWindow.rows,
      offset: input.offset,
      mustIdentify: input.include_works,
      ...(query !== undefined && { query }),
      ...(funderDoi !== undefined && { funderDoi }),
    };

    let fundersResult: ListSearchResult<RawCrossrefFunder>;
    try {
      fundersResult = await svc.searchFunders(funderOpts, ctx, scope);
    } catch (err) {
      if (funderDoi && err instanceof McpError && err.code === -32001) {
        throw ctx.fail('funder_not_found', `No funder found for DOI: ${funderDoi}`, { funderDoi });
      }
      throw err;
    }

    const rawFunders = fundersResult.items;
    const fundersTotal = fundersResult.totalResults;
    const listContinuation = nextPageOffset({
      offset: input.offset,
      returned: rawFunders.length,
      total: fundersTotal,
      cap: NAME_SEARCH_OFFSET_CAP,
    });

    /**
     * `replaced-by` and `replaces` come back on every funder record, on both the single
     * lookup and the name search, as arrays that are empty when the relationship does not
     * apply. Projected only when non-empty so an ordinary funder does not carry a
     * meaningless `replacedBy: []`. `descendants` follows the same rule and rides the
     * single-record lookup only: the list runs to 195 IDs on an umbrella funder, about 2.5 KB
     * on each surface, which a name-query page of them would repeat per row.
     */
    const funders = rawFunders.map((f) => {
      const name = normalizeNonEmptyText(f.name);
      const altNames = normalizeNonEmptyTexts(f['alt-names']);
      const country = normalizeNonEmptyText(f.location);
      return {
        ...(f.id !== undefined && { id: f.id }),
        ...(name !== undefined && { name }),
        ...(altNames && { altNames }),
        ...(country !== undefined && { country }),
        ...(f.uri !== undefined && { uri: f.uri }),
        ...(f['work-count'] !== undefined && { worksCount: f['work-count'] }),
        ...(f['descendant-work-count'] !== undefined && {
          descendantWorksCount: f['descendant-work-count'],
        }),
        ...(f['replaced-by']?.length && { replacedBy: f['replaced-by'] }),
        ...(f.replaces?.length && { replaces: f.replaces }),
        ...(funderDoi !== undefined && f.descendants?.length && { descendants: f.descendants }),
      };
    });

    const listEnrichment = {
      funderCount: funders.length,
      fundersTotal,
      ...(listContinuation.kind === 'next' && { nextOffset: listContinuation.offset }),
    };

    notices.push(...nameSearchNotices('funder', query, fundersResult));
    if (onlyBlankTerms) notices.push(unfilteredNotice('funder', fundersTotal));
    const deprecation = deprecationNotice(funders);
    if (deprecation) notices.push(deprecation);
    const windowNotice = listWindowNotice('funder', listWindow, listContinuation, fundersTotal);
    if (windowNotice) notices.push(windowNotice);

    if (!input.include_works || funders.length === 0) {
      ctx.enrich(listEnrichment);
      if (clampNotice) notices.push(clampNotice);
      // An empty page has two causes a caller reading only content[] cannot otherwise tell
      // apart: nothing matched, or the offset ran off the end of a list that did match.
      if (funders.length === 0) {
        notices.push(
          fundersTotal > 0
            ? pastEndNotice('funder', input.offset, fundersTotal)
            : noMatchNotice('funder', query, fundersResult),
        );
      }
      flushNotices();
      return { funders };
    }

    // A name query can match several funders. Reject rather than resolve one silently — funded
    // works carry no funder attribution of their own, so a caller reading the response would
    // have no way to tell which funder they belong to. The test is the upstream match count,
    // not this page's length: a page holding one of many matches (rows=1, or the tail of a
    // list) identifies no funder the caller chose. Nor does a lone match with another name, when
    // other funders spell the name's apostrophe another way.
    if (!funderDoi && !identifiesOne(fundersResult)) {
      const { message, data } = ambiguousMatch('funder', query, fundersResult, listWindow.rows);
      throw ctx.fail('ambiguous_funder', message, data);
    }

    const firstFunder = rawFunders[0];
    const funderId = firstFunder?.id ?? funderDoi;
    if (!funderId) {
      ctx.enrich(listEnrichment);
      if (clampNotice) notices.push(clampNotice);
      flushNotices();
      return { funders };
    }

    const worksResult = await svc.getFunderWorks(
      funderId,
      worksCursor !== undefined
        ? { rows: worksWindow.rows, cursor: worksCursor }
        : { rows: worksWindow.rows, offset: input.works_offset },
      ctx,
      scope,
    );
    const page = readWorksPage(
      'funder',
      worksResult,
      { cursor: worksCursor, offset: input.works_offset, window: worksWindow },
      clampNotice,
    );
    ctx.enrich({
      ...listEnrichment,
      fundedWorksTotal: worksResult.totalResults,
      ...page.continuation,
    });
    const fundedWorks = worksResult.items.map(projectWorksListRow);
    notices.push(...page.notices);
    // WORKS_LIST_SELECT always selects `type` and `title`, so an untitled grant row is one that
    // deposited no title, not one whose title went unrequested.
    if (hasUntitledGrant(fundedWorks)) notices.push(GRANT_TITLE_NOTICE);
    if (page.offsetWalkNotice) notices.push(page.offsetWalkNotice);
    flushNotices();

    return {
      funders,
      fundedWorks,
    };
  },

  format: (result) => {
    /**
     * A page with no funder renders nothing of its own: the counts and the notice naming why
     * ride the enrichment trailer appended after this, which then leads `content[]` instead of
     * following an empty block. fundedWorks is never set without a funder.
     */
    if (result.funders.length === 0) return [];

    const lines: string[] = [];

    for (const f of result.funders) {
      lines.push(`## ${f.name ? mdTextInHeading(f.name) : (f.id ?? '(unknown)')}`);
      if (f.id) lines.push(`**ID:** ${f.id}`);
      if (f.uri) lines.push(`**URI:** ${f.uri}`);
      if (f.country) lines.push(`**Country:** ${mdText(f.country)}`);
      if (f.altNames?.length) lines.push(`**Also known as:** ${f.altNames.map(mdText).join(', ')}`);
      if (f.worksCount !== undefined) lines.push(`**Registry work count:** ${f.worksCount}`);
      if (f.descendantWorksCount !== undefined)
        lines.push(`**Registry work count with descendants:** ${f.descendantWorksCount}`);
      if (f.replacedBy?.length)
        lines.push(`**Deprecated — replaced by:** ${f.replacedBy.join(', ')}`);
      if (f.replaces?.length) lines.push(`**Replaces:** ${f.replaces.join(', ')}`);
      if (f.descendants?.length)
        lines.push(`**Descendants (${f.descendants.length}):** ${f.descendants.join(', ')}`);
      lines.push('');
    }
    lines.push(...worksListLines('Funded works', result.fundedWorks));

    return [{ type: 'text', text: lines.join('\n') }];
  },
});

// --- Helpers ---

/**
 * Notice text for deprecated funder records on a page, or undefined when there are none.
 *
 * A superseded registry entry answers to the same name and abbreviation as its successor
 * while carrying only the works registered against the old ID, so a caller who lands on one
 * is handed an undercount as the answer. Naming the successor puts the fact on `content[]`,
 * where the record's own `replacedBy` field is otherwise the only trace. The replacement is
 * never followed — resolving to a funder the caller did not ask for would be worse than the
 * undercount, so the successor ID is reported and the choice left to the caller.
 */
function deprecationNotice(
  funders: Array<{ id?: string; name?: string; replacedBy?: string[] }>,
): string | undefined {
  const deprecated = funders.filter((f) => f.replacedBy?.length);
  if (deprecated.length === 0) return;
  const listed = deprecated
    .map(
      (f) =>
        `"${f.name ?? f.id ?? '(unnamed)'}" (${f.id ?? 'no registry ID'}) → ${f.replacedBy?.join(', ')}`,
    )
    .join('; ');
  const subject =
    deprecated.length === 1
      ? 'One returned funder is'
      : `${deprecated.length} returned funders are`;
  return `${subject} deprecated in the Crossref Funder Registry and superseded by another entry: ${listed}. A deprecated entry keeps only the works registered against its own ID, so its work counts and funded-works list undercount the current funder. Re-run with funder_doi set to the superseding registry ID for the current record — this response was not redirected.`;
}
