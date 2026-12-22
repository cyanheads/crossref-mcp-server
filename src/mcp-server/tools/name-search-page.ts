/**
 * @fileoverview The caveats crossref_search_journals and crossref_search_funders put on a page of
 * their name list: the inputs a call sent and did not use, a listing nothing filtered, a page its
 * offset window cut or that reached the offset ceiling, and one past the end, with the clause
 * both `notice` descriptions share on a clamped `rows`. How the search
 * itself went is `name-search-notice.ts`.
 * @module mcp-server/tools/name-search-page
 */

import type { NamedKind } from '@/mcp-server/tools/name-search-notice.js';
import {
  type fitWindow,
  isClampLimitsEnabled,
  ROWS_CEILING,
} from '@/mcp-server/tools/page-size.js';
import { NAME_SEARCH_OFFSET_CAP, type PageContinuation } from '@/services/crossref/paging.js';

/** What `query` searches, the input it gives way to, and where an unfiltered listing comes from. */
const WORDS = {
  journal: { searches: 'title', idInput: 'issn', index: 'Crossref' },
  funder: { searches: 'name', idInput: 'funder_doi', index: 'the Funder Registry' },
} as const satisfies Record<NamedKind, unknown>;

/** The page-size clause of the `notice` description, for a server that clamps rather than refuses. */
export const CLAMP_CAVEAT = isClampLimitsEnabled()
  ? ` a rows value above the ${ROWS_CEILING} per-call cap (naming the rows requested and applied),`
  : '';

/**
 * The inputs a call sent that change what it asked for and were not used, one sentence each. The
 * works paging inputs do nothing without `include_works`, and a response with neither works nor a
 * continuation is what the end of a works list looks like; `query` gives way to an ID. `offset`
 * and `rows` beside an ID are left to their descriptions: one record exists, so nothing asked for
 * is missing.
 */
export function unusedInputNotices(
  kind: NamedKind,
  input: {
    query: string | undefined;
    id: string | undefined;
    includeWorks: boolean;
    worksOffset: number;
    worksCursor: string | undefined;
  },
): string[] {
  const { idInput, searches } = WORDS[kind];
  const notices: string[] = [];
  if (!input.includeWorks) {
    const unread = [
      ...(input.worksOffset > 0 ? ['works_offset'] : []),
      ...(input.worksCursor !== undefined ? ['works_cursor'] : []),
    ];
    if (unread.length > 0) {
      // The two cannot be sent together with include_works, so the call to make drops one.
      const [were, pagedBy] =
        unread.length > 1 ? ['were', ', paged by one of the two'] : ['was', ''];
      notices.push(
        `The works list was not read, so ${unread.join(' and ')} ${were} ignored; include_works: true returns it${pagedBy}.`,
      );
    }
  }
  if (input.id !== undefined && input.query !== undefined) {
    notices.push(
      `query was ignored because ${idInput} was set; leave ${idInput} out to search by ${searches}.`,
    );
  }
  return notices;
}

/** The caveat for a page nothing filtered, because every search term sent was blank. */
export function unfilteredNotice(kind: NamedKind, total: number): string {
  const { index, idInput } = WORDS[kind];
  return `Every search term supplied was blank, so none was sent — this page is an unfiltered listing of every ${kind} in ${index} (${total} records), not a match. Supply a non-blank query or ${idInput} to search.`;
}

/**
 * The caveat for a page its offset window cut, or that reached the offset ceiling, or nothing. A
 * missing nextOffset at the ceiling would be indistinguishable from the end of the list, so a page
 * that reaches it says so: in the cut sentence when the window cut this page, else on its own.
 */
export function listWindowNotice(
  kind: NamedKind,
  window: ReturnType<typeof fitWindow>,
  continuation: PageContinuation,
  total: number,
): string | undefined {
  const atCeiling = continuation.kind === 'ceiling';
  const route = 'Narrow the query to bring the rest into reach.';
  if (window.cut) {
    return atCeiling
      ? `${window.cut} — the last ${kind} page reachable by offset, and ${total} ${kind}s matched. ${route}`
      : `${window.cut}.`;
  }
  return atCeiling
    ? `This is the last ${kind} page reachable by offset — Crossref caps offset + rows at ${NAME_SEARCH_OFFSET_CAP} on ${kind} search and ${total} ${kind}s matched. ${route}`
    : undefined;
}

/** The caveat for an empty page whose offset ran off the end of a list that did match. */
export function pastEndNotice(kind: NamedKind, offset: number, total: number): string {
  return `Offset ${offset} is past the end of this result list — ${total} ${total === 1 ? kind : `${kind}s`} matched. Request an offset below ${total}.`;
}
