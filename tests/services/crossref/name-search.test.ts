/**
 * @fileoverview The name searches behind crossref_search_journals and crossref_search_funders: the
 * respellings sent once a query matches nothing, the read that finds an exact name below the first
 * page, and what either costs when Crossref fails it. The real `CrossrefService` runs over a
 * stand-in for Crossref's two name routes that answers each query as Crossref does, so every
 * assertion reads the requests that left the server. Records and totals are cut from Crossref's own
 * answers (2026-12-21).
 * @module tests/services/crossref/name-search.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createFetchMock, createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { entityList, hang } from '../../helpers/crossref-responses.js';

vi.mock('@/config/server-config.js', () => ({
  getServerConfig: vi.fn().mockReturnValue({
    mailto: 'test@example.com',
    baseUrl: 'https://api.crossref.test',
    timeoutMs: 10_000,
    clampLimits: true,
  }),
}));

import { CrossrefService } from '@/services/crossref/crossref-service.js';

const http = createFetchMock();
let service: CrossrefService;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  http.reset();
  http.install();
  service = new CrossrefService();
});

afterEach(() => {
  http.restore();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type Answer = unknown[] | { total: number; records: unknown[] } | ((r: Request) => unknown);

/**
 * Stand in for a name route: each query's records, cut to the `rows` and `offset` asked for, and
 * nothing for a query not listed. A function answers in Crossref's place.
 */
function crossrefHolds(answers: Record<string, Answer>): void {
  http.route({
    match: /^https:\/\/api\.crossref\.test\/(journals|funders)(\?|$)/,
    respond: (request) => {
      const params = new URL(request.url).searchParams;
      const answer = answers[params.get('query') ?? ''] ?? [];
      if (typeof answer === 'function') return answer(request) as Response;
      const { total, records } = Array.isArray(answer)
        ? { total: answer.length, records: answer }
        : answer;
      const offset = Number(params.get('offset') ?? 0);
      return entityList(records.slice(offset, offset + Number(params.get('rows') ?? 20)), total);
    },
  });
}

/** What was sent, as `route query rows offset`. */
const sent = () =>
  http.calls.map(({ request }) => {
    const { pathname, searchParams: q } = new URL(request.url);
    return [pathname, q.get('query'), q.get('rows'), q.get('offset')];
  });
const queries = () => sent().map(([, query]) => query);

/** `size` records of other names, with `placed` at the 1-based positions given. */
function listOf(size: number, placed: Record<number, unknown>): unknown[] {
  return Array.from(
    { length: size },
    (_, i) =>
      placed[i + 1] ?? {
        title: `Other ${i}`,
        name: `Other ${i}`,
        ISSN: ['1513-1874'],
        id: '501100000001',
      },
  );
}

const journal = (title: string, ...ISSN: string[]) => ({ title, ISSN });
const journals = (query: string, more: { rows?: number; offset?: number } = {}) =>
  service.searchJournals({ query, rows: 10, ...more }, createMockContext(), {
    deadline: service.openCall(),
  });
const funders = (query: string, more: { rows?: number; offset?: number } = {}) =>
  service.searchFunders({ query, rows: 10, ...more }, createMockContext(), {
    deadline: service.openCall(),
  });

const SCIENCE = journal('Science', '0036-8075', '1095-9203');
const NSF = {
  id: '100000001',
  name: 'National Science Foundation',
  'alt-names': ['U.S. National Science Foundation', 'USA NSF', 'NSF'],
};
const NSF_SRI_LANKA = {
  id: '501100008982',
  name: 'National Science Foundation of Sri Lanka',
  'alt-names': ['National Science Foundation Sri Lanka', 'National Science Foundation', 'NSF'],
};

describe('a query that matches as typed', () => {
  it.each(['R&D', 'AT&T', "Women's Health", 'U.S. Catholic Historian'])(
    'sends %s once, as typed',
    async (query) => {
      crossrefHolds({ [query]: [journal('One match', '0028-0836')] });
      const result = await journals(query);

      expect(sent()).toEqual([['/journals', query, '10', null]]);
      expect(result).toEqual({ totalResults: 1, items: [journal('One match', '0028-0836')] });
    },
  );
});

