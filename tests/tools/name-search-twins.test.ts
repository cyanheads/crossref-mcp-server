/**
 * @fileoverview What crossref_search_journals and crossref_search_funders share, driven over both:
 * the inputs a call sends and does not use, the works-list row and its paging text, and the
 * deadline one call's requests run under. The real tool definitions and the real
 * `CrossrefService` run behind a fetch fake, so an assertion here covers the request that left the
 * server and both surfaces a client reads. Rows are cut from Crossref's own answers (2026-12-21).
 * @module tests/tools/name-search-twins.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { createFetchMock, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderedText } from '../helpers/content.js';
import {
  answerAfter,
  entityList,
  hang,
  singleRecord,
  type ToolResult,
  textOf,
  workList,
} from '../helpers/crossref-responses.js';

vi.mock('@/config/server-config.js', () => ({
  getServerConfig: vi.fn().mockReturnValue({
    mailto: 'test@example.com',
    baseUrl: 'https://api.crossref.test',
    timeoutMs: 10_000,
    clampLimits: true,
  }),
}));

import { searchFundersTool } from '@/mcp-server/tools/definitions/search-funders.tool.js';
import { searchJournalsTool } from '@/mcp-server/tools/definitions/search-journals.tool.js';
import { initCrossrefService } from '@/services/crossref/crossref-service.js';

const at = (path: string) => (request: Request) => {
  const url = new URL(request.url);
  return url.origin === 'https://api.crossref.test' && url.pathname === path;
};

/** Both tools, with one record each by ID and by name, and the route its works list reads. */
const TOOLS = [
  {
    name: 'crossref_search_journals',
    definition: searchJournalsTool,
    idInput: 'issn',
    searchBy: 'title',
    byId: { issn: '0031-9007' },
    record: { title: 'Physical Review Letters', ISSN: ['0031-9007', '1079-7114'] },
    recordRoute: at('/journals/0031-9007'),
    listRoute: at('/journals'),
    worksRoute: at('/works'),
    listKey: 'journals',
    worksKey: 'recentWorks',
    noMatch: 'No journals matched the query.',
  },
  {
    name: 'crossref_search_funders',
    definition: searchFundersTool,
    idInput: 'funder_doi',
    searchBy: 'name',
    byId: { funder_doi: '100000001' },
    record: { id: '100000001', name: 'Physical Review Letters', 'replaced-by': [], replaces: [] },
    recordRoute: at('/funders/100000001'),
    listRoute: at('/funders'),
    worksRoute: at('/funders/100000001/works'),
    listKey: 'funders',
    worksKey: 'fundedWorks',
    noMatch: 'No funders matched the query.',
  },
] as const;

const AND = new Intl.ListFormat('en', { type: 'conjunction' });

/** Both queries name the record exactly, so a name search needs no further request. */
const QUERY = 'Physical Review Letters';

const http = createFetchMock();

beforeEach(() => {
  http.reset();
  http.install();
  initCrossrefService();
});

afterEach(() => {
  http.restore();
});

type Structured = Record<string, unknown> & { notice?: string };

function structuredOf(result: ToolResult): Structured {
  expect(result.isError, textOf(result)).toBeFalsy();
  return result.structuredContent as Structured;
}

/** The notice, which `content[]` carries once and reads as the same characters. */
function noticeOf(result: ToolResult): string | undefined {
  const { notice } = structuredOf(result);
  if (notice !== undefined) expect(renderedText(textOf(result)).split(notice)).toHaveLength(2);
  return notice;
}

const errorOf = (result: ToolResult) =>
  (result.structuredContent as { error?: { message: string; data?: Record<string, unknown> } })
    .error;

/** Two rows as Crossref lists them, `created` running newest first. */
const ROWS = [
  {
    DOI: '10.1103/wb86-fl7v',
    title: ['Density-protected states in active matter under virtual confinement'],
    type: 'journal-article',
    created: { 'date-time': '2026-12-21T21:10:33Z', timestamp: 1_797_887_433_000 },
    published: { 'date-parts': [[2026, 12, 21]] },
    'is-referenced-by-count': 0,
  },
  {
    DOI: '10.1103/nrl2-s9f7',
    title: ['Spectral invariance and exceptional-point robustness under interlayer sliding'],
    type: 'journal-article',
    created: { 'date-time': '2026-12-21T21:09:31Z', timestamp: 1_797_887_371_000 },
    published: { 'date-parts': [[2026, 12, 21]] },
    'is-referenced-by-count': 0,
  },
];

const OFFSET_WALK =
  'Offset pages can repeat or skip works that share a publication date; works_cursor="*" reads the whole list without repeats, newest registered first.';

