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
 * leave out the grant records both of those count. A blank `query` or `funder_doi` is read
 * as omitted, and a page with no funder renders nothing of its own, so the notice naming why
 * leads `content[]`.
 * @module mcp-server/tools/definitions/search-funders.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { isBlank, nonBlank } from '@/mcp-server/tools/blank-input.js';
import { cursorNotice } from '@/mcp-server/tools/cursor-notice.js';
import { GRANT_TITLE_NOTICE, hasUntitledGrant } from '@/mcp-server/tools/grant-rows.js';
import { mdText, mdTextInHeading } from '@/mcp-server/tools/markdown-text.js';
import {
  type ClampedPageSize,
  clampPageSize,
  fitWindow,
  isClampLimitsEnabled,
  pageSizeSchema,
  ROWS_CEILING,
} from '@/mcp-server/tools/page-size.js';
import {
  type FundersSearchOptions,
  getCrossrefService,
  type ListSearchResult,
  NAME_SEARCH_OFFSET_CAP,
  nextPageOffset,
  WORKS_OFFSET_CAP,
} from '@/services/crossref/crossref-service.js';
import { formatDateParts, resolveWorkSummaryDate } from '@/services/crossref/date-parts.js';
import { normalizeMarkupText, normalizeText } from '@/services/crossref/markup-text.js';
import type { RawCrossrefFunder } from '@/services/crossref/types.js';
import {
  INVALID_CURSOR,
  INVALID_PARAMETER,
  UPSTREAM_ERROR_CONTRACT,
} from '@/services/crossref/upstream-errors.js';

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
        'The Funder Registry record\'s own work count for this ID: the works a crossref_search_works funder filter on the ID matches, less the grant records among them, and not counting the funder\'s registry descendants (descendantWorksCount adds those). That filter counts every grant DOI the funder registers and this count does not. To count without grants under other filters, call crossref_search_works with filter {"funder": "<id>"} and rows: 0, then subtract from totalResults the Grant count of facets {"type-name": "*"} or the totalResults of the same call with "type": "grant" added to the filter. Returned on a funder_doi lookup; name-query rows omit it.',
      ),
    descendantWorksCount: z
      .number()
      .optional()
      .describe(
        "The Funder Registry record's work count across this funder and its registry descendants, less grant records: the funded-works list's total (fundedWorksTotal, with include_works) minus the grant records that list counts. Returned on a funder_doi lookup; name-query rows omit it.",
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

const WorkSummarySchema = z
  .object({
    doi: z.string().describe('Work DOI'),
    title: z
      .string()
      .optional()
      .describe(
        "Work title. Absent on a grant record, which deposits none — crossref_get_work returns a grant's project titles.",
      ),
    type: z.string().optional().describe('Work type'),
    published: z
      .object({
        year: z.number().optional().describe('Year'),
        month: z.number().optional().describe('Month'),
      })
      .optional()
      .describe(
        'Publication date — the first of published, published-print, and published-online that names one. A component Crossref records as unknown is omitted, and so is every component below it.',
      ),
    isReferencedByCount: z.number().optional().describe('Incoming citation count'),
  })
  .describe('Work summary');

export const searchFundersTool = tool('crossref_search_funders', {
  title: 'Search Funders',
  description:
    'Finds funders registered in the Crossref Funder Registry by name or funder DOI. Provide funder_doi for an exact single-funder lookup — the full DOI ("10.13039/100000001"), the bare registry ID ("100000001"), or either behind a doi: or https://doi.org/ prefix — or query for name-based search. Name-query results page with offset — the nextOffset enrichment carries the value for the following page, up to offset + rows = 100000. Set include_works to true to also return a page of the most recent works funded by the matched funder; that list pages two ways, in two orders. works_offset is the simple one: newest published first, capped ten times lower at works_offset + rows = 10000. works_cursor has no ceiling and reaches the whole funded-works list, newest registered first — ordered by the date each DOI was registered with Crossref, since Crossref does not walk a publication-date sort by cursor: pass works_cursor="*" on the first call, then chain the nextWorksCursor token from each response. The two cannot be combined, and a cursor walk always starts at the most recently registered work — it cannot resume from an offset. This list also counts works funded by the funder\'s registry descendants, which a crossref_search_works filter on {"funder": "10.13039/<id>"} does not; a funder_doi lookup returns those descendants\' registry IDs as descendants, and the funder\'s own ID OR\'d with each of them in the funder filter ({"funder": "<id>,funder:<descendant>,…"}) counts the same scope with date, type, or other filters. Both it and that filter count the grant DOIs a funder registers as funded works. Returns funder name, registry ID, country, and alternate names, plus, on a funder_doi lookup, the Funder Registry\'s own work count for the ID and the same with its descendants (descendantWorksCount), both less grant records. The Funder Registry supersedes entries, and a deprecated one answers to the same names as its successor while carrying only a fraction of its works: such a record carries replacedBy with the superseding registry ID and the response carries a notice naming it. The replacement is never followed automatically — re-run with funder_doi set to that ID to get the current entry.',
  annotations: { readOnlyHint: true, openWorldHint: true },

  errors: [
    ...UPSTREAM_ERROR_CONTRACT,
    INVALID_CURSOR,
    INVALID_PARAMETER,
    {
      reason: 'funder_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'Funder DOI lookup returned 404 — funder is not in the Crossref Funder Registry.',
      recovery:
        'Verify the registry ID (100000001) or full funder DOI (10.13039/100000001) is correct, or use a name query instead.',
    },
    {
      reason: 'ambiguous_funder',
      code: JsonRpcErrorCode.ValidationError,
      when: 'include_works is true but the name query matched more than one funder, making the target ambiguous.',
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
      .describe('Funder name search query, e.g. "National Science Foundation" or "Wellcome Trust"'),
    funder_doi: z
      .union([
        z.literal(''),
        z
          .string()
          .regex(/^(?:(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:)?10\.13039\/)?\d+$/i, {
            message:
              'Funder DOI must be the bare registry ID ("100000001") or the full DOI "10.13039/" followed by digits ("10.13039/100000001"), optionally behind a doi: or https://doi.org/ prefix.',
          })
          .describe('Funder registry ID or funder DOI, e.g. "100000001"'),
      ])
      .optional()
      .describe(
        'Funder DOI for exact lookup — the full DOI "10.13039/100000001" (NSF) or the bare registry ID "100000001". Supersedes query when provided.',
      ),
    include_works: z
      .boolean()
      .default(false)
      .describe(
        'When true, also return a page of works funded by the matched funder. Requires an unambiguous funder — pass funder_doi when a name query matches more than one.',
      ),
    rows: pageSizeSchema(1, ROWS_CEILING, 10).describe(
      isClampLimitsEnabled()
        ? `Maximum funders to return for name queries, or works when include_works is true (1–${ROWS_CEILING} per call, default 10; a larger value returns ${ROWS_CEILING} and says so in notice); a funder_doi lookup without include_works returns its one funder and ignores rows.`
        : `Maximum funders to return for name queries, or works when include_works is true (1–${ROWS_CEILING}, default 10).`,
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
        'Zero-based offset into the funded-works list when include_works is true. Pass the nextWorksOffset value from the previous response to continue. Capped at works_offset + rows = 10000: a page that would pass it returns the works that fit and says so in notice, and a works_offset at or past it is refused; use works_cursor to read the whole list. Cannot be combined with works_cursor.',
      ),
    works_cursor: z
      .string()
      .optional()
      .describe(
        'Cursor token for deep paging of the funded-works list when include_works is true. Pass "*" to start the walk at the most recently registered work, then pass the nextWorksCursor value from each response. A walk runs by the date each DOI was registered with Crossref, newest first, not by publication date — Crossref does not walk a publication-date sort by cursor. Has no offset ceiling and cannot be combined with works_offset.',
      ),
  }),

  output: z.object({
    funders: z.array(FunderSchema).describe('Matching funder records'),
    fundedWorks: z
      .array(WorkSummarySchema)
      .optional()
      .describe(
        'Page of works funded by the matched funder, newest first — by publication date on an offset page, by Crossref registration date on a works_cursor page. Only present when include_works is true.',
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
        'Total of the matched funder\'s funded-works list when include_works is true: works funded by it or its registry descendants, grant records included — every grant DOI the funder and its descendants register counts as a funded work. A funder_doi lookup\'s descendantWorksCount is this total less those grant records. To count that scope without grants under other filters, OR the funder\'s ID with its descendants in a crossref_search_works funder filter with rows: 0, then subtract from totalResults the Grant count of facets {"type-name": "*"} or the totalResults of the same call with "type": "grant" added to the filter.',
      ),
    nextWorksOffset: z
      .number()
      .optional()
      .describe(
        'Value to pass as works_offset on the next call for the following page of funded works. Absent when this page ends the works list, reaches the 10000-record offset ceiling, or was requested with works_cursor.',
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
        isClampLimitsEnabled()
          ? `Guidance on a page that needs a caveat: a query nothing matched, an offset or works_offset past the end of a list that did match, a rows value above the ${ROWS_CEILING} per-call cap (naming the rows requested and applied), a page whose offset + rows would pass one of the route offset ceilings, cut to the rows that fit (naming the rows requested and applied), a page that reaches one of those ceilings with records still unretrieved (naming the route to them), a returned funder that the Funder Registry has deprecated in favor of another entry, a funded-works row of type grant, which carries no title (naming crossref_get_work as the call that returns it), or a query or funder_doi supplied blank with nothing else to search by, so the page lists every funder unfiltered. Absent otherwise. A page needing more than one caveat carries them all in this one string.`
          : 'Guidance on a page that needs a caveat: a query nothing matched, an offset or works_offset past the end of a list that did match, a page whose offset + rows would pass one of the route offset ceilings, cut to the rows that fit (naming the rows requested and applied), a page that reaches one of those ceilings with records still unretrieved (naming the route to them), a returned funder that the Funder Registry has deprecated in favor of another entry, a funded-works row of type grant, which carries no title (naming crossref_get_work as the call that returns it), or a query or funder_doi supplied blank with nothing else to search by, so the page lists every funder unfiltered. Absent otherwise. A page needing more than one caveat carries them all in this one string.',
      ),
  },

  async handler(input, ctx) {
    /**
     * A blank `query` or `funder_doi` is read as omitted — form-based clients send `""` for a
     * field nobody filled in. Normalized once, here, so every guard below reads the value the
     * request will carry: a blank `funder_doi` must not skip the name-search offset ceiling or
     * stand in as the works-list ID.
     */
    const query = nonBlank(input.query);
    const funderDoi = nonBlank(input.funder_doi);
    const onlyBlankTerms =
      query === undefined &&
      funderDoi === undefined &&
      (isBlank(input.query) || isBlank(input.funder_doi));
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
     * A blank string is not a cursor. Form-based clients send `""` for an optional field the
     * user never filled in, and taking that as a cursor picks the cursor path with nothing to
     * send upstream: the request carries neither selector, Crossref answers page one with no
     * `next-cursor`, and the response then withholds every continuation field — which this
     * tool documents as meaning the list is exhausted. Normalized to absent so a blank falls
     * back to offset paging instead of truncating the list to its first page.
     */
    const worksCursor = input.works_cursor?.trim() || undefined;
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

    ctx.log.info('Searching funders', { query, funderDoi, offset: input.offset });
    const svc = getCrossrefService();

    const funderOpts: FundersSearchOptions = {
      rows: listWindow.rows,
      offset: input.offset,
      ...(query !== undefined && { query }),
      ...(funderDoi !== undefined && { funderDoi }),
    };

    let fundersResult: ListSearchResult<RawCrossrefFunder>;
    try {
      fundersResult = await svc.searchFunders(funderOpts, ctx);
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
    const funders = rawFunders.map((f) => ({
      ...(f.id !== undefined && { id: f.id }),
      ...(f.name !== undefined && { name: normalizeText(f.name) }),
      ...(f['alt-names']?.length && { altNames: f['alt-names'].map(normalizeText) }),
      ...(f.location !== undefined && { country: normalizeText(f.location) }),
      ...(f.uri !== undefined && { uri: f.uri }),
      ...(f['work-count'] !== undefined && { worksCount: f['work-count'] }),
      ...(f['descendant-work-count'] !== undefined && {
        descendantWorksCount: f['descendant-work-count'],
      }),
      ...(f['replaced-by']?.length && { replacedBy: f['replaced-by'] }),
      ...(f.replaces?.length && { replaces: f.replaces }),
      ...(funderDoi !== undefined && f.descendants?.length && { descendants: f.descendants }),
    }));

    const listEnrichment = {
      funderCount: funders.length,
      fundersTotal,
      ...(listContinuation.kind === 'next' && { nextOffset: listContinuation.offset }),
    };

    /**
     * `notice` is last-wins, and a page can need more than one caveat at once — a deprecated
     * match on a page that also stops at an offset ceiling, or a grant row on the last works page
     * offset paging reaches. Collected and emitted as a single string so neither silently
     * overwrites the other.
     */
    const notices: string[] = [];
    const flushNotices = () => {
      if (notices.length > 0) ctx.enrich.notice(notices.join(' '));
    };

    if (onlyBlankTerms) {
      notices.push(
        `Every search term supplied was blank, so none was sent — this page is an unfiltered listing of every funder in the Funder Registry (${fundersTotal} records), not a match. Supply a non-blank query or funder_doi to search.`,
      );
    }
    const deprecation = deprecationNotice(funders);
    if (deprecation) notices.push(deprecation);
    /**
     * A missing nextOffset at the ceiling would be indistinguishable from the end of the list,
     * so a page that reaches it says so — in the cut sentence when the window cut this page,
     * otherwise on its own.
     */
    let clampDisclosed = false;
    const listRoute = `Narrow the query to bring the rest into reach.`;
    if (listWindow.cut) {
      if (rowsClamp.notice) clampDisclosed = true;
      notices.push(
        listContinuation.kind === 'ceiling'
          ? `${listWindow.cut} — the last funder page reachable by offset, and ${fundersTotal} funders matched. ${listRoute}`
          : `${listWindow.cut}.`,
      );
    } else if (listContinuation.kind === 'ceiling') {
      notices.push(
        `This is the last funder page reachable by offset — Crossref caps offset + rows at ${NAME_SEARCH_OFFSET_CAP} on funder search and ${fundersTotal} funders matched. ${listRoute}`,
      );
    }

    if (!input.include_works || funders.length === 0) {
      ctx.enrich(listEnrichment);
      if (rowsClamp.notice && !clampDisclosed) notices.push(rowsClamp.notice);
      // An empty page has two causes a caller reading only content[] cannot otherwise tell
      // apart: nothing matched, or the offset ran off the end of a list that did match.
      if (funders.length === 0) {
        notices.push(
          fundersTotal > 0
            ? `Offset ${input.offset} is past the end of this result list — ${fundersTotal} ${fundersTotal === 1 ? 'funder' : 'funders'} matched. Request an offset below ${fundersTotal}.`
            : 'No funders matched the query. Try a name-based query or verify the funder DOI is a registry ID like "100000001" or "10.13039/100000001".',
        );
      }
      flushNotices();
      return { funders };
    }

    // A name query can match several funders. Reject rather than resolve one silently — funded
    // works carry no funder attribution of their own, so a caller reading the response would
    // have no way to tell which funder they belong to. The test is the upstream match count,
    // not this page's length: a page holding one of many matches (rows=1, or the tail of a
    // list) identifies no funder the caller chose. Each candidate's registry ID is named in
    // both the message and the error data so re-running needs no probe call.
    if (!funderDoi && fundersTotal > 1) {
      const candidates = rawFunders.map((f, i) => ({
        name: funders[i]?.name ?? '(unnamed)',
        ...(f.id !== undefined && { id: f.id }),
      }));
      const listed = candidates.map((c) => `"${c.name}" (${c.id ?? 'no registry ID'})`).join(', ');
      // The candidate list is one page of the matches; saying "matched N" with N as the page
      // length would understate the choice and hide that the wanted funder may not be listed.
      const partial = candidates.length < fundersTotal;
      throw ctx.fail(
        'ambiguous_funder',
        `include_works requires an unambiguous funder. The query matched ${fundersTotal} funders` +
          `${partial ? `; this page lists ${candidates.length}` : ''}: ${listed}. ` +
          `Re-run with funder_doi set to one of those registry IDs` +
          `${partial ? ', or narrow the query if the funder you want is not among them,' : ''} to fetch its funded works.`,
        { candidates, matchedTotal: fundersTotal },
      );
    }

    const firstFunder = rawFunders[0];
    const funderId = firstFunder?.id ?? funderDoi;
    if (!funderId) {
      ctx.enrich(listEnrichment);
      if (rowsClamp.notice && !clampDisclosed) notices.push(rowsClamp.notice);
      flushNotices();
      return { funders };
    }

    const worksResult = await svc.getFunderWorks(
      funderId,
      worksCursor !== undefined
        ? { rows: worksWindow.rows, cursor: worksCursor }
        : { rows: worksWindow.rows, offset: input.works_offset },
      ctx,
    );
    const fundedWorks = worksResult.items.map((raw) => {
      const published = resolveWorkSummaryDate(raw);
      return {
        doi: raw.DOI,
        ...(raw.title?.[0] !== undefined && { title: normalizeMarkupText(raw.title[0]) }),
        ...(raw.type != null && { type: raw.type }),
        ...(published !== undefined && {
          published: { year: published.year, month: published.month },
        }),
        ...(raw['is-referenced-by-count'] !== undefined && {
          isReferencedByCount: raw['is-referenced-by-count'],
        }),
      };
    });

    if (worksCursor !== undefined) {
      const restart = cursorNotice(worksCursor);
      if (restart) notices.push(restart);
      if (rowsClamp.notice && !clampDisclosed) notices.push(rowsClamp.notice);
      // A cursor walk has no offset ceiling and no offset position, so neither
      // nextWorksOffset nor the ceiling notice applies. Any token an empty page carries is
      // withheld — Crossref's last partial page still carries one, and a token has come back
      // on the empty page past it before — so "no continuation field means the list is
      // exhausted" holds on the cursor path whatever upstream sends there.
      ctx.enrich({
        ...listEnrichment,
        fundedWorksTotal: worksResult.totalResults,
        ...(fundedWorks.length > 0 &&
          worksResult.nextCursor !== undefined && { nextWorksCursor: worksResult.nextCursor }),
      });
    } else {
      const worksContinuation = nextPageOffset({
        offset: input.works_offset,
        returned: fundedWorks.length,
        total: worksResult.totalResults,
        cap: WORKS_OFFSET_CAP,
      });

      ctx.enrich({
        ...listEnrichment,
        fundedWorksTotal: worksResult.totalResults,
        ...(worksContinuation.kind === 'next' && { nextWorksOffset: worksContinuation.offset }),
      });
      const worksRoute = `Re-run with works_cursor="*" and chain nextWorksCursor to read the whole list; the walk restarts at the most recently registered work and runs by registration date, not publication date.`;
      if (worksWindow.cut) {
        if (rowsClamp.notice) clampDisclosed = true;
        notices.push(
          worksContinuation.kind === 'ceiling'
            ? `${worksWindow.cut} — the last works page reachable by works_offset, and ${worksResult.totalResults} works exist. ${worksRoute}`
            : `${worksWindow.cut}.`,
        );
      } else if (rowsClamp.notice && !clampDisclosed) {
        notices.push(rowsClamp.notice);
      }
      const overshoot = worksOffsetOvershoot(
        input.works_offset,
        fundedWorks.length,
        worksResult.totalResults,
      );
      if (overshoot) {
        notices.push(overshoot);
      } else if (!worksWindow.cut && worksContinuation.kind === 'ceiling') {
        notices.push(
          `This is the last works page reachable by works_offset — Crossref caps works_offset + rows at ${WORKS_OFFSET_CAP} on a funded-works list and ${worksResult.totalResults} works exist. ${worksRoute}`,
        );
      }
    }
    // WORKS_LIST_SELECT always selects `type` and `title`, so an untitled grant row is one that
    // deposited no title, not one whose title went unrequested.
    if (hasUntitledGrant(fundedWorks)) notices.push(GRANT_TITLE_NOTICE);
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

    if (result.fundedWorks?.length) {
      lines.push(`### Funded works`);
      for (const w of result.fundedWorks) {
        const date = w.published?.year !== undefined ? ` (${formatDateParts(w.published)})` : '';
        const cited =
          w.isReferencedByCount !== undefined ? ` | Cited: ${w.isReferencedByCount}` : '';
        lines.push(`- **${w.title ? mdText(w.title) : w.doi}**${date}${cited}`);
        lines.push(`  DOI: ${w.doi}${w.type ? ` | Type: ${w.type}` : ''}`);
      }
    }

    return [{ type: 'text', text: lines.join('\n') }];
  },
});

// --- Helpers ---

/**
 * Notice text for an empty funded-works page that a `works_offset` ran off the end of, or
 * undefined when the offset did not cause the empty page. The funder record still renders on
 * such a page, so without this an overshoot reads as a funder with no funded works;
 * `fundedWorksTotal` alone does not say the offset was the problem.
 */
function worksOffsetOvershoot(offset: number, returned: number, total: number): string | undefined {
  if (returned > 0 || offset === 0 || offset < total) return;
  const funded =
    total === 0
      ? 'no works in Crossref are registered against this funder'
      : `${total} ${total === 1 ? 'work is' : 'works are'} registered against this funder. Request a works_offset below ${total}`;
  return `works_offset ${offset} is past the end of this funded-works list — ${funded}.`;
}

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