describe('a query that matches nothing as typed', () => {
  it.each([
    ["Women's Health", ['Women’s Health'], ['Women s Health']],
    ['Women‘s Health', ['Women’s Health'], ['Women s Health']],
    ['Astronomy & Astrophysics', ['Astronomy Astrophysics'], []],
    ['Filtration + Separation', ['Filtration Separation'], []],
    ['Chemistry – A European Journal', ['Chemistry A European Journal'], []],
    ['Chemistry — A European Journal', ['Chemistry A European Journal'], []],
    ['Anales de Psicologi\u0301a', ['Anales de Psicolog\u00eda'], []],
    [
      "Alzheimer's Research & Therapy",
      ['Alzheimer’s Research Therapy', 'Alzheimer s Research Therapy'],
      [],
    ],
    [
      'Hawai‘i Journal of Health & Social Welfare',
      ['Hawai‘i Journal of Health Social Welfare'],
      ['Hawai’i Journal of Health Social Welfare', 'Hawai i Journal of Health Social Welfare'],
    ],
    ['A.M.A. Archives of Neurology & Psychiatry', ['A.M.A. Archives of Neurology Psychiatry'], []],
  ])('finds the journal %s under a respelling', async (typed, respelled, apart) => {
    const found = respelled.at(-1) as string;
    crossrefHolds({ [found]: [SCIENCE] });
    const result = await journals(typed);

    expect(queries()).toEqual([typed, ...respelled]);
    expect(result).toEqual({
      totalResults: 1,
      items: [SCIENCE],
      respelling: { kind: 'matched', query: found, apart },
    });
  });

  it.each([
    ['Alzheimer’s Association', ["Alzheimer's Association"], []],
    ['U.S. Department of Energy', ['US Department of Energy'], []],
    ['U. S. Department of Energy', ['US Department of Energy'], []],
    ['Deutsche Diabetes-Gesellschaft e.V.', ['Deutsche Diabetes-Gesellschaft eV'], []],
    ['U.S. Fish & Wildlife Service', ['US Fish Wildlife Service'], []],
    ['J.W. Fulbright & Commission', ['JW Fulbright Commission', 'J.W. Fulbright Commission'], []],
    ["Children's & Family Fund", ["Children's Family Fund"], ['Children’s Family Fund']],
  ])('finds the funder %s under a respelling', async (typed, respelled, apart) => {
    const found = respelled.at(-1) as string;
    crossrefHolds({ [found]: [NSF] });
    const result = await funders(typed);

    expect(queries()).toEqual([typed, ...respelled]);
    expect(result.items).toEqual([NSF]);
    expect(result.respelling).toEqual({ kind: 'matched', query: found, apart });
  });

  it('stops after two respellings, and says which matched nothing', async () => {
    crossrefHolds({});
    const result = await journals("Women's & Children's Health");

    expect(queries()).toEqual([
      "Women's & Children's Health",
      'Women’s Children’s Health',
      'Women s Children s Health',
    ]);
    expect(result).toEqual({
      totalResults: 0,
      items: [],
      respelling: {
        kind: 'unmatched',
        tried: ['Women’s Children’s Health', 'Women s Children s Health'],
      },
    });
  });

  it.each(['Anales de Psicologia', 'J. Biol. Chem.', '&', '\u200b'])(
    'sends %j once: it has no respelling',
    async (query) => {
      crossrefHolds({});
      const result = await journals(query);
      expect(queries()).toEqual([query]);
      expect(result.respelling).toEqual({ kind: 'unmatched', tried: [] });
    },
  );

  it('respells the same way on a later page, and reads that page of the list', async () => {
    const list = listOf(33, { 11: journal('Women’s Health Issues', '1049-3867') });
    crossrefHolds({ 'Women’s Health': list });
    const result = await journals("Women's Health", { offset: 10 });

    expect(sent()).toEqual([
      ['/journals', "Women's Health", '10', '10'],
      ['/journals', 'Women’s Health', '10', '10'],
    ]);
    expect(result.totalResults).toBe(33);
    expect(result.items[0]).toMatchObject({ title: 'Women’s Health Issues' });
    expect(result.respelling).toMatchObject({ kind: 'matched', query: 'Women’s Health' });
  });

  it('takes a respelling whose list ends before the offset as the match it is', async () => {
    crossrefHolds({ 'Women’s Health': listOf(33, {}) });
    const result = await journals("Women's Health", { offset: 40 });

    expect(queries()).toEqual(["Women's Health", 'Women’s Health']);
    expect(result).toMatchObject({ totalResults: 33, items: [], respelling: { kind: 'matched' } });
  });

  it('leaves a listing with no query alone', async () => {
    crossrefHolds({});
    const result = await service.searchJournals({ rows: 10 }, createMockContext());
    expect(sent()).toEqual([['/journals', null, '10', null]]);
    expect(result).toEqual({ totalResults: 0, items: [] });
  });
});

