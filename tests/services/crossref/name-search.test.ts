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
import { answerAfter, entityList, hang, workList } from '../../helpers/crossref-responses.js';

vi.mock('@/config/server-config.js', () => ({
  getServerConfig: vi.fn().mockReturnValue({
    mailto: 'test@example.com',
    baseUrl: 'https://api.crossref.test',
    timeoutMs: 10_000,
    clampLimits: true,
  }),
}));

import { getServerConfig } from '@/config/server-config.js';
import { CrossrefService } from '@/services/crossref/crossref-service.js';
import { identifiesOne, type NameSearchOptions } from '@/services/crossref/name-search.js';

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
type More = Omit<NameSearchOptions, 'query'>;
const journals = (query: string, more: More = {}) =>
  service.searchJournals({ query, rows: 10, ...more }, createMockContext(), {
    deadline: service.openCall(),
  });
const funders = (query: string, more: More = {}) =>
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
  it.each(['R&D', 'AT&T', 'U.S. Catholic Historian', 'T S Eliot', 'Women'])(
    'sends %s once, as typed, whether or not its works come next',
    async (query) => {
      crossrefHolds({ [query]: [journal('One match', '0028-0836')] });
      const lone = { totalResults: 1, items: [journal('One match', '0028-0836')] };

      expect(await journals(query)).toEqual(lone);
      expect(sent()).toEqual([['/journals', query, '10', null]]);
      expect(await journals(query, { mustIdentify: true })).toEqual(lone);
      expect(http.calls).toHaveLength(2);
    },
  );
});

