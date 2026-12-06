/**
 * @fileoverview crossref_search_journals — finds Crossref journal records by ISSN or title query,
 * optionally returning a page of the matched journal's most recent works. The journal list and the
 * works list page independently, and their upstream offset ceilings differ by an order of magnitude.
 * The works list also pages by cursor, which has no ceiling and runs newest-registered first
 * rather than newest-published first, since Crossref will not walk a publication-date sort by
 * cursor. The works list covers every ISSN the matched record lists, whichever one the caller
 * passed, and is addressable by ISSN alone, so a matched journal with no well-formed ISSN
 * registered has its works lookup skipped and says so rather than returning an absence that reads
 * as a journal with no works. A blank `query` or `issn` is read as omitted, and a page with no journal
 * renders nothing of its own, so the notice naming why leads `content[]`.
 * @module mcp-server/tools/definitions/search-journals.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { isBlank, nonBlank } from '@/mcp-server/tools/blank-input.js';
import { cursorNotice } from '@/mcp-server/tools/cursor-notice.js';
import { mdText, mdTextInHeading } from '@/mcp-server/tools/markdown-text.js';
import {
  CoverageEntrySchema,
  coverageLines,
  normalizeCoverage,
} from '@/mcp-server/tools/metadata-coverage.js';
import {
  type ClampedPageSize,
  clampPageSize,
  fitWindow,
  isClampLimitsEnabled,
  pageSizeSchema,
  ROWS_CEILING,
} from '@/mcp-server/tools/page-size.js';
import {
  getCrossrefService,
  type JournalsSearchOptions,
  type ListSearchResult,
  NAME_SEARCH_OFFSET_CAP,
  nextPageOffset,
  readableIssns,
  WORKS_OFFSET_CAP,
} from '@/services/crossref/crossref-service.js';
import { formatDateParts, resolveWorkSummaryDate } from '@/services/crossref/date-parts.js';
import { normalizeMarkupText, normalizeText } from '@/services/crossref/markup-text.js';
import type { RawCrossrefJournal } from '@/services/crossref/types.js';
import {
  INVALID_CURSOR,
  INVALID_PARAMETER,
  UPSTREAM_ERROR_CONTRACT,
} from '@/services/crossref/upstream-errors.js';

const JournalSchema = z
  .object({
    title: z.string().optional().describe('Journal title'),
    issnL: z
      .string()
      .optional()
      .describe(
        'Linking ISSN (ISSN-L). Crossref journal records do not carry one, so this is normally absent; issnTypes says which ISSN is print and which electronic.',
      ),
    issn: z.array(z.string()).optional().describe('All ISSN variants for this journal'),
    issnTypes: z
      .array(
        z
          .object({
            value: z.string().describe('ISSN'),
            type: z
              .string()
              .optional()
              .describe(
                'ISSN form, e.g. "print" or "electronic". Absent when Crossref records no form for this ISSN.',
              ),
          })
          .describe('One ISSN and its form'),
      )
      .optional()
      .describe('Each ISSN with its form — print or electronic'),
    publisher: z.string().optional().describe('Publisher name'),
    subjects: z
      .array(z.object({ name: z.string().describe('Subject area name') }).describe('Subject'))
      .optional()
      .describe('Subject classifications'),
    totalDois: z.number().optional().describe('Total registered DOIs in this journal'),
    currentDois: z
      .number()
      .optional()
      .describe('DOIs issued in the current window — this year and the two before it'),
    backfileDois: z.number().optional().describe('DOIs issued before the current window'),
    coverage: z
      .array(CoverageEntrySchema)
      .optional()
      .describe(
        'Per-category metadata deposit coverage for this journal — each a 0–1 fraction split into current and backfile DOIs. Signals how completely the journal deposits abstracts, references, ORCIDs, funders, licenses, and similar metadata. A window with no DOIs reports every fraction as 0, so read each fraction beside currentDois and backfileDois.',
      ),
    doisByYear: z
      .array(
        z
          .object({
            year: z.number().describe('Issued year'),
            count: z.number().describe('DOIs issued that year'),
          })
          .describe('DOI count for one issued year'),
      )
      .optional()
      .describe(
        'Registered DOIs per issued year, ascending by year; a year with no DOIs has no entry. Returned on an issn lookup only — title-query results omit it.',
      ),
  })
  .describe('Journal record');

/**
 * The one ISSN an ambiguity candidate is named by. One is enough: the works list of the record
 * a re-run with it resolves covers every ISSN that record lists.
 */