describe.each(TOOLS)('$name inputs a call does not use', (tool) => {
  const UNREAD_OFFSET =
    'The works list was not read, so works_offset was ignored; include_works: true returns it.';
  const UNREAD_CURSOR =
    'The works list was not read, so works_cursor was ignored; include_works: true returns it.';
  const UNREAD_BOTH =
    'The works list was not read, so works_offset and works_cursor were ignored; include_works: true returns it, paged by one of the two.';
  const QUERY_IGNORED = `query was ignored because ${tool.idInput} was set; leave ${tool.idInput} out to search by ${tool.searchBy}.`;

  beforeEach(() => {
    http.route({ match: tool.recordRoute, respond: () => singleRecord(tool.record) });
    http.route({ match: tool.listRoute, respond: () => entityList([tool.record]) });
    http.route({ match: tool.worksRoute, respond: () => workList(ROWS, 500, 'next') });
  });

  const run = (input: Record<string, unknown>) => runToolContract(tool.definition, input as never);

  it.each([
    ['works_cursor on an ID lookup', { ...tool.byId, works_cursor: '*' }, UNREAD_CURSOR],
    ['works_offset on a name query', { query: QUERY, works_offset: 50 }, UNREAD_OFFSET],
    ['both', { query: QUERY, works_offset: 50, works_cursor: '*' }, UNREAD_BOTH],
    ['query beside the ID', { ...tool.byId, query: 'nature' }, QUERY_IGNORED],
    [
      'query beside the ID and a works cursor',
      { ...tool.byId, query: 'nature', works_cursor: '*' },
      `${UNREAD_CURSOR} ${QUERY_IGNORED}`,
    ],
  ])('names %s in notice and returns the same record', async (_label, input, notice) => {
    const plain = structuredOf(await run(tool.idInput in input ? tool.byId : { query: QUERY }));
    const { notice: said, ...rest } = structuredOf(await run(input));

    expect(said).toBe(notice);
    expect(rest[tool.listKey]).toHaveLength(1);
    expect(rest).not.toHaveProperty(tool.worksKey);
    expect(rest).toEqual(plain);
  });

  it('sends one request for each, the works list unread', async () => {
    noticeOf(await run({ ...tool.byId, query: 'nature', works_offset: 50, works_cursor: '*' }));
    expect(http.calls).toHaveLength(1);
    expect(tool.recordRoute(http.calls[0]?.request as Request)).toBe(true);
  });

  it('leads the notice, ahead of the page-size clamp', async () => {
    const notice = noticeOf(await run({ query: QUERY, works_offset: 50, rows: 1001 }));
    expect(notice).toBe(
      `${UNREAD_OFFSET} rows 1001 is above the per-call cap of 1000, so 1000 was applied.`,
    );
  });

  it('says so on a page that matched nothing', async () => {
    http.reset();
    http.route({ match: tool.listRoute, respond: () => entityList([], 0) });

    const notice = noticeOf(await run({ query: 'zzzqqq', works_cursor: '*' })) ?? '';
    expect(notice.startsWith(`${UNREAD_CURSOR} `)).toBe(true);
    expect(notice).toContain(tool.noMatch);
  });

  it.each([
    ['defaults and blanks', { query: '  ', works_offset: 0, works_cursor: ' ' }],
    ['nothing else', {}],
  ])('adds nothing for %s', async (_label, input) => {
    expect(noticeOf(await run({ ...tool.byId, ...input }))).toBeUndefined();
  });

  it.each([{ works_cursor: '*' }, { works_offset: 0 }])(
    'adds nothing when include_works reads the list: %j',
    async (paging) => {
      const result = await run({ ...tool.byId, include_works: true, ...paging });
      expect(noticeOf(result)).toBeUndefined();
      expect(structuredOf(result)[tool.worksKey]).toHaveLength(2);
    },
  );

  it('keeps the query sentence, and no paging sentence, with include_works', async () => {
    const result = await run({ ...tool.byId, query: 'nature', include_works: true });
    expect(noticeOf(result)).toBe(QUERY_IGNORED);
  });

  it('says in each description when the input is not used', () => {
    const { shape } = tool.definition.input;
    expect(shape.works_offset.description).toContain('Not used without include_works');
    expect(shape.works_cursor.description).toContain('Not used without include_works');
    const id = (shape as Record<string, { description?: string }>)[tool.idInput];
    expect(id?.description).toMatch(/takes precedence over query/i);
    expect(tool.definition.enrichment?.notice?.description).toContain('an input that was not used');
  });
});

describe.each(TOOLS)('$name works pages read by offset', (tool) => {
  beforeEach(() => {
    http.route({ match: tool.recordRoute, respond: () => singleRecord(tool.record) });
  });

  const page = (total: number, input: Record<string, unknown>, rows: unknown[] = ROWS) => {
    http.route({ match: tool.worksRoute, respond: () => workList(rows, total, 'next') });
    return runToolContract(tool.definition, {
      ...tool.byId,
      include_works: true,
      rows: 2,
      ...input,
    } as never);
  };

  it.each([
    ['the second page of three', 6, { works_offset: 2 }],
    ['the last page of two', 4, { works_offset: 2 }],
  ])('says on %s that a walk can repeat or skip works', async (_label, total, input) => {
    expect(noticeOf(await page(total, input))).toBe(OFFSET_WALK);
  });

  it.each([
    ['a first page', 6, {}],
    ['a cursor page', 6, { works_cursor: '*' }],
  ])('adds nothing on %s', async (_label, total, input) => {
    expect(noticeOf(await page(total, input))).toBeUndefined();
  });

  it('leaves it off a page that carries the ceiling notice, which names the same route', async () => {
    const notice = noticeOf(await page(20_000, { works_offset: 9_998 }));
    expect(notice).toContain('This is the last works page reachable by works_offset');
    expect(notice).toContain('works_cursor="*"');
    expect(notice).not.toContain('can repeat or skip');
  });

  it('leaves it off a page past the end, which returned no works', async () => {
    const notice = noticeOf(await page(4, { works_offset: 10 }, []));
    expect(notice).toContain('works_offset 10 is past the end');
    expect(notice).not.toContain('can repeat or skip');
  });

  it('follows every other caveat of the page', async () => {
    const notice = noticeOf(await page(4000, { works_offset: 2, rows: 1001 }));
    expect(notice).toBe(
      `rows 1001 is above the per-call cap of 1000, so 1000 was applied. ${OFFSET_WALK}`,
    );
  });

  it('names the cursor walk, and no offset walk, as the whole list', () => {
    const { input, enrichment, description } = tool.definition;
    expect(description).toContain(
      'can repeat or skip works; works_cursor="*" reads the whole list',
    );
    for (const text of [
      input.shape.works_offset.description,
      enrichment?.nextWorksOffset?.description,
    ]) {
      expect(text).toContain('can repeat or skip works that share a publication date');
    }
    expect(input.shape.works_offset.description).toContain('works_cursor');
    expect(input.shape.works_cursor.description).toContain('without repeats');
    expect(enrichment?.notice?.description).toContain('can repeat or skip');
  });

  it('describes neither walk by what Crossref refuses upstream', () => {
    const { input, description } = tool.definition;
    for (const text of [description, input.shape.works_cursor.description]) {
      expect(text).toContain('registered');
      expect(text).not.toContain('does not walk');
    }
  });
});

