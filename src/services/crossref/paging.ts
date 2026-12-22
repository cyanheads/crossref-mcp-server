/**
 * @fileoverview Offset ceilings of the Crossref list routes, and where the page after one lives.
 * @module services/crossref/paging
 */

/**
 * Crossref caps offset paging on the `/journals` and `/funders` name-search routes at
 * `offset + rows <= 100000`; past that it answers HTTP 400 `integer-not-valid`.
 */
export const NAME_SEARCH_OFFSET_CAP = 100_000;

/**
 * The journal and funder works lists cap ten times lower — `offset + rows <= 10000`, the ceiling
 * `/works` and the `/funders/{id}/works` sub-resource share — and the rejection body directs
 * callers to cursor paging. It is a ceiling on the `offset` input alone: both routes accept
 * `cursor=*` and return a `next-cursor` token, which the tools thread as `works_cursor` /
 * `nextWorksCursor` to read past it.
 */
export const WORKS_OFFSET_CAP = 10_000;

/**
 * Where the page after this one lives. `end` means the list is exhausted; `ceiling` means further
 * records exist upstream but the route's offset ceiling puts them out of reach through this input.
 * Those are different facts for a caller, so they are separate variants rather than one absent
 * offset — a page that stops at the ceiling has to say so or it reads as the end of the list.
 */
export type PageContinuation =
  { kind: 'next'; offset: number } | { kind: 'end' } | { kind: 'ceiling' };

/**
 * Classify the continuation for a page against its route's offset ceiling. Any offset below the
 * ceiling is spendable — the tools cut a page that would pass it to the rows that fit — so the
 * ceiling is reached only once the next offset sits on it.
 */
export function nextPageOffset(args: {
  offset: number;
  returned: number;
  total: number;
  cap: number;
}): PageContinuation {
  const next = args.offset + args.returned;
  if (next >= args.total) return { kind: 'end' };
  if (next >= args.cap) return { kind: 'ceiling' };
  return { kind: 'next', offset: next };
}