function journalIssn(j: RawCrossrefJournal): string | undefined {
  return j['ISSN-L'] ?? j.ISSN?.[0];
}

/**
 * Notice text for an empty works page that a `works_offset` ran off the end of, or undefined when
 * the offset did not cause the empty page. The journal record still renders on such a page, so
 * without this an overshoot reads as a journal with no works; `worksTotal` alone does not say
 * the offset was the problem.
 */
function worksOffsetOvershoot(offset: number, returned: number, total: number): string | undefined {
  if (returned > 0 || offset === 0 || offset < total) return;
  const registered =
    total === 0
      ? 'it has no works registered in Crossref'
      : `${total} ${total === 1 ? 'work is' : 'works are'} registered to it. Request a works_offset below ${total}`;
  return `works_offset ${offset} is past the end of this journal's works list — ${registered}.`;
}

const WorkSummarySchema = z
  .object({
    doi: z.string().describe('Work DOI'),
    title: z.string().optional().describe('Work title'),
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

export const searchJournalsTool = tool('crossref_search_journals', {
  title: 'Search Journals',
  description:
    'Finds Crossref journal records by ISSN or title query. Provide issn for an exact single-journal lookup, or query for title-based search returning up to rows results. Title-query results page with offset — the nextOffset enrichment carries the value for the following page, up to offset + rows = 100000. Set include_works to true to also return a page of the matched journal\'s most recent works — the works deposited under any of its ISSNs, whichever one you passed; that list pages two ways, in two orders. works_offset is the simple one: newest published first, capped ten times lower at works_offset + rows = 10000. works_cursor has no ceiling and reaches the whole works list, newest registered first — ordered by the date each DOI was registered with Crossref, since Crossref does not walk a publication-date sort by cursor: pass works_cursor="*" on the first call, then chain the nextWorksCursor token from each response. The two cannot be combined, and a cursor walk always starts at the most recently registered work — it cannot resume from an offset. Returns journal metadata: title, publisher, ISSNs with their print or electronic form, subject areas, DOI counts (total, current, backfile), and per-category metadata deposit coverage — how completely the journal deposits abstracts, references, ORCIDs, funders, licenses, and similar metadata. An issn lookup also returns DOI counts by issued year.',
  annotations: { readOnlyHint: true, openWorldHint: true },

  errors: [
    ...UPSTREAM_ERROR_CONTRACT,
    INVALID_CURSOR,
    INVALID_PARAMETER,
    {
      reason: 'issn_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'ISSN lookup returned 404 — ISSN is not registered in Crossref.',
      recovery:
        'Verify the ISSN format (xxxx-xxxx) and check that the journal is registered in Crossref, or use a title query instead.',
    },
    {
      reason: 'ambiguous_journal',
      code: JsonRpcErrorCode.ValidationError,
      when: 'include_works is true but the title query matched more than one journal, making the target ambiguous.',
      recovery:
        'Re-run with issn set to one of the ISSNs listed in the error message and in the candidates field of the error data, or narrow the query when the journal you want is not among them.',
    },
    {
      reason: 'offset_too_large',
      code: JsonRpcErrorCode.ValidationError,
      when: 'offset is at or past the 100000-record ceiling Crossref puts on offset + rows on journal title search, so no journal page starts there.',
      recovery:
        'Narrow the title query so the journals you want fall within the first 100000 matches.',
    },
    {
      reason: 'works_offset_too_large',
      code: JsonRpcErrorCode.ValidationError,
      when: 'works_offset is at or past the 10000-record ceiling Crossref puts on works_offset + rows on a journal works list, so no works page starts there.',
      recovery:
        'Restart the works list with works_cursor="*" and chain the nextWorksCursor token from each response — cursor paging has no offset ceiling and reaches the whole list.',
    },
    {
      reason: 'works_cursor_offset_conflict',
      code: JsonRpcErrorCode.ValidationError,
      when: 'include_works is true and works_cursor was supplied alongside a works_offset above zero.',
      recovery:
        'Page the works list one way or the other. Keep works_cursor and drop works_offset to walk the whole list, or drop works_cursor to stay on offset paging.',
    },
  ],

  input: z.object({
    query: z
      .string()
      .optional()
      .describe(
        'Journal title search query, e.g. "Nature" or "Journal of Machine Learning Research"',
      ),
    issn: z
      .union([
        z.literal(''),
        z
          .string()
          .regex(/^\d{4}-?\d{3}[\dX]$/i, {
            message: 'ISSN must be 8 digits in the format xxxx-xxxx or xxxxxxxx, e.g. "1234-5678".',
          })
          .describe('ISSN, e.g. "1234-5678"'),
      ])
      .optional()
      .describe(
        'ISSN for exact single-journal lookup (print or electronic, with or without hyphen). Example: "1234-5678".',
      ),
    include_works: z
      .boolean()
      .default(false)
      .describe(
        "When true, also return a page of the journal's most recent works — newest published first on an offset page, newest registered first on a works_cursor walk. Requires an unambiguous journal — pass issn when a title query matches more than one. A journal with no well-formed ISSN registered has no addressable works list; the works lookup is then skipped and the notice enrichment says so.",
      ),
    rows: pageSizeSchema(1, ROWS_CEILING, 10).describe(
      isClampLimitsEnabled()
        ? `Maximum number of journals to return for a title query, or of works when include_works is true (1–${ROWS_CEILING} per call, default 10; a larger value returns ${ROWS_CEILING} and says so in notice); an issn lookup without include_works returns its one journal and ignores rows. nextOffset and nextWorksOffset continue after the records returned.`
        : `Maximum number of journals to return for a title query, or of works when include_works is true (1–${ROWS_CEILING}, default 10); an issn lookup returns its one journal. nextOffset and nextWorksOffset continue after the records returned.`,
    ),
    offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe(
        'Zero-based offset into the title-query journal list. Pass the nextOffset value from the previous response to continue. Capped at offset + rows = 100000: a page that would pass it returns the journals that fit and says so in notice, and an offset at or past it is refused. Ignored when issn is set, which resolves exactly one record.',
      ),
    works_offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe(
        'Zero-based offset into the journal works list when include_works is true. Pass the nextWorksOffset value from the previous response to continue. Capped at works_offset + rows = 10000: a page that would pass it returns the works that fit and says so in notice, and a works_offset at or past it is refused; use works_cursor to read the whole list. Cannot be combined with works_cursor.',
      ),
    works_cursor: z
      .string()
      .optional()
      .describe(
        'Cursor token for deep paging of the journal works list when include_works is true. Pass "*" to start the walk at the most recently registered work, then pass the nextWorksCursor value from each response. A walk runs by the date each DOI was registered with Crossref, newest first, not by publication date — Crossref does not walk a publication-date sort by cursor. Has no offset ceiling and cannot be combined with works_offset.',
      ),
  }),

  output: z.object({
    journals: z.array(JournalSchema).describe('Matching journal records'),
    recentWorks: z
      .array(WorkSummarySchema)
      .optional()
      .describe(
        'Page of works from the matched journal, newest first — by publication date on an offset page, by Crossref registration date on a works_cursor page. Requires include_works, and absent even then when the matched journal has no well-formed registered ISSN — the works list is addressable by ISSN alone, and the notice enrichment says so.',
      ),
  }),

  enrichment: {
    journalCount: z.number().describe('Number of journal records returned in this page'),
    journalsTotal: z.number().describe('Total journal records matching the query in Crossref'),
    nextOffset: z
      .number()
      .optional()
      .describe(
        'Value to pass as offset on the next call for the following page of journals. Absent when this page ends the matches or reaches the 100000-record offset ceiling.',
      ),
    worksTotal: z
      .number()
      .optional()
      .describe(
        "Total works deposited under any of the journal's ISSNs, when include_works is true",
      ),
    nextWorksOffset: z
      .number()
      .optional()
      .describe(
        'Value to pass as works_offset on the next call for the following page of works. Absent when this page ends the works list, reaches the 10000-record offset ceiling, or was requested with works_cursor.',
      ),
    nextWorksCursor: z
      .string()
      .optional()
      .describe(
        'Value to pass as works_cursor on the next call for the following page of works. Present only on a page requested with works_cursor, and absent once the walk reaches the end of the works list.',
      ),
    notice: z
      .string()
      .optional()
      .describe(
        isClampLimitsEnabled()
          ? `Guidance on a page that needs a caveat: a query nothing matched, an offset or works_offset past the end of a list that did match, a rows value above the ${ROWS_CEILING} per-call cap (naming the rows requested and applied), a page whose offset + rows would pass one of the route offset ceilings, cut to the rows that fit (naming the rows requested and applied), a page that reaches one of those ceilings with records still unretrieved (naming the route to them), an include_works request that was skipped because the matched journal has no well-formed registered ISSN to address its works list by, or a query or issn supplied blank with nothing else to search by, so the page lists every journal unfiltered. Absent otherwise. A page needing more than one caveat carries them all in this one string.`
          : 'Guidance on a page that needs a caveat: a query nothing matched, an offset or works_offset past the end of a list that did match, a page whose offset + rows would pass one of the route offset ceilings, cut to the rows that fit (naming the rows requested and applied), a page that reaches one of those ceilings with records still unretrieved (naming the route to them), an include_works request that was skipped because the matched journal has no well-formed registered ISSN to address its works list by, or a query or issn supplied blank with nothing else to search by, so the page lists every journal unfiltered. Absent otherwise. A page needing more than one caveat carries them all in this one string.',
      ),
  },

  async handler(input, ctx) {
    /**
     * A blank `query` or `issn` is read as omitted — form-based clients send `""` for a field
     * nobody filled in. Normalized once, here, so every guard below reads the value the
     * request will carry: a blank `issn` must not skip the title-search offset ceiling, and a
     * blank `query` beside a real `issn` must not read as a second criterion.
     */
    const query = nonBlank(input.query);
    const issn = nonBlank(input.issn);
    const onlyBlankTerms =
      query === undefined && issn === undefined && (isBlank(input.query) || isBlank(input.issn));
    /**
     * Both ceilings are on offset + rows, so an offset below one still reaches the records up to
     * it with a smaller page — the one reading such a request has, applied rather than refused.
     * Only an offset at or past a ceiling, where no row fits, is refused. Guards run before
     * clamping so refused requests record no clamp. `rows` is shared by the two lists, capped at
     * `ROWS_CEILING` when either list reads it, and ignored on a single-record `issn` lookup
     * without `include_works`.
     */
    if (!issn && input.offset >= NAME_SEARCH_OFFSET_CAP) {
      throw ctx.fail(
        'offset_too_large',
        `offset ${input.offset} is at or past the ${NAME_SEARCH_OFFSET_CAP}-record ceiling Crossref puts on offset + rows on journal title search, so no journal page starts there.`,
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
        `works_cursor and works_offset ${input.works_offset} cannot be combined — Crossref rejects the pair, and the journal works list pages one way or the other.`,
        { worksOffset: input.works_offset },
      );
    }
    // Unconditional: the guard above leaves works_offset at 0 whenever a cursor is present, and
    // a page at 0 fits the window for every rows after the cap is applied.
    if (input.include_works && input.works_offset >= WORKS_OFFSET_CAP) {
      throw ctx.fail(
        'works_offset_too_large',
        `works_offset ${input.works_offset} is at or past the ${WORKS_OFFSET_CAP}-record ceiling Crossref puts on works_offset + rows on a journal works list, so no works page starts there.`,
        { worksOffset: input.works_offset, cap: WORKS_OFFSET_CAP },
      );
    }
    const usesRows = !issn || input.include_works;
    const rowsClamp: ClampedPageSize = usesRows
      ? clampPageSize('rows', input.rows, ROWS_CEILING, {
          tool: 'crossref_search_journals',
          log: ctx.log,
        })
      : { value: input.rows };
    const listWindow = issn
      ? { rows: rowsClamp.value }
      : fitWindow(
          'offset',
          input.offset,
          NAME_SEARCH_OFFSET_CAP,
          `${NAME_SEARCH_OFFSET_CAP} ceiling Crossref puts on offset + rows on journal title search`,
          input.rows,
          rowsClamp,
        );
    // Without include_works, works_offset is never sent and has no window.
    const worksWindow = input.include_works
      ? fitWindow(
          'works_offset',
          input.works_offset,
          WORKS_OFFSET_CAP,
          `${WORKS_OFFSET_CAP} ceiling Crossref puts on works_offset + rows on a journal works list`,
          input.rows,
          rowsClamp,
        )
      : { rows: rowsClamp.value };

    ctx.log.info('Searching journals', { query, issn, offset: input.offset });
    const svc = getCrossrefService();

    const journalOpts: JournalsSearchOptions = {
      rows: listWindow.rows,
      offset: input.offset,
      ...(query !== undefined && { query }),
      ...(issn !== undefined && { issn }),
    };

    let journalsResult: ListSearchResult<RawCrossrefJournal>;
    try {
      journalsResult = await svc.searchJournals(journalOpts, ctx);
    } catch (err) {
      if (issn && err instanceof McpError && err.code === -32001) {
        throw ctx.fail('issn_not_found', `No journal found for ISSN: ${issn}`, { issn });
      }
      throw err;
    }

    const rawJournals = journalsResult.items;
    const journalsTotal = journalsResult.totalResults;
    const listContinuation = nextPageOffset({
      offset: input.offset,
      returned: rawJournals.length,
      total: journalsTotal,
      cap: NAME_SEARCH_OFFSET_CAP,
    });

    /**
     * `doisByYear` rides the single-record lookup only. A breakdown runs to one entry per year
     * of a journal's history (209 for a title registered since 1665), and on a 95-journal list
     * page the breakdowns together would outweigh every other field returned.
     */
    const journals = rawJournals.map((j) => {
      const coverage = normalizeCoverage(j.coverage);
      const byYear = issn !== undefined ? j.breakdowns?.['dois-by-issued-year'] : undefined;
      return {
        ...(j.title !== undefined && { title: normalizeText(j.title) }),
        ...(j['ISSN-L'] != null && { issnL: j['ISSN-L'] }),
        ...(j.ISSN?.length && { issn: j.ISSN }),
        ...(j['issn-type']?.length && {
          issnTypes: j['issn-type'].map((t) => ({
            value: t.value,
            ...(t.type != null && { type: t.type }),
          })),
        }),
        ...(j.publisher !== undefined && { publisher: normalizeText(j.publisher) }),
        ...(j.subjects?.length && {
          subjects: j.subjects.map((s) => ({ name: normalizeText(s.name) })),
        }),
        ...(j.counts?.['total-dois'] !== undefined && { totalDois: j.counts['total-dois'] }),
        ...(j.counts?.['current-dois'] !== undefined && { currentDois: j.counts['current-dois'] }),
        ...(j.counts?.['backfile-dois'] !== undefined && {
          backfileDois: j.counts['backfile-dois'],
        }),
        ...(coverage?.length && { coverage }),
        ...(byYear?.length && {
          doisByYear: byYear
            .map(([year, count]) => ({ year, count }))
            .sort((a, b) => a.year - b.year),
        }),
      };
    });

    const listEnrichment = {
      journalCount: journals.length,
      journalsTotal,
      ...(listContinuation.kind === 'next' && { nextOffset: listContinuation.offset }),
    };

    /**
     * `notice` is last-wins, and a page can need more than one caveat at once — an unfiltered
     * listing that also stops at the offset ceiling. Collected and emitted as a single string
     * so neither silently overwrites the other.
     */
    const notices: string[] = [];
    const flushNotices = () => {
      if (notices.length > 0) ctx.enrich.notice(notices.join(' '));
    };
    if (onlyBlankTerms) {
      notices.push(
        `Every search term supplied was blank, so none was sent — this page is an unfiltered listing of every journal in Crossref (${journalsTotal} records), not a match. Supply a non-blank query or issn to search.`,
      );
    }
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
          ? `${listWindow.cut} — the last journal page reachable by offset, and ${journalsTotal} journals matched. ${listRoute}`
          : `${listWindow.cut}.`,
      );
    } else if (listContinuation.kind === 'ceiling') {
      notices.push(
        `This is the last journal page reachable by offset — Crossref caps offset + rows at ${NAME_SEARCH_OFFSET_CAP} on journal search and ${journalsTotal} journals matched. ${listRoute}`,
      );
    }

    if (!input.include_works || journals.length === 0) {
      ctx.enrich(listEnrichment);
      if (rowsClamp.notice && !clampDisclosed) notices.push(rowsClamp.notice);
      // An empty page has two causes a caller reading only content[] cannot otherwise tell
      // apart: nothing matched, or the offset ran off the end of a list that did match.
      if (journals.length === 0) {
        notices.push(
          journalsTotal > 0
            ? `Offset ${input.offset} is past the end of this result list — ${journalsTotal} ${journalsTotal === 1 ? 'journal' : 'journals'} matched. Request an offset below ${journalsTotal}.`
            : 'No journals matched the query. Try a shorter title or check the ISSN format (xxxx-xxxx).',
        );
      }
      flushNotices();
      return { journals };
    }

    // When include_works is requested without an ISSN, multiple journals may match.
    // Require an unambiguous ISSN to avoid silently fetching works from the wrong journal.
    // The test is the upstream match count, not this page's length: a page holding one of many
    // matches (rows=1, or the tail of a list) identifies no journal the caller chose.
    // Each candidate's ISSN is named in both the message and the error data, so a client
    // reading only content[] has the identifier it needs to re-run without a probe call.
    if (!issn && journalsTotal > 1) {
      const candidates = rawJournals.map((j, i) => {
        const issn = journalIssn(j);
        return {
          title: journals[i]?.title ?? '(untitled)',
          ...(issn !== undefined && { issn }),
        };
      });
      const listed = candidates
        .map((c) => `"${c.title}" (${c.issn ?? 'no ISSN registered'})`)
        .join(', ');
      // The candidate list is one page of the matches; saying "matched N" with N as the page
      // length would understate the choice and hide that the wanted journal may not be listed.
      const partial = candidates.length < journalsTotal;
      throw ctx.fail(
        'ambiguous_journal',
        `include_works requires an unambiguous journal. The query matched ${journalsTotal} journals` +
          `${partial ? `; this page lists ${candidates.length}` : ''}: ${listed}. ` +
          `Re-run with issn set to one of those ISSNs` +
          `${partial ? ', or narrow the query if the journal you want is not among them,' : ''} to fetch its works.`,
        { candidates, matchedTotal: journalsTotal },
      );
    }

    /**
     * Every ISSN the matched record lists, not just the one the caller passed: a journal's works
     * are split across its ISSNs, so the list reads them all in one request. Only the ones
     * Crossref can read count — an entry with no ISSN in it filters nothing — so this is the
     * service's own rule, and a record whose every entry fails it has no works list to address.
     */
    const worksIssns = readableIssns(rawJournals[0]?.ISSN ?? []);
    if (worksIssns.length === 0) {
      ctx.enrich(listEnrichment);
      if (rowsClamp.notice && !clampDisclosed) notices.push(rowsClamp.notice);
      // The works list is addressed by ISSN and nothing else, so a journal with none
      // registered has no works list to request. Saying so is what separates "the lookup
      // never ran" from "this journal has no works" — an omitted recentWorks reads as the
      // second, and totalDois is the journal's own DOI count rather than an answer about
      // the works call. There is no fallback identifier to retry with.
      notices.push(
        `include_works was requested but skipped: "${journals[0]?.title ?? '(untitled)'}" has no well-formed ISSN registered in Crossref, and the journal works list can only be addressed by ISSN. No works were looked up — this is not a statement that the journal has none. There is no alternative identifier to retry with; use crossref_search_works with queryContainerTitle set to the journal title to find its works instead.`,
      );
      flushNotices();
      return { journals };
    }

    const worksResult = await svc.getJournalWorks(
      worksIssns,
      worksCursor !== undefined
        ? { rows: worksWindow.rows, cursor: worksCursor }
        : { rows: worksWindow.rows, offset: input.works_offset },
      ctx,
    );
    const recentWorks = worksResult.items.map((raw) => {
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
        worksTotal: worksResult.totalResults,
        ...(recentWorks.length > 0 &&
          worksResult.nextCursor !== undefined && { nextWorksCursor: worksResult.nextCursor }),
      });
    } else {
      const worksContinuation = nextPageOffset({
        offset: input.works_offset,
        returned: recentWorks.length,
        total: worksResult.totalResults,
        cap: WORKS_OFFSET_CAP,
      });

      ctx.enrich({
        ...listEnrichment,
        worksTotal: worksResult.totalResults,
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
        recentWorks.length,
        worksResult.totalResults,
      );
      if (overshoot) {
        notices.push(overshoot);
      } else if (!worksWindow.cut && worksContinuation.kind === 'ceiling') {
        notices.push(
          `This is the last works page reachable by works_offset — Crossref caps works_offset + rows at ${WORKS_OFFSET_CAP} on a journal works list and ${worksResult.totalResults} works exist. ${worksRoute}`,
        );
      }
    }
    flushNotices();

    return {
      journals,
      recentWorks,
    };
  },

  format: (result) => {
    /**
     * A page with no journal renders nothing of its own: the counts and the notice naming why
     * ride the enrichment trailer appended after this, which then leads `content[]` instead of
     * following an empty block. recentWorks is never set without a journal.
     */
    if (result.journals.length === 0) return [];

    const lines: string[] = [];

    for (const j of result.journals) {
      lines.push(`## ${j.title ? mdTextInHeading(j.title) : '(untitled)'}`);
      if (j.publisher) lines.push(`**Publisher:** ${mdText(j.publisher)}`);
      if (j.issnL) lines.push(`**ISSN-L:** ${j.issnL}`);
      if (j.issn?.length) lines.push(`**ISSN:** ${j.issn.join(', ')}`);
      if (j.issnTypes?.length) {
        const typed = j.issnTypes.map((t) => (t.type ? `${t.value} (${mdText(t.type)})` : t.value));
        lines.push(`**ISSN types:** ${typed.join(', ')}`);
      }
      if (j.subjects?.length)
        lines.push(`**Subjects:** ${j.subjects.map((s) => mdText(s.name)).join(', ')}`);
      if (j.totalDois !== undefined) lines.push(`**Total DOIs:** ${j.totalDois}`);
      if (j.currentDois !== undefined) lines.push(`**Current DOIs:** ${j.currentDois}`);
      if (j.backfileDois !== undefined) lines.push(`**Backfile DOIs:** ${j.backfileDois}`);
      if (j.doisByYear?.length) {
        const years = j.doisByYear.map((y) => `${y.year}: ${y.count}`).join(', ');
        lines.push(`**DOIs by issued year:** ${years}`);
      }
      // The coverage list closes the record: a line right after it would fold into its last bullet.
      if (j.coverage?.length) lines.push(...coverageLines(j.coverage));
      lines.push('');
    }

    if (result.recentWorks?.length) {
      lines.push(`### Recent works`);
      for (const w of result.recentWorks) {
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
