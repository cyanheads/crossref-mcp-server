/**
 * @fileoverview The works list crossref_search_journals and crossref_search_funders return beside
 * the record they matched: a row's schema, projection, and lines, and what a page of it adds to
 * the response — the continuation, and the caveats the page needs. The two lists are read, ordered,
 * and paged alike, so one module words both.
 *
 * Offset pages do not hold their order: Crossref sorts them by publication date alone, and works
 * that share a date change places between requests, so a walk can return one twice and another
 * never. Only a cursor walk, ordered by registration date, reads the whole list.
 * @module mcp-server/tools/works-list
 */

import { z } from '@cyanheads/mcp-ts-core';
import { cursorNotice } from '@/mcp-server/tools/cursor-notice.js';
import type { NamedKind } from '@/mcp-server/tools/name-search-notice.js';
import type { fitWindow } from '@/mcp-server/tools/page-size.js';
import { createdFields, createdInList, projectCreated } from '@/mcp-server/tools/work-dates.js';
import {
  originalTitleListLine,
  projectTitles,
  titleFields,
  titleInList,
} from '@/mcp-server/tools/work-titles.js';
import { formatDateParts, resolveWorkSummaryDate } from '@/services/crossref/date-parts.js';
import { nextPageOffset, WORKS_OFFSET_CAP } from '@/services/crossref/paging.js';
import type { RawCrossrefWork } from '@/services/crossref/types.js';
import type { WorksSearchResult } from '@/services/crossref/works-query.js';

/**
 * One row of a works list. A raw key its projection reads belongs in `WORKS_LIST_SELECT`, or it
 * reads as absent on every row.
 */
export const WorksListRowSchema = z
  .object({
    doi: z.string().describe('Work DOI'),
    ...titleFields,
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
    ...createdFields,
    isReferencedByCount: z.number().optional().describe('Incoming citation count'),
  })
  .describe('Work summary');

type WorksListRow = z.infer<typeof WorksListRowSchema>;

export function projectWorksListRow(raw: RawCrossrefWork): WorksListRow {
  const published = resolveWorkSummaryDate(raw);
  return {
    doi: raw.DOI,
    ...projectTitles(raw),
    ...(raw.type != null && { type: raw.type }),
    ...(published !== undefined && {
      published: { year: published.year, month: published.month },
    }),
    ...projectCreated(raw),
    ...(raw['is-referenced-by-count'] !== undefined && {
      isReferencedByCount: raw['is-referenced-by-count'],
    }),
  };
}

/** The rows as one Markdown list under `heading`, or nothing for an empty page. */
export function worksListLines(
  heading: string,
  rows: readonly WorksListRow[] | undefined,
): string[] {
  if (!rows?.length) return [];
  return [
    `### ${heading}`,
    ...rows.flatMap((w) => {
      const date = w.published?.year !== undefined ? ` (${formatDateParts(w.published)})` : '';
      const cited = w.isReferencedByCount !== undefined ? ` | Cited: ${w.isReferencedByCount}` : '';
      const originalTitle = originalTitleListLine(w);
      return [
        `- **${titleInList(w)}**${date}${cited}`,
        `  DOI: ${w.doi}${w.type ? ` | Type: ${w.type}` : ''}${createdInList(w)}`,
        ...(originalTitle ? [originalTitle] : []),
      ];
    }),
  ];
}

/** What each tool calls its works list, and what ties a counted work to the record. */
const WORDS = {
  journal: {
    list: 'a journal works list',
    thisList: "this journal's works list",
    none: 'it has no works registered in Crossref',
    tie: 'registered to it',
  },
  funder: {
    list: 'a funded-works list',
    thisList: 'this funded-works list',
    none: 'no works in Crossref are registered against this funder',
    tie: 'registered against this funder',
  },
} as const satisfies Record<NamedKind, unknown>;

const CURSOR_ROUTE =
  'Re-run with works_cursor="*" and chain nextWorksCursor to read the whole list; the walk restarts at the most recently registered work and runs by registration date, not publication date.';

const OFFSET_WALK_NOTICE =
  'Offset pages can repeat or skip works that share a publication date; works_cursor="*" reads the whole list without repeats, newest registered first.';

/**
 * What a works page adds to the response: its continuation, the caveats it needs in the order
 * they are said, and last of all the one on offset paging itself, which a tool with a caveat of
 * its own puts after it.
 */
export type WorksPage = {
  continuation: { nextWorksOffset?: number; nextWorksCursor?: string };
  notices: string[];
  offsetWalkNotice?: string;
};

/**
 * Read one works page. `clampNotice` is the page-size caveat still to be said, if any; the
 * window's cut names the clamp itself, so it is dropped on a page the window cut.
 *
 * On a cursor page, any token an empty page carries is withheld — Crossref's last partial page
 * still carries one, and a token has come back on the empty page past it before — so "no
 * continuation field means the list is exhausted" holds whatever upstream sends there. An offset
 * page that stops at the ceiling says so, or it would read as the end of the list, and the route
 * it names is the cursor walk the offset caveat would name again.
 */
export function readWorksPage(
  kind: NamedKind,
  result: WorksSearchResult,
  request: { cursor: string | undefined; offset: number; window: ReturnType<typeof fitWindow> },
  clampNotice: string | undefined,
): WorksPage {
  const { cursor, offset, window } = request;
  const { totalResults: total } = result;
  const returned = result.items.length;
  const clamp = clampNotice ? [clampNotice] : [];

  if (cursor !== undefined) {
    const restart = cursorNotice(cursor);
    return {
      continuation:
        returned > 0 && result.nextCursor !== undefined
          ? { nextWorksCursor: result.nextCursor }
          : {},
      notices: [...(restart ? [restart] : []), ...clamp],
    };
  }

  const next = nextPageOffset({ offset, returned, total, cap: WORKS_OFFSET_CAP });
  const atCeiling = next.kind === 'ceiling';
  const notices = window.cut
    ? [
        atCeiling
          ? `${window.cut} — the last works page reachable by works_offset, and ${total} works exist. ${CURSOR_ROUTE}`
          : `${window.cut}.`,
      ]
    : clamp;
  if (returned === 0 && offset > 0 && offset >= total) {
    notices.push(overshoot(kind, offset, total));
  } else if (atCeiling && !window.cut) {
    notices.push(
      `This is the last works page reachable by works_offset — Crossref caps works_offset + rows at ${WORKS_OFFSET_CAP} on ${WORDS[kind].list} and ${total} works exist. ${CURSOR_ROUTE}`,
    );
  }
  return {
    continuation: next.kind === 'next' ? { nextWorksOffset: next.offset } : {},
    notices,
    ...(offset > 0 && returned > 0 && !atCeiling && { offsetWalkNotice: OFFSET_WALK_NOTICE }),
  };
}

/**
 * The caveat for an empty page a `works_offset` ran off the end of. The record still renders on
 * such a page, so without this an overshoot reads as a record with no works; the total alone does
 * not say the offset was the problem.
 */
function overshoot(kind: NamedKind, offset: number, total: number): string {
  const { thisList, none, tie } = WORDS[kind];
  const held =
    total === 0
      ? none
      : `${total} ${total === 1 ? 'work is' : 'works are'} ${tie}. Request a works_offset below ${total}`;
  return `works_offset ${offset} is past the end of ${thisList} — ${held}.`;
}