describe('an exact name below the first page', () => {
  it('reads 200 rows for it and gives its place, the page as Crossref ranks it', async () => {
    const list = listOf(200, { 164: SCIENCE });
    crossrefHolds({ Science: { total: 16_696, records: list } });
    const result = await journals('Science');

    expect(sent()).toEqual([
      ['/journals', 'Science', '10', null],
      ['/journals', 'Science', '200', null],
    ]);
    expect(result.totalResults).toBe(16_696);
    expect(result.items).toEqual(list.slice(0, 10));
    expect(result.exact).toEqual({
      kind: 'found',
      matches: [{ position: 164, name: 'Science', id: '0036-8075' }],
    });
  });

  it('covers alternate names, and names every record bearing the query', async () => {
    crossrefHolds({
      'National Science Foundation': listOf(110, { 12: NSF, 30: NSF_SRI_LANKA }),
    });
    const result = await funders('National Science Foundation');

    expect(result.exact).toEqual({
      kind: 'found',
      matches: [
        { position: 12, name: 'National Science Foundation', id: '100000001' },
        {
          position: 30,
          name: 'National Science Foundation of Sri Lanka',
          id: '501100008982',
          alternateName: 'National Science Foundation',
        },
      ],
    });
  });

  it('is not stopped by an alternate name on the page, which another funder can hold', async () => {
    const holder = { id: '501100012264', name: 'Norges Idrettshøgskole', 'alt-names': ['NIH'] };
    const nih = { id: '100000002', name: 'National Institutes of Health', 'alt-names': ['NIH'] };
    crossrefHolds({ NIH: listOf(127, { 2: holder, 95: nih }) });
    const result = await funders('NIH');

    expect(result.exact).toMatchObject({
      kind: 'found',
      matches: [
        { position: 2, id: '501100012264', alternateName: 'NIH' },
        { position: 95, id: '100000002', alternateName: 'NIH' },
      ],
    });
  });

  it('sends no read when the page holds the name, "The" and all', async () => {
    crossrefHolds({ Lancet: listOf(29, { 1: journal('The Lancet', '0140-6736') }) });
    const result = await journals('Lancet');
    expect(queries()).toHaveLength(1);
    expect(result).not.toHaveProperty('exact');
  });

  it.each([
    ['the page holds every match', 8, {}],
    ['the page is as long as the read', 500, { rows: 200 }],
    ['the page is not the first', 500, { offset: 10 }],
  ])('sends no read when %s', async (_label, size, more) => {
    crossrefHolds({ Science: listOf(size, {}) });
    const result = await journals('Science', more);
    expect(queries()).toHaveLength(1);
    expect(result).not.toHaveProperty('exact');
  });

  it('sends the read one row short of its own length', async () => {
    crossrefHolds({ Science: listOf(500, { 200: SCIENCE }) });
    const result = await journals('Science', { rows: 199 });
    expect(result.exact).toMatchObject({ matches: [{ position: 200 }] });
  });

  it.each([
    [200, { kind: 'none' }],
    [201, undefined],
  ])('of %i matches, says none bears the name only when it read them all', async (size, exact) => {
    crossrefHolds({ Science: listOf(size, {}) });
    const result = await journals('Science');
    expect(queries()).toEqual(['Science', 'Science']);
    expect(result.exact).toEqual(exact);
  });

  it('sends the respelling that matched, and compares with the query as typed', async () => {
    crossrefHolds({
      'Astronomy Astrophysics': listOf(27, { 14: journal('Astronomy and Astrophysics') }),
    });
    const result = await journals('Astronomy & Astrophysics');

    expect(sent()).toEqual([
      ['/journals', 'Astronomy & Astrophysics', '10', null],
      ['/journals', 'Astronomy Astrophysics', '10', null],
      ['/journals', 'Astronomy Astrophysics', '200', null],
    ]);
    expect(result.exact).toEqual({
      kind: 'found',
      matches: [{ position: 14, name: 'Astronomy and Astrophysics', id: undefined }],
    });
    expect(result.respelling).toMatchObject({ kind: 'matched', query: 'Astronomy Astrophysics' });
  });

  it('reads past records whose names are missing or in another shape', async () => {
    crossrefHolds({
      NSF: listOf(120, {
        11: { id: '1' },
        12: { id: '2', name: null, 'alt-names': null },
        13: { id: '3', name: ['NSF'], 'alt-names': [7, 'NSF'] },
        14: { name: 'N.S.F.' },
      }),
    });
    const result = await funders('NSF');
    expect(result.exact).toEqual({
      kind: 'found',
      matches: [
        { position: 13, name: undefined, id: '3', alternateName: 'NSF' },
        { position: 14, name: 'N.S.F.', id: undefined },
      ],
    });
  });
});