describe.each(TOOLS)('$name works-list rows', (tool) => {
  const works = async (rows: unknown[], input: Record<string, unknown> = {}) => {
    http.route({ match: tool.recordRoute, respond: () => singleRecord(tool.record) });
    http.route({ match: tool.worksRoute, respond: () => workList(rows, rows.length, 'next') });
    const result = await runToolContract(tool.definition, {
      ...tool.byId,
      include_works: true,
      ...input,
    } as never);
    return {
      rows: structuredOf(result)[tool.worksKey] as Array<Record<string, unknown>>,
      lines: textOf(result).split('\n'),
    };
  };

  /** Deposited with a blank title: its only title is the original one. */
  const BLANK_TITLE = {
    DOI: '10.5980/jpnjurol.91.396_1',
    title: [''],
    'original-title': ['転移性腎細胞癌における第9,17染色体数異常の検討'],
    type: 'journal-article',
    created: { 'date-time': '2017-04-06T22:27:30Z', timestamp: 1_491_517_650_000 },
    published: { 'date-parts': [[2000]] },
    'is-referenced-by-count': 0,
  };

  it('heads a row whose title is blank by its original title, labelled, on both surfaces', async () => {
    const { rows, lines } = await works([BLANK_TITLE]);

    expect(rows).toEqual([
      {
        doi: '10.5980/jpnjurol.91.396_1',
        originalTitle: '転移性腎細胞癌における第9,17染色体数異常の検討',
        type: 'journal-article',
        published: { year: 2000 },
        created: '2017-04-06T22:27:30Z',
        isReferencedByCount: 0,
      },
    ]);
    expect(lines).toContain(
      '- **転移性腎細胞癌における第9,17染色体数異常の検討 (original title)** (2000) | Cited: 0',
    );
    expect(lines).toContain(
      '  DOI: 10.5980/jpnjurol.91.396_1 | Type: journal-article | Registered: 2017-04-06T22:27:30Z',
    );
  });

  it('carries an original title beside a title it differs from, and drops one that repeats it', async () => {
    const { rows, lines } = await works([
      { DOI: '10.5555/a', title: ['A study'], 'original-title': ['Eine Studie'] },
      { DOI: '10.5555/b', title: ['Same'], 'original-title': ['Same'] },
      { DOI: '10.5555/c', title: [''], 'original-title': [''] },
      { DOI: '10.5555/d' },
    ]);

    expect(rows).toEqual([
      { doi: '10.5555/a', title: 'A study', originalTitle: 'Eine Studie' },
      { doi: '10.5555/b', title: 'Same' },
      { doi: '10.5555/c' },
      { doi: '10.5555/d' },
    ]);
    expect(lines).toContain('- **A study**');
    expect(lines).toContain('  Original title: Eine Studie');
    expect(lines).toContain('- **10.5555/c**');
    expect(lines.filter((line) => line.includes('Original title'))).toHaveLength(1);
  });

  it('gives each row of a cursor page its registration time, newest first', async () => {
    const { rows, lines } = await works(ROWS, { works_cursor: '*' });

    expect(rows.map((row) => row.created)).toEqual([
      '2026-12-21T21:10:33Z',
      '2026-12-21T21:09:31Z',
    ]);
    expect(lines).toContain(
      '  DOI: 10.1103/wb86-fl7v | Type: journal-article | Registered: 2026-12-21T21:10:33Z',
    );
    expect(tool.definition.input.shape.works_cursor.description).toContain('created');
  });

  it('asks Crossref for the fields a row reads', async () => {
    await works(ROWS);
    const sent = http.calls.map((call) => new URL(call.request.url).searchParams.get('select'));
    expect(sent.at(-1)).toBe(
      'DOI,title,original-title,type,created,published,published-print,published-online,is-referenced-by-count',
    );
  });
});

describe.each(TOOLS)('$name under one call deadline', (tool) => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** How long the call took on the fake clock, and what it settled to. */
  async function settle(input: Record<string, unknown>) {
    const started = Date.now();
    let ended: number | undefined;
    const call = runToolContract(tool.definition, input as never).then((result) => {
      ended = Date.now();
      return result;
    });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(ended, 'the call settled').toBeDefined();
    return { elapsedMs: (ended ?? 0) - started, result: await call };
  }

  const inTurn = (...answers: Array<(request: Request) => Response | Promise<Response>>) => {
    let next = 0;
    return (request: Request) =>
      (answers[Math.min(next++, answers.length - 1)] as (typeof answers)[number])(request);
  };

  const busy = () => new Response('busy', { status: 503 });

  it('settles inside 60 s with every upstream request stalled', async () => {
    http.route({ match: () => true, respond: hang });

    const { elapsedMs, result } = await settle({ query: "Women's Health", include_works: true });

    expect(elapsedMs).toBeLessThan(60_000);
    expect(errorOf(result)?.data).toMatchObject({ reason: 'request_timeout' });
  });

  it('ends a slow record and a failing works list together at 50 s', async () => {
    // The record answers on its third attempt at about 24 s; the works list then only ever
    // answers 503 near the end of each attempt window.
    http.route({
      match: tool.recordRoute,
      respond: inTurn(
        answerAfter(9_500, busy),
        answerAfter(9_500, busy),
        answerAfter(1_500, () => singleRecord(tool.record)),
      ),
    });
    http.route({ match: tool.worksRoute, respond: answerAfter(9_900, busy) });

    const { elapsedMs, result } = await settle({ ...tool.byId, include_works: true });

    expect(result.isError).toBe(true);
    expect(elapsedMs).toBeGreaterThan(40_000);
    expect(elapsedMs).toBeLessThanOrEqual(50_000);
    expect(http.calls.some((call) => tool.worksRoute(call.request))).toBe(true);
  });

  it('ends the longest chain, two respellings and a works list after a slow query, at 50 s', async () => {
    // The typed query totals 0 on its third attempt at about 24 s, the respellings answer at
    // about 33 s and 43 s, and the works list only ever answers 503.
    http.route({
      match: tool.listRoute,
      respond: inTurn(
        answerAfter(9_500, busy),
        answerAfter(9_500, busy),
        answerAfter(1_500, () => entityList([], 0)),
        answerAfter(9_500, () => entityList([], 0)),
        answerAfter(9_500, () => entityList([tool.record])),
      ),
    });
    http.route({ match: tool.worksRoute, respond: answerAfter(6_000, busy) });

    const { elapsedMs, result } = await settle({
      query: "Women's & Children's Health",
      include_works: true,
    });

    expect(http.calls.filter((call) => tool.listRoute(call.request))).toHaveLength(5);
    expect(http.calls.some((call) => tool.worksRoute(call.request))).toBe(true);
    expect(result.isError).toBe(true);
    expect(elapsedMs).toBeGreaterThan(45_000);
    expect(elapsedMs).toBeLessThanOrEqual(50_000);
  });
});

