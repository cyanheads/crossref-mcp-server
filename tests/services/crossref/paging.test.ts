/**
 * @fileoverview Where the page after an offset page lives, against each route's ceiling.
 * @module tests/services/crossref/paging.test
 */

import { describe, expect, it } from 'vitest';
import {
  NAME_SEARCH_OFFSET_CAP,
  nextPageOffset,
  WORKS_OFFSET_CAP,
} from '@/services/crossref/paging.js';

describe('nextPageOffset', () => {
  it('advances by the number of records actually returned', () => {
    expect(nextPageOffset({ offset: 0, returned: 10, total: 223, cap: 100_000 })).toEqual({
      kind: 'next',
      offset: 10,
    });
    expect(nextPageOffset({ offset: 10, returned: 10, total: 223, cap: 100_000 })).toEqual({
      kind: 'next',
      offset: 20,
    });
  });

  it('reports end once the page reaches the end of the list', () => {
    expect(nextPageOffset({ offset: 220, returned: 3, total: 223, cap: 100_000 })).toEqual({
      kind: 'end',
    });
  });

  it('reports end for an empty page past the end of the list', () => {
    expect(nextPageOffset({ offset: 500, returned: 0, total: 223, cap: 100_000 })).toEqual({
      kind: 'end',
    });
  });

  it('distinguishes the route ceiling from the end of the list', () => {
    // Records remain (total is far larger) but the next offset sits on the ceiling, where no page
    // starts. That is a different fact from `end` and must not collapse into it — a caller
    // reading only an absent offset would conclude it had retrieved everything.
    expect(
      nextPageOffset({
        offset: WORKS_OFFSET_CAP - 10,
        returned: 10,
        total: 446_507,
        cap: WORKS_OFFSET_CAP,
      }),
    ).toEqual({ kind: 'ceiling' });
  });

  it('hands out every next offset below the ceiling, however few rows still fit there', () => {
    // The page that follows cuts itself to the rows that fit, so an offset one short of the
    // ceiling is still a page of one record rather than a ceiling.
    const deep = { returned: 100, total: 446_507, cap: WORKS_OFFSET_CAP };
    expect(nextPageOffset({ ...deep, offset: WORKS_OFFSET_CAP - 150 })).toEqual({
      kind: 'next',
      offset: WORKS_OFFSET_CAP - 50,
    });
    expect(nextPageOffset({ ...deep, offset: WORKS_OFFSET_CAP - 101 })).toEqual({
      kind: 'next',
      offset: WORKS_OFFSET_CAP - 1,
    });
    expect(nextPageOffset({ ...deep, offset: WORKS_OFFSET_CAP - 100 })).toEqual({
      kind: 'ceiling',
    });
  });

  it('applies the name-search ceiling an order of magnitude above the works ceiling', () => {
    // The same position that ends paging on a works list keeps going on a name search.
    const at = { offset: WORKS_OFFSET_CAP - 10, returned: 10, total: 446_507 };
    expect(nextPageOffset({ ...at, cap: WORKS_OFFSET_CAP })).toEqual({ kind: 'ceiling' });
    expect(nextPageOffset({ ...at, cap: NAME_SEARCH_OFFSET_CAP })).toEqual({
      kind: 'next',
      offset: WORKS_OFFSET_CAP,
    });
  });

  it('reports end, not ceiling, when the ceiling and the end of the list coincide', () => {
    // Exhausted list at the ceiling: nothing is being withheld, so there is nothing to disclose.
    expect(
      nextPageOffset({
        offset: WORKS_OFFSET_CAP - 10,
        returned: 10,
        total: WORKS_OFFSET_CAP,
        cap: WORKS_OFFSET_CAP,
      }),
    ).toEqual({ kind: 'end' });
  });
});