describe('a side request Crossref fails', () => {
  const status = (code: number) => () => new Response('no', { status: code });
  const FAILURES: [string, (request: Request) => unknown][] = [
    ['stalls', hang],
    ['answers 429', status(429)],
    ['answers 503', status(503)],
    ['answers 400', status(400)],
    ['answers HTML', () => new Response('<html><body>Rate limited</body></html>')],
    ['answers a body that is no list', () => Response.json({ status: 'ok', message: {} })],
    [
      'answers a list of no records',
      () => Response.json({ message: { 'total-results': 3, items: [null] } }),
    ],
  ];

  it.each(FAILURES)(
    'leaves the empty page and tries nothing further when it %s',
    async (_l, fail) => {
      crossrefHolds({ 'Women’s Health': fail, 'Women s Health': [SCIENCE] });
      const call = journals("Women's Health");
      await vi.advanceTimersByTimeAsync(10_000);

      expect(await call).toEqual({
        totalResults: 0,
        items: [],
        respelling: { kind: 'unchecked', query: 'Women’s Health', tried: [] },
      });
      expect(queries()).toEqual(["Women's Health", 'Women’s Health']);
    },
  );

  it('keeps what the first respelling settled when the second goes unanswered', async () => {
    crossrefHolds({ 'Women s Health': status(503) });
    expect((await journals("Women's Health")).respelling).toEqual({
      kind: 'unchecked',
      query: 'Women s Health',
      tried: ['Women’s Health'],
    });
  });

  it.each(FAILURES)('returns the page without the read when it %s', async (_label, fail) => {
    const list = listOf(200, { 164: SCIENCE });
    crossrefHolds({
      Science: (request) =>
        new URL(request.url).searchParams.get('rows') === '200'
          ? fail(request)
          : entityList(list.slice(0, 10), 16_696),
    });
    const call = journals('Science');
    await vi.advanceTimersByTimeAsync(10_000);

    expect(await call).toEqual({ totalResults: 16_696, items: list.slice(0, 10) });
    expect(queries()).toEqual(['Science', 'Science']);
  });

  it('holds the page for one attempt at the read and no longer', async () => {
    crossrefHolds({
      Science: (request) =>
        new URL(request.url).searchParams.get('rows') === '200'
          ? hang(request)
          : entityList(listOf(10, {}), 16_696),
    });
    let settled = false;
    const call = journals('Science').finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    await call;
  });

  it('ends inside the call deadline the scope carries', async () => {
    crossrefHolds({ 'Women’s Health': hang });
    const ctx = createMockContext();
    const deadline = { endsAt: Date.now() + 4_000, limitMs: 50_000 };
    const call = service.searchJournals({ query: "Women's Health", rows: 10 }, ctx, { deadline });
    await vi.advanceTimersByTimeAsync(4_000);
    expect((await call).respelling).toMatchObject({ kind: 'unchecked' });
  });

  it.each([
    ['a respelling', "Women's Health", { 'Women’s Health': hang }],
    [
      'the read',
      'Science',
      {
        Science: (r: Request) =>
          new URL(r.url).searchParams.get('rows') === '200'
            ? hang(r)
            : entityList(listOf(10, {}), 500),
      },
    ],
  ])("ends the call on the caller's cancellation during %s", async (_label, query, answers) => {
    crossrefHolds(answers as Record<string, Answer>);
    const caller = new AbortController();
    const call = service.searchJournals(
      { query, rows: 10 },
      createMockContext({ signal: caller.signal }),
    );
    const outcome = expect(call).rejects.toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    await vi.advanceTimersByTimeAsync(5);
    caller.abort();
    await outcome;
    expect(http.calls).toHaveLength(2);
  });

  it('still fails the call when the query as typed is what fails', async () => {
    crossrefHolds({ Science: () => Response.json({ status: 'ok', message: {} }) });
    await expect(journals('Science')).rejects.toMatchObject({
      data: { reason: 'malformed_response' },
    });
  });
});