describe('crossref_search_journals subjects', () => {
  it('returns a record that carries subjects upstream without them, on both surfaces', async () => {
    http.route({
      match: at('/journals/0028-0836'),
      respond: () =>
        singleRecord({
          title: 'Nature',
          ISSN: ['0028-0836'],
          subjects: [{ name: 'Multidisciplinary', ASJC: 1000 }],
        }),
    });

    const result = await runToolContract(searchJournalsTool, { issn: '0028-0836' });

    expect(structuredOf(result).journals).toEqual([{ title: 'Nature', issn: ['0028-0836'] }]);
    expect(textOf(result)).not.toMatch(/subjects|Multidisciplinary/i);
    expect(searchJournalsTool.output.shape.journals.element.shape).not.toHaveProperty('subjects');
    expect(searchJournalsTool.description).not.toMatch(/subject/i);
  });
});

describe.each(TOOLS)('$name text', (tool) => {
  /** Every string the tool lists for a client: descriptions, `when`, and recoveries. */
  function texts(value: unknown, seen = new Set<unknown>()): string[] {
    if (typeof value === 'string') return [value];
    if (value === null || typeof value !== 'object' || seen.has(value)) return [];
    seen.add(value);
    return Object.values(value).flatMap((child) => texts(child, seen));
  }
  const { description, errors, input, output, enrichment } = tool.definition;
  const own = (errors ?? []).filter((entry) => !('thrownBy' in entry));

  it('names no endpoint, HTTP status, or environment variable', () => {
    const listed = texts([
      description,
      own,
      z.toJSONSchema(input),
      z.toJSONSchema(output),
      z.toJSONSchema(z.object(enrichment)),
    ]);
    expect(listed.length).toBeGreaterThan(40);
    for (const text of listed) {
      expect(text).not.toMatch(
        /HTTP \d|\breturned \d{3}\b|\/(?:works|journals|funders)\b|CROSSREF_|\bselect=/,
      );
    }
  });
});

describe('crossref_search_journals issn', () => {
  it('advertises a pattern that takes the lowercase check digit Crossref takes', async () => {
    const { properties } = z.toJSONSchema(searchJournalsTool.input) as unknown as {
      properties: { issn: { anyOf: Array<{ pattern?: string }> } };
    };
    const pattern = new RegExp(properties.issn.anyOf.find((arm) => arm.pattern)?.pattern ?? '$^');
    for (const issn of ['1465-993x', '1465-993X', '1465993x']) expect(issn).toMatch(pattern);
    for (const issn of ['1465-993y', 'x465-9933', '1465-993xx']) expect(issn).not.toMatch(pattern);

    http.route({
      match: at('/journals/1465-993x'),
      respond: () => singleRecord({ title: 'Respiratory Research', ISSN: ['1465-993X'] }),
    });
    const result = await runToolContract(searchJournalsTool, { issn: '1465-993x' });
    expect(structuredOf(result).journals).toEqual([
      { title: 'Respiratory Research', issn: ['1465-993X'] },
    ]);
  });
});

/**
 * How a name search went, from the service to both surfaces. Which respellings are tried and what
 * counts as the same name are the service's own tests; these show each tool says what it was told.
 */