describe('a query that matches nothing as typed', () => {
  /** Each name with the respellings sent, the last of which matches the record so named. */
  it.each([
    ["Women's Health", ['Women’s Health']],
    ['Women‘s Health', ['Women’s Health']],
    ['Women s Health', ['Women’s Health']],
    ["Women's Health", ['Women’s Health', 'Women s Health', 'Womens Health']],
    ["Women's Health", ['Women’s Health', 'Women s Health', 'Womens Health', 'Womenʼs Health']],
    ['Astronomy & Astrophysics', ['Astronomy Astrophysics']],
    ['Filtration + Separation', ['Filtration Separation']],
    ['Chemistry – A European Journal', ['Chemistry A European Journal']],
    ['Chemistry — A European Journal', ['Chemistry A European Journal']],
    ['Anales de Psicologi\u0301a', ['Anales de Psicolog\u00eda']],
    [
      "Alzheimer's Research & Therapy",
      ['Alzheimer’s Research Therapy', 'Alzheimer s Research Therapy'],
    ],
    ['Hawai‘i Journal of Health & Welfare', ['Hawai‘i Journal of Health Welfare']],
    ['A.M.A. Archives of Neurology & Psychiatry', ['A.M.A. Archives of Neurology Psychiatry']],
  ])('finds the journal %s under a respelling', async (typed, respelled) => {
    const found = respelled.at(-1) as string;
    const named = journal(typed, '0028-0836');
    crossrefHolds({ [found]: [named] });
    const result = await journals(typed);

    expect(queries()).toEqual([typed, ...respelled]);
    expect(result).toMatchObject({ totalResults: 1, items: [named] });
    expect(result.respelling).toEqual({ kind: 'matched', query: found });
  });

  it.each([
    ['Alzheimer’s Association', ["Alzheimer's Association"]],
    [
      "Duksung Women's University",
      ['Duksung Women’s University', 'Duksung Womens University', 'Duksung Women s University'],
    ],
    ['U.S. Department of Energy', ['US Department of Energy']],
    ['U. S. Department of Energy', ['US Department of Energy']],
    ['Deutsche Diabetes-Gesellschaft e.V.', ['Deutsche Diabetes-Gesellschaft eV']],
    ['U.S. Fish & Wildlife Service', ['US Fish Wildlife Service']],
    ['J.W. Fulbright & Commission', ['JW Fulbright Commission', 'J.W. Fulbright Commission']],
    ["Children's & Family Fund", ["Children's Family Fund"]],
  ])('finds the funder %s under a respelling', async (typed, respelled) => {
    const found = respelled.at(-1) as string;
    const named = { id: '501100002475', name: typed };
    crossrefHolds({ [found]: [named] });
    const result = await funders(typed);

    expect(queries()).toEqual([typed, ...respelled]);
    expect(result.items).toEqual([named]);
    expect(result.respelling).toEqual({ kind: 'matched', query: found });
  });

  it('stops after four respellings, and says which matched nothing', async () => {
    crossrefHolds({});
    const result = await journals("Women's & Children's Health");
    const tried = [
      'Women’s Children’s Health',
      'Women s Children s Health',
      'Womens Childrens Health',
      'Womenʼs Childrenʼs Health',
    ];

    expect(queries()).toEqual(["Women's & Children's Health", ...tried]);
    expect(result).toEqual({
      totalResults: 0,
      items: [],
      respelling: { kind: 'unmatched', tried },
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

  it('reads a blank name as none, and a blank alternate name as not there', async () => {
    crossrefHolds({
      NSF: listOf(120, {
        11: { id: '1', name: '&#160;', 'alt-names': ['', 'NSF'] },
        12: { id: '2', name: '', 'alt-names': [' '] },
      }),
    });
    const result = await funders('NSF');
    expect(result.exact).toEqual({
      kind: 'found',
      matches: [{ position: 11, name: undefined, id: '1', alternateName: 'NSF' }],
    });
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

describe('an apostrophe other records spell another way', () => {
  const WOMENS_HEALTH = journal('Women s Health', '1745-5057', '1745-5065');
  const PHILOSOPHY = journal('Women’s Philosophy Review', '1369-4324');
  const HISTORY = journal('Women s History Review', '0961-2025', '1747-583X');
  const entry = (title: string, position: number, ...identity: string[]) => ({
    name: title,
    alternateNames: [],
    id: identity[0],
    identity,
    position,
  });
  const unread = (...names: string[]) => names.map((query) => ({ kind: 'unread', query }));
  const empty = (query: string) => ({
    kind: 'read',
    query,
    totalResults: 0,
    repeats: 0,
    records: [],
    exact: [],
  });

  describe('on a list page', () => {
    it('reads the other common spelling, and gives the exact name found there', async () => {
      crossrefHolds({
        'Women’s Health': listOf(33, {}),
        'Women s Health': listOf(69, { 3: WOMENS_HEALTH }),
      });
      const result = await journals("Women's Health");

      expect(sent()).toEqual([
        ['/journals', "Women's Health", '10', null],
        ['/journals', 'Women’s Health', '10', null],
        ['/journals', 'Women’s Health', '200', null],
        ['/journals', 'Women s Health', '200', null],
      ]);
      expect(result.totalResults).toBe(33);
      expect(result.exact).toEqual({ kind: 'none' });
      expect(result.spellings).toMatchObject([
        {
          kind: 'read',
          query: 'Women s Health',
          totalResults: 69,
          exact: [{ position: 3, name: 'Women s Health', id: '1745-5057' }],
        },
        ...unread('Womens Health', 'Womenʼs Health'),
      ]);
    });

    it.each([
      ['a lone record of another name', [PHILOSOPHY], {}],
      ['a page as long as the read', listOf(250, {}), { rows: 200 }],
      ['more records than are read for an exact name', listOf(250, {}), {}],
    ])('checks %s', async (_label, held, more) => {
      crossrefHolds({ 'Women’s Review': held });
      const result = await journals('Women’s Review', more);

      expect(queries().at(-1)).toBe('Women s Review');
      expect(result.spellings).toEqual([
        empty('Women s Review'),
        ...unread('Womens Review', 'Womenʼs Review'),
      ]);
    });

    it('checks it even when the read for the exact name goes unanswered', async () => {
      crossrefHolds({
        'Women’s Health': (request) =>
          new URL(request.url).searchParams.get('rows') === '200'
            ? new Response('no', { status: 503 })
            : entityList(listOf(10, {}), 33),
        'Women s Health': [WOMENS_HEALTH],
      });
      const result = await journals('Women’s Health');

      expect(result).not.toHaveProperty('exact');
      expect(result.spellings?.[0]).toMatchObject({ kind: 'read', exact: [{ position: 1 }] });
    });

    it('reads both common spellings for a query answered under a rare one', async () => {
      crossrefHolds({ 'Womenʼs Health': [PHILOSOPHY] });
      expect((await journals('Womenʼs Health')).spellings).toEqual([
        empty('Women’s Health'),
        empty('Women s Health'),
        ...unread('Womens Health'),
      ]);
    });

    it('reads neither again when they led to the rare one', async () => {
      crossrefHolds({ 'Womens Health': [PHILOSOPHY] });
      const result = await journals("Women's Health");

      expect(queries()).toHaveLength(4);
      expect(result.spellings).toEqual(unread('Womenʼs Health'));
    });

    it.each([
      ['on the page', { 2: WOMENS_HEALTH }, 1],
      ['further down', { 25: WOMENS_HEALTH }, 2],
    ])('sends no check with the exact name %s', async (_label, placed, requests) => {
      crossrefHolds({ 'Women’s Health': listOf(33, placed) });
      const result = await journals('Women’s Health');

      expect(http.calls).toHaveLength(requests);
      expect(result.spellings).toEqual(unread('Women s Health', 'Womens Health', 'Womenʼs Health'));
    });

    it('sends none on a later page, and says which spellings went unread', async () => {
      crossrefHolds({ 'Women’s Health': listOf(33, {}) });
      const result = await journals("Women's Health", { offset: 30, mustIdentify: true });

      expect(queries()).toEqual(["Women's Health", 'Women’s Health']);
      expect(result.items).toHaveLength(3);
      expect(result.spellings).toEqual(unread('Women s Health', 'Womens Health', 'Womenʼs Health'));
    });

    it('cuts every page from the list of the same spelling', async () => {
      const list = listOf(33, {});
      crossrefHolds({ 'Women’s Health': list, 'Women s Health': listOf(69, { 1: WOMENS_HEALTH }) });
      const pages = [];
      for (const offset of [0, 10, 20, 30])
        pages.push(await journals("Women's Health", { offset }));

      expect(pages.flatMap((page) => page.items)).toEqual(list);
      expect(new Set(pages.map((page) => page.totalResults))).toEqual(new Set([33]));
    });
  });

  describe('when a lone match is to stand for the name', () => {
    const identify = (query: string, more: More = {}) =>
      journals(query, { ...more, mustIdentify: true });

    it('reads every other spelling, in order, and finds nothing against it', async () => {
      crossrefHolds({ 'Women’s Review': [PHILOSOPHY] });
      const result = await identify("Women's Review");

      expect(queries()).toEqual([
        "Women's Review",
        'Women’s Review',
        'Women s Review',
        'Womens Review',
        'Womenʼs Review',
      ]);
      expect(result.spellings).toEqual(
        ['Women s Review', 'Womens Review', 'Womenʼs Review'].map(empty),
      );
      expect(identifiesOne(result)).toBe(true);
    });

    it('goes on past other names, and lists each record once', async () => {
      crossrefHolds({
        'Women’s Review': [PHILOSOPHY],
        'Women s Review': [HISTORY],
        'Womens Review': [HISTORY, SCIENCE],
      });
      const result = await identify('Women’s Review');

      expect(result.spellings).toEqual([
        {
          kind: 'read',
          query: 'Women s Review',
          totalResults: 1,
          repeats: 0,
          records: [entry('Women s History Review', 1, '0961-2025', '1747-583X')],
          exact: [],
        },
        {
          kind: 'read',
          query: 'Womens Review',
          totalResults: 2,
          repeats: 1,
          records: [entry('Science', 2, '0036-8075', '1095-9203')],
          exact: [],
        },
        empty('Womenʼs Review'),
      ]);
      expect(identifiesOne(result)).toBe(false);
    });

    it('stops at the exact name', async () => {
      crossrefHolds({
        'Women’s Health': [PHILOSOPHY],
        'Women s Health': [HISTORY, WOMENS_HEALTH],
      });
      const result = await identify('Women’s Health');

      expect(queries()).toEqual(['Women’s Health', 'Women s Health']);
      expect(result.spellings).toMatchObject([
        { kind: 'read', exact: [{ position: 2, id: '1745-5057' }] },
        ...unread('Womens Health', 'Womenʼs Health'),
      ]);
      expect(identifiesOne(result)).toBe(false);
    });

    it('checks nothing against a record with the exact name', async () => {
      crossrefHolds({ 'Women’s Health': [journal('Women’s Health', '2162-9986')] });
      const result = await identify('Women’s Health');

      expect(queries()).toEqual(['Women’s Health']);
      expect(result.spellings).toEqual(unread('Women s Health', 'Womens Health', 'Womenʼs Health'));
      expect(identifiesOne(result)).toBe(true);
    });

    it('counts a funder’s alternate name as its exact name', async () => {
      const bc = {
        id: '100012285',
        name: 'BCCH Research Institute',
        'alt-names': ["BC Children's Hospital"],
      };
      crossrefHolds({ "BC Children's Hospital": [bc] });
      const result = await funders("BC Children's Hospital", { mustIdentify: true });

      expect(queries()).toEqual(["BC Children's Hospital"]);
      expect(identifiesOne(result)).toBe(true);
    });

    it.each([
      [
        'one ISSN of several',
        journal('Women’s Review', '1111-1111', '2222-2222'),
        journal('Womens Review of Books', '3333-3333', '2222-2222'),
      ],
      [
        'a title and publisher, with no ISSN registered',
        { title: 'Women’s Review Annual', publisher: 'Ewha &amp; Sons', ISSN: [] },
        { title: 'Women’s  Review Annual', publisher: 'Ewha & Sons', ISSN: [] },
      ],
    ])('takes two journals sharing %s as one', async (_label, lone, again) => {
      crossrefHolds({ 'Women’s Reviews': [lone], 'Women s Reviews': [again] });
      const result = await identify('Women’s Reviews');

      expect(result.spellings?.[0]).toMatchObject({ kind: 'read', repeats: 1, records: [] });
      expect(identifiesOne(result)).toBe(true);
    });

    it.each([
      [
        'publishers',
        { title: 'Women’s Review Annual', publisher: 'Ewha', ISSN: [] },
        { title: 'Women’s Review Annual', publisher: 'JSTOR', ISSN: [] },
      ],
      [
        'ISSNs, one of them missing',
        journal('Women’s Review Annual', '1111-1111'),
        { title: 'Women’s Review Annual', ISSN: [] },
      ],
      ['nothing to tell them by', { ISSN: [] }, { ISSN: [] }],
    ])('takes two journals with different %s as two', async (_label, lone, other) => {
      crossrefHolds({ 'Women’s Reviews': [lone], 'Women s Reviews': [other] });
      expect(identifiesOne(await identify('Women’s Reviews'))).toBe(false);
    });

    it('takes a funder with the same registry ID as one', async () => {
      const lone = { id: '100011775', name: 'BC Children’s Hospital Foundation' };
      const again = { ...lone, 'alt-names': ["BC Children's Hospital Foundation"] };
      crossrefHolds({ 'BC Children’s Hospital': [lone], "BC Children's Hospital": [again] });
      expect(identifiesOne(await funders('BC Children’s Hospital', { mustIdentify: true }))).toBe(
        true,
      );
    });

    it('checks the common spelling alone once the query matched several', async () => {
      crossrefHolds({
        'Women’s Health': listOf(3, {}),
        'Women s Health': [WOMENS_HEALTH],
        'Womens Health': [HISTORY],
      });
      const result = await identify('Women’s Health');

      expect(queries()).toEqual(['Women’s Health', 'Women s Health']);
      expect(identifiesOne(result)).toBe(false);
    });

    it('says how many matches of a spelling it did not read', async () => {
      crossrefHolds({
        'Revue d’histoire': [PHILOSOPHY],
        'Revue d histoire': { total: 271, records: listOf(200, {}) },
      });
      const [spaced] = (await identify('Revue d’histoire')).spellings ?? [];

      expect(spaced).toMatchObject({ kind: 'read', totalResults: 271, repeats: 0 });
      expect(spaced?.kind === 'read' && spaced.records).toHaveLength(200);
    });

    it('sends five name searches at most, and names the spelling left over', async () => {
      crossrefHolds({ 'Women‘s Newborns': [PHILOSOPHY] });
      const result = await identify('Women‘s & Newborns');

      expect(queries()).toEqual([
        'Women‘s & Newborns',
        'Women‘s Newborns',
        'Women’s Newborns',
        'Women s Newborns',
        'Womens Newborns',
      ]);
      expect(result.spellings?.at(-1)).toEqual({ kind: 'unread', query: 'Womenʼs Newborns' });
    });

    it('changes the apostrophe alone beside initials', async () => {
      const lone = { id: '501100000001', name: "US Women's Health Fund" };
      crossrefHolds({ "US Women's Health": [lone] });
      await funders("U.S. Women's Health", { mustIdentify: true });

      expect(queries()).toEqual([
        "U.S. Women's Health",
        "US Women's Health",
        'US Women’s Health',
        'US Womens Health',
        'US Women s Health',
      ]);
    });
  });

  it('identifies nothing by a query that matched several, or none', () => {
    expect(identifiesOne({ totalResults: 2, items: [] })).toBe(false);
    expect(identifiesOne({ totalResults: 0, items: [] })).toBe(false);
    expect(identifiesOne({ totalResults: 1, items: [] })).toBe(true);
  });
});

describe('a side request Crossref answers with a 429', () => {
  /** Answers 429 to a request the first time it comes, and `answer` to it after that. */
  const secondTime = (answer: Response) => {
    let asked = 0;
    return () =>
      ++asked === 1 ? new Response('no', { status: 429, headers: { 'retry-after': '2' } }) : answer;
  };

  it('is a respelling asked for again', async () => {
    const named = journal('Women’s Health', '0028-0836');
    crossrefHolds({ 'Women’s Health': secondTime(entityList([named])) });
    const call = journals("Women's Health");
    await vi.advanceTimersByTimeAsync(2_000);

    expect(await call).toMatchObject({
      totalResults: 1,
      items: [named],
      respelling: { kind: 'matched', query: 'Women’s Health' },
    });
    expect(queries()).toEqual(["Women's Health", 'Women’s Health', 'Women’s Health']);
  });

  it('is the read for an exact name asked for again', async () => {
    const list = listOf(200, { 164: SCIENCE });
    const read = secondTime(entityList(list, 16_696));
    crossrefHolds({
      Science: (request) =>
        new URL(request.url).searchParams.get('rows') === '200'
          ? read()
          : entityList(list.slice(0, 10), 16_696),
    });
    const call = journals('Science');
    await vi.advanceTimersByTimeAsync(2_000);

    expect((await call).exact).toEqual({
      kind: 'found',
      matches: [{ position: 164, name: 'Science', id: '0036-8075' }],
    });
    expect(queries()).toEqual(['Science', 'Science', 'Science']);
  });
});

describe('a side request Crossref fails', () => {
  const status = (code: number, headers?: Record<string, string>) => () =>
    new Response('no', { status: code, ...(headers && { headers }) });
  const FAILURES: [string, (request: Request) => unknown][] = [
    ['stalls', hang],
    ['answers 429 with a wait past the window', status(429, { 'retry-after': '11' })],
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
        respelling: {
          kind: 'unchecked',
          query: 'Women’s Health',
          untried: ['Women s Health', 'Womens Health', 'Womenʼs Health'],
          tried: [],
        },
      });
      expect(queries()).toEqual(["Women's Health", 'Women’s Health']);
    },
  );

  it('keeps what the first respelling settled when the second goes unanswered', async () => {
    crossrefHolds({ 'Women s Health': status(503) });
    expect((await journals("Women's Health")).respelling).toEqual({
      kind: 'unchecked',
      query: 'Women s Health',
      untried: ['Womens Health', 'Womenʼs Health'],
      tried: ['Women’s Health'],
    });
  });

  it.each(FAILURES)(
    'keeps a lone match, and reads the spellings after it, when a check %s',
    async (_label, fail) => {
      const lone = journal('Women’s Philosophy Review', '1369-4324');
      crossrefHolds({
        'Women’s Review': [lone],
        'Women s Review': fail,
        'Womens Review': [SCIENCE],
      });
      const call = journals('Women’s Review', { mustIdentify: true });
      await vi.advanceTimersByTimeAsync(10_000);

      const result = await call;
      expect(result).toMatchObject({ totalResults: 1, items: [lone] });
      expect(result.spellings).toMatchObject([
        { kind: 'unanswered', query: 'Women s Review' },
        { kind: 'read', query: 'Womens Review', records: [{ name: 'Science' }] },
        { kind: 'read', query: 'Womenʼs Review', records: [] },
      ]);
    },
  );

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

  it('holds the page for one window of the read and no longer', async () => {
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

  it('leaves the works list one whole request under a raised CROSSREF_TIMEOUT_MS', async () => {
    vi.mocked(getServerConfig).mockReturnValueOnce({
      mailto: undefined,
      baseUrl: 'https://api.crossref.test',
      timeoutMs: 40_000,
      clampLimits: true,
      normalizeInputs: true,
      retractionReasons: false,
    });
    service = new CrossrefService();
    const lone = journal('Women’s Philosophy Review', '1369-4324');
    crossrefHolds({ 'Women’s Review': [lone], 'Women s Review': hang });
    http.route({
      match: /^https:\/\/api\.crossref\.test\/works\?/,
      respond: answerAfter(39_000, () => workList([{ DOI: '10.1000/a' }])),
    });

    const ctx = createMockContext();
    const scope = { deadline: service.openCall() };
    const works = service
      .searchJournals({ query: 'Women’s Review', rows: 10, mustIdentify: true }, ctx, scope)
      .then(() => service.getJournalWorks(['1369-4324'], { rows: 10, offset: 0 }, ctx, scope))
      .catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(50_000);

    expect(queries()).toContain('Women s Review');
    expect(await works).toMatchObject({ totalResults: 1, items: [{ DOI: '10.1000/a' }] });
  });

  it('still fails the call when the query as typed is what fails', async () => {
    crossrefHolds({ Science: () => Response.json({ status: 'ok', message: {} }) });
    await expect(journals('Science')).rejects.toMatchObject({
      data: { reason: 'malformed_response' },
    });
  });
});