describe.each(TOOLS)('$name name searches', (tool) => {
  const run = (input: Record<string, unknown>) => runToolContract(tool.definition, input as never);
  const sent = () => http.calls.map((call) => new URL(call.request.url).searchParams.get('query'));

  /** Answer the name route by query, and its 200-row read apart from the page. */
  const names = (answer: (query: string | null, rows: string | null) => Response) =>
    http.route({
      match: tool.listRoute,
      respond: (request) => {
        const { searchParams } = new URL(request.url);
        return answer(searchParams.get('query'), searchParams.get('rows'));
      },
    });

  const named = (name: string, id: number) =>
    tool.listKey === 'journals'
      ? { title: name, ISSN: [`0000-00${String(id).padStart(2, '0')}`] }
      : { id: String(100_000_000 + id), name, 'replaced-by': [], replaces: [] };
  /** `count` records that only contain the name searched for. */
  const near = (count: number) =>
    Array.from({ length: count }, (_, i) => named(`Letters in Physics ${i}`, i));
  const exactId = tool.listKey === 'journals' ? 'ISSN 0000-0042' : '100000042';

  const RESPELLED = {
    journals: {
      typed: "Women's Health",
      matched: 'Women’s Health',
      sentence: '"Women\'s Health" matched nothing as typed, so "Women’s Health" was searched.',
      unread:
        'Titles registered as "Women s Health", "Womens Health", or "Womenʼs Health" were not searched.',
    },
    funders: {
      typed: 'Alzheimer’s Association',
      matched: "Alzheimer's Association",
      sentence:
        '"Alzheimer’s Association" matched nothing as typed, so "Alzheimer\'s Association" was searched.',
      unread:
        'Names registered as "Alzheimers Association" or "Alzheimer s Association" were not searched.',
    },
  }[tool.listKey];

  it('reads the works of the one record a respelled query matched, and says which query', async () => {
    const typed = 'Physical Review & Letters';
    names((query) => (query === QUERY ? entityList([tool.record]) : entityList([], 0)));
    http.route({ match: tool.worksRoute, respond: () => workList(ROWS) });

    const result = await run({ query: typed, include_works: true });

    expect(structuredOf(result)[tool.worksKey]).toHaveLength(2);
    expect(noticeOf(result)).toBe(
      `"${typed}" matched nothing as typed, so "${QUERY}" was searched.`,
    );
    expect(sent()).toEqual([typed, QUERY, null]);
  });

  it('orders the notice: unused input, respelling, exact match, spellings left unread', async () => {
    names((query, rows) => {
      if (query !== RESPELLED.matched) return entityList([], 0);
      return rows === '200'
        ? entityList([...near(41), named(RESPELLED.matched, 42)], 60)
        : entityList(near(10), 60);
    });

    const notice = noticeOf(await run({ query: RESPELLED.typed, works_cursor: '*' }));

    expect(notice).toBe(
      [
        'The works list was not read, so works_cursor was ignored; include_works: true returns it.',
        RESPELLED.sentence,
        `"${RESPELLED.matched}" (${exactId}) is match 42 — pass ${tool.idInput} to read it.`,
        RESPELLED.unread,
      ].join(' '),
    );
  });

  it('keeps the respelling on a page past the end of what it matched', async () => {
    names((query) => (query === RESPELLED.matched ? entityList([], 33) : entityList([], 0)));

    const notice = noticeOf(await run({ query: RESPELLED.typed, offset: 40 })) ?? '';

    expect(notice.startsWith(RESPELLED.sentence)).toBe(true);
    expect(notice).toContain('Offset 40 is past the end of this result list — 33');
  });

  it('names the exact matches in the ambiguity error, in the message and the data', async () => {
    names((_query, rows) =>
      rows === '200' ? entityList([...near(41), named(QUERY, 42)], 60) : entityList(near(2), 60),
    );

    const result = await run({ query: QUERY, include_works: true, rows: 2 });

    expect(result.isError).toBe(true);
    const error = errorOf(result);
    expect(error?.data?.reason).toBe(`ambiguous_${tool.listKey.slice(0, -1)}`);
    const exact = `"${QUERY}" (${exactId}) is match 42`;
    expect(error?.message).toContain(exact);
    expect(renderedText(textOf(result))).toContain(exact);
    const { candidates, matchedTotal } = (error?.data ?? {}) as {
      candidates: Array<{ match?: number }>;
      matchedTotal: number;
    };
    expect(matchedTotal).toBe(60);
    expect(candidates).toHaveLength(3);
    expect(candidates.at(-1)).toMatchObject({ match: 42 });
    expect(tool.worksRoute(http.calls.at(-1)?.request as Request)).toBe(false);
  });

  it('says what a match needs when nothing matched, and nothing about an ID', async () => {
    names(() => entityList([], 0));

    const notice = noticeOf(await run({ query: 'zzzqqq' })) ?? '';

    expect(sent()).toEqual(['zzzqqq']);
    expect(notice).toContain(tool.noMatch);
    expect(notice).toContain('Accents and apostrophes must match');
    expect(notice).not.toMatch(/issn|registry ID/i);
  });

  it('renders a deposited name in the notice as deposited, asterisks included', async () => {
    const name = 'Radiation Oncology*Biology*Physics';
    names((_query, rows) =>
      rows === '200' ? entityList([...near(41), named(name, 42)], 60) : entityList(near(10), 60),
    );

    const result = await run({ query: name });

    expect(noticeOf(result)).toContain(`"${name}" (${exactId}) is match 42`);
  });

  it('describes the respelling and the exact match', () => {
    const notice = tool.definition.enrichment?.notice?.description;
    expect(notice).toContain('respelled');
    expect(notice).toContain('exact');
    expect(tool.definition.input.shape.query.description).toContain('Accents');
  });
});

/**
 * A name whose apostrophe Crossref holds in several spellings, one query finding the records of
 * one. Titles, IDs, and which spelling holds what are Crossref's own (2026-12-25).
 */
const SPELLED = {
  journals: {
    typed: "Children's Literature",
    /** The spelling that answers, with the one record it holds. */
    answering: 'Children’s Literature',
    lone: { title: 'History of Education & Children’s Literature', ISSN: ['1971-1093'] },
    loneId: '1971-1093',
    /** The other common spelling, and what it holds. */
    other: 'Children s Literature',
    exact: { title: 'Children s Literature', ISSN: ['1543-3374'] },
    exactId: '1543-3374',
    near: { title: 'Children s Literature in Education', ISSN: ['0045-6713', '1573-1693'] },
    nearId: '0045-6713',
    rare: ['Childrens Literature', 'Childrenʼs Literature'],
    respelled:
      '"Children\'s Literature" matched nothing as typed, so "Children’s Literature" was searched. ',
    recordId: (id: string) => `ISSN ${id}`,
    exactLabel: 'Exact title',
    candidate: (title: string, issn: string) => ({ title, issn }),
    notRead: 'Titles registered as',
    many: 'journals',
    one: 'journal',
    titled: 'titled',
  },
  funders: {
    typed: 'BC Children’s Hospital',
    answering: 'BC Children’s Hospital',
    lone: { id: '100011775', name: 'BC Children’s Hospital Foundation' },
    loneId: '100011775',
    other: "BC Children's Hospital",
    exact: { id: '100012285', name: "BC Children's Hospital", 'alt-names': ['BCCHR'] },
    exactId: '100012285',
    near: { id: '100020001', name: "BC Children's Hospital Auxiliary" },
    nearId: '100020001',
    rare: ['BC Childrens Hospital', 'BC Children s Hospital'],
    respelled: '',
    recordId: (id: string) => id,
    exactLabel: 'Exact name',
    candidate: (name: string, id: string) => ({ name, id }),
    notRead: 'Names registered as',
    many: 'funders',
    one: 'funder',
    titled: 'named',
  },
} as const;

describe.each(TOOLS)('$name with an apostrophe Crossref spells several ways', (tool) => {
  const spelled = SPELLED[tool.listKey];
  const { typed, answering, lone, other, exact, near, rare } = spelled;
  const nameOf = (record: object) =>
    ('title' in record ? record.title : (record as { name?: unknown }).name) as string;
  const run = (input: Record<string, unknown>) => runToolContract(tool.definition, input as never);
  const sent = () => http.calls.map((call) => new URL(call.request.url).searchParams.get('query'));
  /** The queries sent before any check: the one typed, and the one that answered. */
  const search = typed === answering ? [typed] : [typed, answering];
  const [rareOne, rareTwo] = rare;

  type Answering = (request: Request) => Response | Promise<Response>;
  /** Each query's records, a query not listed matching nothing, and the lone match's works. */
  const crossrefHolds = (
    holdings: Record<string, readonly unknown[] | Answering>,
    works: Answering = () => workList(ROWS),
  ) => {
    http.route({
      match: tool.listRoute,
      respond: (request) => {
        const { searchParams } = new URL(request.url);
        const held = holdings[searchParams.get('query') ?? ''] ?? [];
        if (typeof held === 'function') return held(request);
        const offset = Number(searchParams.get('offset') ?? 0);
        const rows = Number(searchParams.get('rows'));
        return entityList(held.slice(offset, offset + rows), held.length);
      },
    });
    http.route({
      match: at(tool.listKey === 'journals' ? '/works' : `/funders/${spelled.loneId}/works`),
      respond: works,
    });
  };

  it('refuses the works of a lone match when another spelling holds the exact name', async () => {
    crossrefHolds({ [answering]: [lone], [other]: [exact, near] });

    const result = await run({ query: typed, include_works: true, rows: 3 });

    expect(result.isError).toBe(true);
    const error = errorOf(result);
    expect(error?.data).toMatchObject({
      reason: `ambiguous_${spelled.one}`,
      candidates: [
        spelled.candidate(nameOf(lone), spelled.loneId),
        { ...spelled.candidate(nameOf(exact), spelled.exactId), match: 1, query: other },
        { ...spelled.candidate(nameOf(near), spelled.nearId), query: other },
      ],
      matchedTotal: 3,
    });
    const said = `include_works requires an unambiguous ${spelled.one}. The query matched 1 ${spelled.one}: "${nameOf(lone)}" (${spelled.loneId}). "${other}" matches 2 ${spelled.many}: "${nameOf(exact)}" (${spelled.exactId}), "${nameOf(near)}" (${spelled.nearId}). ${spelled.exactLabel}: "${nameOf(exact)}" (${spelled.recordId(spelled.exactId)}) is match 1 for "${other}". Re-run with ${tool.idInput} set to one of those`;
    expect(error?.message).toContain(said);
    expect(renderedText(textOf(result))).toContain(said);
    // The exact name ends the check, and no works list is read.
    expect(sent()).toEqual([...search, other]);
  });

  it('refuses it when another spelling holds only other names, every spelling read', async () => {
    crossrefHolds({ [answering]: [lone], [other]: [near] });

    const result = await run({ query: typed, include_works: true });

    expect(errorOf(result)?.data).toMatchObject({
      reason: `ambiguous_${spelled.one}`,
      candidates: [{}, { ...spelled.candidate(nameOf(near), spelled.nearId), query: other }],
      matchedTotal: 2,
    });
    expect(errorOf(result)?.message).toContain(`"${other}" matches 1 ${spelled.one}: `);
    expect(errorOf(result)?.message).not.toContain(spelled.exactLabel);
    expect(sent()).toEqual([...search, other, ...rare]);
  });

  it('holds the list of another spelling to rows, and keeps the exact name past it', async () => {
    const others = Array.from({ length: 30 }, (_, i) =>
      tool.listKey === 'journals'
        ? { title: `${other} ${i}`, ISSN: [`2000-00${10 + i}`] }
        : { id: `5011000001${10 + i}`, name: `${other} ${i}` },
    );
    crossrefHolds({ [answering]: [lone], [other]: [...others, exact] });

    const result = await run({ query: typed, include_works: true, rows: 2 });

    const { candidates, matchedTotal } = (errorOf(result)?.data ?? {}) as {
      candidates: object[];
      matchedTotal: number;
    };
    expect(candidates.map(nameOf)).toEqual(
      [lone, others[0], others[1], exact].map((r) => nameOf(r as object)),
    );
    expect(matchedTotal).toBe(32);
    const said = `"${other}" matches 31 ${spelled.many}; this lists 3 of them: `;
    expect(errorOf(result)?.message).toContain(said);
    expect(errorOf(result)?.message).toContain(
      `or narrow the query if the ${spelled.one} you want`,
    );
    expect(renderedText(textOf(result))).toContain(said);
  });

  it('refuses it on a record only a rare spelling holds', async () => {
    crossrefHolds({ [answering]: [lone], [rareTwo]: [near] });

    const result = await run({ query: typed, include_works: true });

    expect(errorOf(result)?.data).toMatchObject({ reason: `ambiguous_${spelled.one}` });
    expect(errorOf(result)?.message).toContain(`"${rareTwo}" matches 1 ${spelled.one}: `);
  });

  it('returns the works of a lone match no other spelling adds to', async () => {
    crossrefHolds({ [answering]: [lone] });

    const result = await run({ query: typed, include_works: true });

    expect(structuredOf(result)[tool.worksKey]).toHaveLength(2);
    expect(noticeOf(result) ?? '').toBe(spelled.respelled.trim());
    expect(sent()).toEqual([...search, other, ...rare, null]);
    expect(http.calls.length).toBeLessThanOrEqual(6);
  });

  it('takes the same record under another spelling as the one match it is', async () => {
    crossrefHolds({ [answering]: [lone], [other]: [lone], [rareOne]: [lone] });

    const result = await run({ query: typed, include_works: true });

    expect(structuredOf(result)[tool.worksKey]).toHaveLength(2);
    expect(noticeOf(result) ?? '').toBe(spelled.respelled.trim());
  });

  it('sends no check for a lone match with the exact name, and names what it left unread', async () => {
    const twin = {
      ...lone,
      ...(tool.listKey === 'journals' ? { title: answering } : { name: answering }),
    };
    crossrefHolds({ [answering]: [twin], [other]: [exact] });

    const result = await run({ query: typed, include_works: true });

    expect(structuredOf(result)[tool.worksKey]).toHaveLength(2);
    expect(sent()).toEqual([...search, null]);
    expect(noticeOf(result)).toBe(
      `${spelled.respelled}${spelled.notRead} "${other}", "${rareOne}", or "${rareTwo}" were not searched.`,
    );
  });

  it('names the exact record another spelling holds on a list page, the list unchanged', async () => {
    const list = Array.from({ length: 12 }, (_, i) =>
      tool.listKey === 'journals'
        ? { title: `${answering} ${i}`, ISSN: [`0000-00${10 + i}`] }
        : { id: `1000001${10 + i}`, name: `${answering} ${i}` },
    );
    crossrefHolds({ [answering]: list, [other]: [near, exact] });

    const result = await run({ query: typed, rows: 3 });

    const { [tool.listKey]: records } = structuredOf(result);
    expect((records as object[]).map(nameOf)).toEqual(list.slice(0, 3).map(nameOf));
    const quotedName = typed === answering ? 'that' : `"${typed}"`;
    expect(noticeOf(result)).toBe(
      `${spelled.respelled}None of the 12 ${spelled.many} that "${answering}" matched is ${spelled.titled} exactly ${quotedName}. "${other}" matches 2 ${spelled.many}, listed separately: "${nameOf(exact)}" (${spelled.recordId(spelled.exactId)}) is match 2 — pass ${tool.idInput} to read it. ${spelled.notRead} "${rareOne}" or "${rareTwo}" were not searched.`,
    );
    // The page, its 200-row read, and one check.
    expect(sent()).toEqual([...search, answering, other]);
  });

  it('sends no check on a later page, and names the spellings it did not read', async () => {
    const list = Array.from({ length: 12 }, () => lone);
    crossrefHolds({ [answering]: list, [other]: [exact] });

    const result = await run({ query: typed, rows: 3, offset: 9 });

    expect(structuredOf(result)[tool.listKey]).toHaveLength(3);
    expect(sent()).toEqual(search);
    expect(noticeOf(result)).toBe(
      `${spelled.respelled}${spelled.notRead} "${other}", "${rareOne}", or "${rareTwo}" were not searched.`,
    );
  });

  describe('when Crossref does not answer a check', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.spyOn(Math, 'random').mockReturnValue(0.5);
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    /** How long the call took on the fake clock, and what it settled to. */
    async function settled(input: Record<string, unknown>) {
      const started = Date.now();
      let ended = Number.POSITIVE_INFINITY;
      const call = run(input).then((result) => {
        ended = Date.now();
        return result;
      });
      await vi.advanceTimersByTimeAsync(120_000);
      return { elapsedMs: ended - started, result: await call };
    }

    const UNANSWERED = (names: string, under: string) =>
      `${names} could not be checked because Crossref gave no usable answer in time, so another ${spelled.one} may be registered under ${under}.`;

    it('returns the works with every check stalled, inside 60 s', async () => {
      crossrefHolds({ [answering]: [lone], [other]: hang, [rareOne]: hang, [rareTwo]: hang });

      const { elapsedMs, result } = await settled({ query: typed, include_works: true });

      expect(structuredOf(result)[tool.worksKey]).toHaveLength(2);
      expect(noticeOf(result)).toBe(
        `${spelled.respelled}${UNANSWERED(`"${other}", "${rareOne}", and "${rareTwo}"`, 'one of those spellings')}`,
      );
      expect(elapsedMs).toBeLessThan(60_000);
    });

    it('still reads the spellings after a stalled one, and refuses on what they hold', async () => {
      crossrefHolds({ [answering]: [lone], [other]: hang, [rareOne]: [near] });

      const { result } = await settled({ query: typed, include_works: true });

      expect(errorOf(result)?.data).toMatchObject({ reason: `ambiguous_${spelled.one}` });
      expect(errorOf(result)?.message).toContain(`"${rareOne}" matches 1 ${spelled.one}: `);
      expect(errorOf(result)?.message).toContain(UNANSWERED(`"${other}"`, 'that spelling'));
      expect(renderedText(textOf(result))).toContain(UNANSWERED(`"${other}"`, 'that spelling'));
    });

    it('names the one spelling that stalled beside the works', async () => {
      crossrefHolds({ [answering]: [lone], [rareOne]: hang });

      const { result } = await settled({ query: typed, include_works: true });

      expect(structuredOf(result)[tool.worksKey]).toHaveLength(2);
      expect(noticeOf(result)).toBe(
        `${spelled.respelled}${UNANSWERED(`"${rareOne}"`, 'that spelling')}`,
      );
    });

    it('keeps time for the works list when every request takes 9 s', async () => {
      const slow = (held: readonly unknown[]) => answerAfter(9_000, () => entityList([...held]));
      crossrefHolds(
        {
          ...(typed !== answering && { [typed]: slow([]) }),
          [answering]: slow([lone]),
          [other]: slow([]),
          [rareOne]: slow([]),
          [rareTwo]: slow([]),
        },
        answerAfter(9_000, () => workList(ROWS)),
      );

      const { elapsedMs, result } = await settled({ query: typed, include_works: true });

      expect(structuredOf(result)[tool.worksKey]).toHaveLength(2);
      // The reads end at 25 s, half the call's deadline, and the works list takes 9 s of the rest.
      expect(elapsedMs).toBe(34_000);
      const unread = tool.listKey === 'journals' ? [other, rareOne, rareTwo] : [rareOne, rareTwo];
      expect(noticeOf(result)).toBe(
        `${spelled.respelled}${UNANSWERED(AND.format(unread.map((name) => `"${name}"`)), 'one of those spellings')}`,
      );
    });

    it('leaves the works list its retries when every check is slow', async () => {
      const busy = () => new Response('busy', { status: 503 });
      let asked = 0;
      crossrefHolds(
        {
          [answering]: answerAfter(7_500, () => entityList([lone])),
          [other]: hang,
          [rareOne]: hang,
          [rareTwo]: hang,
        },
        (request) => {
          asked += 1;
          return answerAfter(9_000, asked === 1 ? busy : () => workList(ROWS))(request);
        },
      );

      const { elapsedMs, result } = await settled({ query: typed, include_works: true });

      expect(structuredOf(result)[tool.worksKey]).toHaveLength(2);
      expect(asked).toBe(2);
      expect(elapsedMs).toBeLessThanOrEqual(50_000);
    });

    it('sends no check once only the time for the works list is left', async () => {
      const busy = () => new Response('busy', { status: 503 });
      let asked = 0;
      // The typed query answers on its third attempt at about 24 s, which leaves the checks a
      // second at most.
      const third = (held: readonly unknown[]) => (request: Request) => {
        asked += 1;
        const answer = () => (asked < 3 ? busy() : entityList([...held]));
        return answerAfter(asked < 3 ? 9_500 : 1_500, answer)(request);
      };
      crossrefHolds({
        [typed]: third(typed === answering ? [lone] : []),
        ...(typed !== answering && { [answering]: answerAfter(9_500, () => entityList([lone])) }),
        [other]: hang,
        [rareOne]: hang,
      });

      const { elapsedMs, result } = await settled({ query: typed, include_works: true });

      expect(structuredOf(result)[tool.worksKey]).toHaveLength(2);
      expect(elapsedMs).toBeLessThanOrEqual(50_000);
      expect(noticeOf(result)).toContain(
        'could not be checked because Crossref gave no usable answer in time',
      );
      expect(noticeOf(result)).toContain(`"${rareOne}", and "${rareTwo}"`);
      expect(sent()).not.toContain(rareOne);
      expect(sent()).not.toContain(rareTwo);
    });

    it("ends the call on the caller's cancellation during a check", async () => {
      crossrefHolds({ [answering]: [lone], [other]: hang });
      const caller = new AbortController();

      const call = runToolContract(
        tool.definition,
        { query: typed, include_works: true } as never,
        { context: { signal: caller.signal } },
      );
      await vi.advanceTimersByTimeAsync(5);
      caller.abort();
      await vi.advanceTimersByTimeAsync(1);

      expect((await call).isError).toBe(true);
      expect(sent()).toEqual([...search, other]);
    });

    it('asks again for a check Crossref answers with a 429', async () => {
      let asked = 0;
      crossrefHolds({
        [answering]: [lone],
        [other]: () =>
          ++asked === 1
            ? new Response('slow down', { status: 429, headers: { 'retry-after': '2' } })
            : entityList([exact]),
      });

      const { result } = await settled({ query: typed, include_works: true });

      expect(errorOf(result)?.data).toMatchObject({ reason: `ambiguous_${spelled.one}` });
      expect(asked).toBe(2);
    });

    it('lets a list page stand, and says the spelling was not checked', async () => {
      crossrefHolds({ [answering]: [lone], [other]: hang });

      const { elapsedMs, result } = await settled({ query: typed });

      expect(structuredOf(result)[tool.listKey]).toHaveLength(1);
      expect(noticeOf(result)).toBe(
        `${spelled.respelled}${UNANSWERED(`"${other}"`, 'that spelling')} ${spelled.notRead} "${rareOne}" or "${rareTwo}" were not searched.`,
      );
      expect(elapsedMs).toBeLessThan(60_000);
    });
  });

  it('finds a name no common spelling holds', async () => {
    crossrefHolds({ [rareTwo]: [exact] });

    const result = await run({ query: typed });

    expect(structuredOf(result)[tool.listKey]).toHaveLength(1);
    expect(noticeOf(result)).toContain(
      `"${typed}" matched nothing as typed, so "${rareTwo}" was searched.`,
    );
  });

  it('gives no advice on apostrophes once every spelling was tried', async () => {
    crossrefHolds({});

    const notice = noticeOf(await run({ query: typed })) ?? '';

    expect(notice).toMatch(/matched nothing either\. Accents must match the registered/);
    expect(notice).toContain(`"${rareOne}"`);
    expect(notice).toContain(`"${rareTwo}"`);
    expect(notice).not.toContain('apostrophe');
  });

  it('describes the check where a caller reads about include_works, query, and notice', () => {
    const { input, enrichment, errors } = tool.definition;
    expect(input.shape.query.description).toContain('apostrophe');
    expect(input.shape.include_works.description).toContain('apostrophe spelling');
    expect(enrichment?.notice?.description).toContain('apostrophe spelling');
    expect(errors?.find((entry) => entry.reason === `ambiguous_${spelled.one}`)?.when).toContain(
      'apostrophe spelling',
    );
  });
});

describe.each(TOOLS)('$name requests Crossref finds too long', (tool) => {
  it.each([414, 431])('fails a %i as request_too_long after one attempt', async (status) => {
    http.route({ match: tool.listRoute, respond: () => new Response('', { status }) });

    const result = await runToolContract(tool.definition, { query: 'a'.repeat(8_030) });

    expect(http.calls).toHaveLength(1);
    expect(errorOf(result)?.data).toMatchObject({
      reason: 'request_too_long',
      retryable: false,
      recovery: { hint: expect.stringContaining('Shorten the query') },
    });
    expect(errorOf(result)?.data).not.toHaveProperty('url');
    expect(textOf(result)).toContain('Shorten the query');
    expect(tool.definition.errors?.map((entry) => entry.reason)).toContain('request_too_long');
  });
});
