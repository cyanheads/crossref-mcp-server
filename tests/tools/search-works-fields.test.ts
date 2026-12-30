/**
 * @fileoverview `select=` on every works list. `crossref_search_works.fields` is the caller's
 * projection: every name the input accepts has an output field on both result surfaces, so a
 * selection is never fetched and then discarded, and any other name is refused by the schema
 * before a request is made. A works list the caller does not narrow still names its fields —
 * `crossref_search_works` without `fields`, and the journal and funder works lists — each the
 * names its summary reads, which projecting full captured records against the same records cut
 * to that select proves on both surfaces. Driven through the real `CrossrefService` behind a
 * fetch fake, so the `select=` that leaves the server and the projection of what comes back are
 * both the production code.
 * @module tests/tools/search-works-fields.test
 */

import { readdirSync, readFileSync } from 'node:fs';
import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createFetchMock, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { Parser } from 'commonmark';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commonmark, renderedText } from '../helpers/content.js';
import { singleRecord, type ToolResult, textOf, workList } from '../helpers/crossref-responses.js';

vi.mock('@/config/server-config.js', () => ({
  getServerConfig: vi.fn().mockReturnValue({
    mailto: 'test@example.com',
    baseUrl: 'https://api.crossref.test',
    timeoutMs: 10_000,
  }),
}));

import {
  getWorkTool,
  searchFundersTool,
  searchJournalsTool,
  searchWorksTool,
} from '@/mcp-server/tools/definitions/index.js';
import { initCrossrefService } from '@/services/crossref/crossref-service.js';

const WORKS = /^https:\/\/api\.crossref\.test\/works\?/;

/** The selection a page carries when `fields` names none, in the order the input advertises it. */
const DEFAULT_SELECT = [
  'DOI',
  'title',
  'subtitle',
  'original-title',
  'type',
  'author',
  'editor',
  'contributor',
  'chair',
  'published',
  'published-print',
  'published-online',
  'approved',
  'container-title',
  'event',
  'publisher',
  'member',
  'is-referenced-by-count',
  'references-count',
  'score',
  'abstract',
  'volume',
  'issue',
  'page',
  'article-number',
  'ISSN',
  'ISBN',
  'updated-by',
  'update-to',
];

/** The names a page carries only when `fields` names them. */
const OPT_IN = [
  'funder',
  'license',
  'link',
  'clinical-trial-number',
  'assertion',
  'relation',
  'created',
  'deposited',
];

/** Every select name the projection covers, in the order the input advertises them. */
const ACCEPTED = [...DEFAULT_SELECT, ...OPT_IN];

/** The live record for 10.1038/s41586-020-2649-2 under `select=DOI,ISSN,volume,issue,page`. */
const NUMPY = {
  DOI: '10.1038/s41586-020-2649-2',
  ISSN: ['0028-0836', '1476-4687'],
  volume: '585',
  issue: '7825',
  page: '357-362',
};

const http = createFetchMock();

beforeEach(() => {
  http.reset();
  http.install();
  initCrossrefService();
});

afterEach(() => {
  http.restore();
});

/** The `select=` the one request carried, split into names. */
function selected(): string[] {
  expect(http.calls).toHaveLength(1);
  return (new URL(http.calls[0]?.request.url ?? '').searchParams.get('select') ?? '').split(',');
}

type WorkOut = Record<string, unknown>;

function firstWork(result: Awaited<ReturnType<typeof runToolContract>>): WorkOut {
  expect(result.isError).toBeFalsy();
  return ((result.structuredContent as { works: WorkOut[] }).works[0] ?? {}) as WorkOut;
}

describe('crossref_search_works fields', () => {
  it('advertises exactly the names the summary projects', () => {
    const schema = z.toJSONSchema(searchWorksTool.input, { io: 'input' }) as {
      properties?: Record<string, { items?: { enum?: string[] } }>;
    };

    expect(schema.properties?.fields?.items?.enum).toEqual(ACCEPTED);
  });

  it('returns the citation locators and ISSNs on both surfaces', async () => {
    http.route({ match: WORKS, respond: () => workList([NUMPY]) });

    const result = await runToolContract(searchWorksTool, {
      filter: { doi: '10.1038/s41586-020-2649-2' },
      fields: ['ISSN', 'volume', 'issue', 'page'],
      rows: 1,
    });

    expect(selected()).toEqual(['DOI', 'ISSN', 'volume', 'issue', 'page']);
    expect(firstWork(result)).toEqual({
      doi: '10.1038/s41586-020-2649-2',
      issn: ['0028-0836', '1476-4687'],
      volume: '585',
      issue: '7825',
      page: '357-362',
    });
    const text = textOf(result);
    expect(text).toContain('**ISSN:** 0028-0836, 1476-4687');
    expect(text).toContain('**Volume:** 585');
    expect(text).toContain('**Issue:** 7825');
    expect(text).toContain('**Pages:** 357-362');
  });

  it('projects an article number where a journal numbers articles instead of paging them', async () => {
    http.route({
      match: WORKS,
      respond: () =>
        workList([{ DOI: '10.1038/s41467-024-00001-1', volume: '15', 'article-number': '1234' }]),
    });

    const result = await runToolContract(searchWorksTool, {
      query: 'q',
      fields: ['volume', 'article-number'],
      rows: 1,
    });

    expect(firstWork(result)).toEqual({
      doi: '10.1038/s41467-024-00001-1',
      volume: '15',
      articleNumber: '1234',
    });
    expect(textOf(result)).toContain('**Article number:** 1234');
  });

  it('projects references-count (positive, zero, and omitted on grants) on both surfaces', async () => {
    http.route({
      match: WORKS,
      respond: () =>
        workList([
          { DOI: '10.1002/cl2.1367', 'references-count': 5072 },
          { DOI: '10.1000/book0', 'references-count': 0 },
          { DOI: '10.55776/p37291' },
        ]),
    });

    const result = await runToolContract(searchWorksTool, {
      query: 'systematic review',
      fields: ['references-count'],
      rows: 3,
    });

    expect(result.isError).toBeFalsy();
    expect(selected()).toEqual(['DOI', 'references-count']);
    const works = (result.structuredContent as { works: WorkOut[] }).works;
    expect(works).toEqual([
      { doi: '10.1002/cl2.1367', referencesCount: 5072 },
      { doi: '10.1000/book0', referencesCount: 0 },
      { doi: '10.55776/p37291' },
    ]);
    expect(Object.hasOwn(works[2] ?? {}, 'referencesCount')).toBe(false);
    const text = textOf(result);
    expect(text).toContain('**References:** 5072');
    expect(text).toContain('**References:** 0');
    expect(text.match(/\*\*References:\*\*/g)).toHaveLength(2);
  });

  it('renders **References:** directly after **Cited by:** and documents all sort options', async () => {
    http.route({
      match: WORKS,
      respond: () =>
        workList([
          {
            DOI: '10.1002/cl2.1367',
            title: ['A systematic review'],
            'is-referenced-by-count': 42,
            'references-count': 5072,
          },
        ]),
    });

    const result = await runToolContract(searchWorksTool, { query: 'systematic review', rows: 1 });
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toContain('**Cited by:** 42\n**References:** 5072');
    expect(searchWorksTool.input.shape.fields.description).toContain(
      'references-count → referencesCount',
    );
  });

  /**
   * The locator line crossref_get_work renders too: one line, citation order, each part only
   * where deposited. A page and an article number are relayed independently even when a
   * publisher deposits the same value in both.
   */
  it('renders every deposited locator on one line, in citation order', async () => {
    http.route({
      match: WORKS,
      respond: () =>
        workList([
          {
            DOI: '10.1016/j.chemosphere.2021.130212',
            volume: '276',
            page: '130212',
            'article-number': '130212',
          },
          { DOI: '10.1038/s41586-020-2649-2', volume: '585', issue: '7825', page: '357-362' },
        ]),
    });

    const result = await runToolContract(searchWorksTool, {
      query: 'q',
      fields: ['volume', 'issue', 'page', 'article-number'],
      rows: 2,
    });
    const lines = textOf(result).split('\n');

    expect(lines).toContain('**Volume:** 276 | **Pages:** 130212 | **Article number:** 130212');
    expect(lines).toContain('**Volume:** 585 | **Issue:** 7825 | **Pages:** 357-362');
  });

  it('fills containerTitle and containerTitles from the one container-title name', async () => {
    http.route({
      match: WORKS,
      respond: () =>
        workList([
          {
            DOI: '10.1007/978-3-030-58452-8_1',
            'container-title': ['Lecture Notes in Computer Science', 'Computer Vision – ECCV 2020'],
          },
        ]),
    });

    const result = await runToolContract(searchWorksTool, {
      query: 'q',
      fields: ['container-title'],
      rows: 1,
    });

    expect(selected()).toEqual(['DOI', 'container-title']);
    expect(firstWork(result)).toEqual({
      doi: '10.1007/978-3-030-58452-8_1',
      containerTitle: 'Lecture Notes in Computer Science',
      containerTitles: ['Lecture Notes in Computer Science', 'Computer Vision – ECCV 2020'],
    });
    expect(textOf(result)).toContain(
      '**Journal:** Lecture Notes in Computer Science | Computer Vision – ECCV 2020',
    );
  });

  /** Publishers deposit a blank container title beside a real one, or in place of none. */
  it('drops a blank container title, and both fields when nothing else is deposited', async () => {
    http.route({
      match: WORKS,
      respond: () =>
        workList([
          { DOI: '10.5555/after', 'container-title': ['A Series', ''] },
          { DOI: '10.5555/before', 'container-title': [' ', 'A Volume'] },
          { DOI: '10.5555/only', 'container-title': [''] },
        ]),
    });

    const result = await runToolContract(searchWorksTool, {
      query: 'q',
      fields: ['container-title'],
    });

    expect((result.structuredContent as { works: WorkOut[] }).works).toEqual([
      { doi: '10.5555/after', containerTitle: 'A Series', containerTitles: ['A Series'] },
      { doi: '10.5555/before', containerTitle: 'A Volume', containerTitles: ['A Volume'] },
      { doi: '10.5555/only' },
    ]);
    expect(textOf(result).match(/\*\*Journal:\*\* .*/g)).toEqual([
      '**Journal:** A Series',
      '**Journal:** A Volume',
    ]);
  });

  it('returns doi and memberId alone under fields ["member"]', async () => {
    http.route({
      match: WORKS,
      respond: () => workList([{ DOI: '10.1155/2024/9760680', member: '311' }]),
    });

    const result = await runToolContract(searchWorksTool, {
      filter: { doi: '10.1155/2024/9760680' },
      fields: ['member'],
      rows: 1,
    });

    expect(selected()).toEqual(['DOI', 'member']);
    expect(firstWork(result)).toEqual({ doi: '10.1155/2024/9760680', memberId: 311 });
    expect(textOf(result)).toContain('**Member ID:** 311');
  });

  /**
   * The event projection and line are shared with crossref_get_work and tabled in
   * `work-dates.test.ts`; this pins the wiring, on a record that deposits one and one that does
   * not.
   */
  it('returns doi and event alone under fields ["event"]', async () => {
    http.route({
      match: WORKS,
      respond: () =>
        workList([
          {
            DOI: '10.1109/iccar64901.2025.11073036',
            event: {
              name: '2025 11th International Conference on Control, Automation and Robotics (ICCAR)',
              location: 'Kyoto, Japan',
              start: { 'date-parts': [[2025, 4, 18]] },
              end: { 'date-parts': [[2025, 4, 20]] },
            },
          },
          { DOI: '10.5555/no-event' },
        ]),
    });

    const result = await runToolContract(searchWorksTool, {
      query: 'q',
      fields: ['event'],
      rows: 2,
    });

    expect(selected()).toEqual(['DOI', 'event']);
    expect(result.isError).toBeFalsy();
    expect((result.structuredContent as { works: WorkOut[] }).works).toEqual([
      {
        doi: '10.1109/iccar64901.2025.11073036',
        event: {
          name: '2025 11th International Conference on Control, Automation and Robotics (ICCAR)',
          location: 'Kyoto, Japan',
          start: { year: 2025, month: 4, day: 18 },
          end: { year: 2025, month: 4, day: 20 },
        },
      },
      { doi: '10.5555/no-event' },
    ]);
    const text = textOf(result);
    expect(text.split('\n')).toContain(
      '**Event:** 2025 11th International Conference on Control, Automation and Robotics (ICCAR), Kyoto, Japan, 2025-04-18 – 2025-04-20',
    );
    expect(text.split('**Event:**')).toHaveLength(2);
  });

  /**
   * A dissertation's only date is `approved`, so a page selecting the publication dates alone
   * dates it nowhere — the approval date fills its own field and never `published`.
   */
  it('returns doi and approved alone under fields ["approved"], never as published', async () => {
    http.route({
      match: WORKS,
      respond: (request) => {
        const names = new URL(request.url).searchParams.get('select')?.split(',') ?? [];
        const thesis = {
          DOI: '10.11606/t.48.2015.tde-14122015-153241',
          approved: { 'date-parts': [[2015, 9, 22]] },
        };
        return workList([
          Object.fromEntries(Object.entries(thesis).filter(([key]) => names.includes(key))),
          { DOI: '10.5555/no-approval' },
        ]);
      },
    });

    const result = await runToolContract(searchWorksTool, {
      filter: { type: 'dissertation' },
      fields: ['approved', 'published'],
      rows: 2,
    });

    expect(selected()).toEqual(['DOI', 'approved', 'published']);
    expect(result.isError).toBeFalsy();
    expect((result.structuredContent as { works: WorkOut[] }).works).toEqual([
      {
        doi: '10.11606/t.48.2015.tde-14122015-153241',
        approved: { year: 2015, month: 9, day: 22 },
      },
      { doi: '10.5555/no-approval' },
    ]);
    const text = textOf(result);
    expect(text.split('\n')).toContain('**Approved:** 2015-09-22');
    expect(text.split('**Approved:**')).toHaveLength(2);
    expect(text).not.toContain('**Published:**');
  });

  it('omits a selected field the record does not deposit, without erroring', async () => {
    http.route({ match: WORKS, respond: () => workList([{ DOI: '10.5555/sparse' }]) });

    const result = await runToolContract(searchWorksTool, {
      query: 'q',
      fields: ['ISSN', 'volume', 'issue', 'page', 'article-number'],
      rows: 1,
    });

    expect(firstWork(result)).toEqual({ doi: '10.5555/sparse' });
    expect(textOf(result)).not.toMatch(/Volume|Issue|Pages|Article number|ISSN/);
  });

  it('still returns each work doi when only title is selected', async () => {
    http.route({ match: WORKS, respond: () => workList([{ DOI: '10.5555/t', title: ['T'] }]) });

    const result = await runToolContract(searchWorksTool, {
      query: 'q',
      fields: ['title'],
      rows: 1,
    });

    expect(selected()).toEqual(['DOI', 'title']);
    expect(firstWork(result)).toEqual({ doi: '10.5555/t', title: 'T' });
  });

  /** facet= counts the match set; it rides beside the selection and never changes it. */
  it.each([
    ['a written selection', { fields: ['DOI', 'update-to'] }, ['DOI', 'update-to']],
    ['no selection', {}, DEFAULT_SELECT],
  ])('sends facet= beside the select= of %s, unchanged', async (_label, extra, select) => {
    http.route({ match: WORKS, respond: () => workList([{ DOI: '10.5555/t' }]) });

    const result = await runToolContract(searchWorksTool, {
      filter: { 'update-type': 'retraction' },
      rows: 1,
      facets: { published: '*', 'publisher-name': 10 },
      ...extra,
    } as never);

    expect(result.isError).toBeFalsy();
    expect(selected()).toEqual(select);
    expect(new URL(http.calls[0]?.request.url ?? '').searchParams.get('facet')).toBe(
      'published:*,publisher-name:10',
    );
  });

  /** Answer with the captured Lancet record cut to the `select=` names, as Crossref does. */
  function selectFromLancet(request: Request): Response {
    const file = new URL('../fixtures/works/10.1016_s0140-6736_20_31180-6.json', import.meta.url);
    const record = (JSON.parse(readFileSync(file, 'utf8')) as { message: Record<string, unknown> })
      .message;
    const names = new URL(request.url).searchParams.get('select')?.split(',');
    const item = names
      ? Object.fromEntries(Object.entries(record).filter(([key]) => names.includes(key)))
      : record;
    return workList([item]);
  }

  it('returns doi and updatedBy alone under fields ["updated-by"]', async () => {
    http.route({ match: WORKS, respond: selectFromLancet });

    const result = await runToolContract(searchWorksTool, {
      filter: { doi: '10.1016/S0140-6736(20)31180-6' },
      fields: ['updated-by'],
      rows: 1,
    });

    expect(selected()).toEqual(['DOI', 'updated-by']);
    const work = firstWork(result) as { doi: string; updatedBy: Array<{ recordId?: string }> };
    expect(Object.keys(work)).toEqual(['doi', 'updatedBy']);
    expect(work.doi).toBe('10.1016/s0140-6736(20)31180-6');
    expect(work.updatedBy).toHaveLength(7);
    expect(work.updatedBy.map((u) => u.recordId)).toEqual([
      '23527',
      '23528',
      '23529',
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    const text = textOf(result);
    expect(text).toContain('**Updated by:**');
    expect(text).toContain(
      '- 10.1016/s0140-6736(20)31324-6 — retraction (retraction-watch, record 23529), 2020-06-05',
    );
    expect(text).not.toContain('**Update notice for:**');
  });

  it('returns updateTo under fields ["update-to"]', async () => {
    http.route({ match: WORKS, respond: selectFromLancet });

    const result = await runToolContract(searchWorksTool, {
      query: 'hydroxychloroquine',
      fields: ['update-to'],
      rows: 1,
    });

    expect(selected()).toEqual(['DOI', 'update-to']);
    const work = firstWork(result) as { updateTo: Array<{ doi: string }> };
    expect(Object.keys(work)).toEqual(['doi', 'updateTo']);
    expect(work.updateTo.map((u) => u.doi)).toEqual([
      '10.1016/s0140-6736(20)31174-0',
      '10.1016/s0140-6736(20)31290-3',
      '10.1016/s0140-6736(20)31324-6',
      '10.1016/s0140-6736(20)31528-2',
    ]);
    expect(textOf(result)).toContain(
      '**Update notice for:**\n- 10.1016/s0140-6736(20)31174-0 — retraction (publisher), 2020-05-22',
    );
  });

  it('returns no update keys when the selection leaves them out', async () => {
    http.route({ match: WORKS, respond: selectFromLancet });

    const result = await runToolContract(searchWorksTool, {
      query: 'hydroxychloroquine',
      fields: ['title'],
      rows: 1,
    });

    expect(Object.keys(firstWork(result))).toEqual(['doi', 'title']);
    expect(textOf(result)).not.toMatch(/Updated by|Update notice for/);
  });

  /** Crossref refuses a name in another case, so each goes upstream in its own spelling. */
  it.each([
    [['doi'], 'DOI'],
    [['title', 'isbn'], 'DOI,title,ISBN'],
    [['Container-Title', ' issn '], 'DOI,container-title,ISSN'],
  ])('reads %j as the listed names whatever their case', async (fields, select) => {
    http.route({ match: WORKS, respond: () => workList([]) });

    const result = await runToolContract(searchWorksTool, { query: 'q', fields } as never);

    expect(result.isError).toBeFalsy();
    expect(selected()).toEqual(select.split(','));
  });

  it.each([[['reference']], [['title', 'issn-l']], [['funders']]])(
    'refuses %j before any request, naming the accepted values',
    async (fields) => {
      const result = await runToolContract(searchWorksTool, { query: 'q', fields } as never);

      expect(result.isError).toBe(true);
      const error = (
        result.structuredContent as {
          error: { code: number; message: string; data?: { reason?: string } };
        }
      ).error;
      expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(error.data?.reason).toBe('invalid_arguments');
      expect(textOf(result)).toContain('article-number');
      expect(http.calls).toHaveLength(0);
    },
  );

  /**
   * Without a selection Crossref returns whole records — reference lists included — for a
   * projection that reads twenty-odd fields of them: a heavy 1000-row page is 13.0 MB upstream
   * against 3.2 MB under the select, with identical output. The opt-in names stay out of it, so a
   * page that names no fields does not grow when one is added.
   */
  it.each([
    ['fields omitted', {}],
    ['fields empty', { fields: [] }],
    ['an offset page', { offset: 40 }],
    ['a cursor walk', { cursor: '*' }],
  ])(
    'names every default field, and none of the opt-in ones, in select= with %s',
    async (_, input) => {
      http.route({ match: WORKS, respond: () => workList([]) });

      const result = await runToolContract(searchWorksTool, { query: 'q', rows: 1, ...input });

      expect(result.isError).toBeFalsy();
      expect(selected()).toEqual(DEFAULT_SELECT);
    },
  );
});

/** A funder list of `count` distinct named entries, each with its own award. */
function makeFunders(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    name: `Funder ${i}`,
    DOI: `10.13039/50110000${i}`,
    award: [`AWARD-${i}`],
  }));
}

/**
 * Three of the opt-in names. Each fills its output field with crossref_get_work's entry shape and
 * renders get_work's labelled list inside the work's block — the shapes and lines are tabled in
 * `work-funders-licenses-links.test.ts`; this proves the wiring on both surfaces.
 */
describe('crossref_search_works funder, license, and link', () => {
  const RECORD = {
    DOI: '10.1038/s41586-020-2649-2',
    funder: [
      {
        name: 'National Natural Science Foundation of China',
        DOI: '10.13039/501100001809',
        award: ['41801279'],
      },
      { award: ['EP/S020527/1'], id: [{ id: 'https://ror.org/0439y7842', 'id-type': 'ROR' }] },
    ],
    license: [
      {
        URL: 'https://creativecommons.org/licenses/by/4.0',
        'content-version': 'vor',
        'delay-in-days': 0,
        start: { 'date-time': '2020-09-16T00:00:00Z' },
      },
    ],
    link: [
      {
        URL: 'https://www.nature.com/articles/s41586-020-2649-2.pdf',
        'content-type': 'application/pdf',
        'content-version': 'vor',
        'intended-application': 'text-mining',
      },
    ],
  };

  /** Answer with RECORD cut to the `select=` names, as Crossref does. */
  function selectFromRecord(request: Request): Response {
    const names = new URL(request.url).searchParams.get('select')?.split(',') ?? [];
    return workList([
      Object.fromEntries(Object.entries(RECORD).filter(([k]) => names.includes(k))),
    ]);
  }

  it('returns doi, funders, and funderCount alone under fields ["funder"]', async () => {
    http.route({ match: WORKS, respond: selectFromRecord });

    const result = await runToolContract(searchWorksTool, {
      query: 'q',
      fields: ['funder'],
      rows: 1,
    });

    expect(selected()).toEqual(['DOI', 'funder']);
    expect(firstWork(result)).toEqual({
      doi: '10.1038/s41586-020-2649-2',
      funderCount: 2,
      funders: [
        {
          name: 'National Natural Science Foundation of China',
          doi: '10.13039/501100001809',
          award: ['41801279'],
        },
        { ror: 'https://ror.org/0439y7842', award: ['EP/S020527/1'] },
      ],
    });
    expect(textOf(result)).toContain(
      '\n\n**Funders:**\n- National Natural Science Foundation of China — 10.13039/501100001809 (41801279)\n- https://ror.org/0439y7842 (EP/S020527/1)\n',
    );
    expect((result.structuredContent as { notice?: string }).notice).toBeUndefined();
  });

  it('returns doi and licenses alone under fields ["license"]', async () => {
    http.route({ match: WORKS, respond: selectFromRecord });

    const result = await runToolContract(searchWorksTool, {
      query: 'q',
      fields: ['license'],
      rows: 1,
    });

    expect(selected()).toEqual(['DOI', 'license']);
    expect(firstWork(result)).toEqual({
      doi: '10.1038/s41586-020-2649-2',
      licenses: [
        {
          url: 'https://creativecommons.org/licenses/by/4.0',
          contentVersion: 'vor',
          delayInDays: 0,
          start: '2020-09-16T00:00:00Z',
        },
      ],
    });
    expect(textOf(result)).toContain(
      '\n\n**Licenses:**\n- https://creativecommons.org/licenses/by/4.0 [vor] (0d embargo) — starts 2020-09-16T00:00:00Z\n',
    );
  });

  it('returns doi and links alone under fields ["link"]', async () => {
    http.route({ match: WORKS, respond: selectFromRecord });

    const result = await runToolContract(searchWorksTool, {
      query: 'q',
      fields: ['link'],
      rows: 1,
    });

    expect(selected()).toEqual(['DOI', 'link']);
    expect(firstWork(result)).toEqual({
      doi: '10.1038/s41586-020-2649-2',
      links: [
        {
          url: 'https://www.nature.com/articles/s41586-020-2649-2.pdf',
          contentType: 'application/pdf',
          contentVersion: 'vor',
          intendedApplication: 'text-mining',
        },
      ],
    });
    expect(textOf(result)).toContain(
      '\n\n**Full-text links:**\n- https://www.nature.com/articles/s41586-020-2649-2.pdf (application/pdf) [text-mining] [vor]\n',
    );
  });

  it('omits all three, field and line, from a work that deposits none of them', async () => {
    http.route({ match: WORKS, respond: () => workList([{ DOI: '10.5555/sparse' }]) });

    const result = await runToolContract(searchWorksTool, {
      query: 'q',
      fields: ['funder', 'license', 'link'],
      rows: 1,
    });

    expect(selected()).toEqual(['DOI', 'funder', 'license', 'link']);
    expect(firstWork(result)).toEqual({ doi: '10.5555/sparse' });
    expect(textOf(result)).not.toMatch(/Funders|Licenses|Full-text links/);
  });

  /**
   * The three are opt-in: a page that names no fields asks Crossref for none of them, and reads
   * none of them off a record that carries them anyway.
   */
  it.each([
    ['fields omitted', {}],
    ['fields empty', { fields: [] }],
    ['a selection naming none of the three', { fields: ['DOI', 'title'] }],
  ])(
    'returns no funders, licenses, or links with %s, whatever the record carries',
    async (_, extra) => {
      http.route({ match: WORKS, respond: () => workList([{ ...RECORD, title: ['T'] }]) });

      const result = await runToolContract(searchWorksTool, {
        query: 'q',
        rows: 1,
        ...extra,
      } as never);

      const work = firstWork(result);
      for (const key of ['funders', 'funderCount', 'licenses', 'links']) {
        expect(work).not.toHaveProperty(key);
      }
      expect(textOf(result)).not.toMatch(/Funders|Licenses|Full-text links/);
    },
  );

  /** `10.1103/physrevd.107.l091102` deposits 381 funders; funderLimit defaults to 25. */
  it('cuts a funder list at 25, reporting the deposited total and the route to the rest on both surfaces', async () => {
    const doi = '10.1103/physrevd.107.l091102';
    http.route({ match: WORKS, respond: () => workList([{ DOI: doi, funder: makeFunders(381) }]) });

    const result = await runToolContract(searchWorksTool, {
      filter: { doi },
      fields: ['DOI', 'funder'],
      rows: 1,
    });

    const work = firstWork(result) as { funders: { name: string }[]; funderCount: number };
    expect(work.funderCount).toBe(381);
    expect(work.funders).toHaveLength(25);
    expect(work.funders.map((f) => f.name)).toEqual(
      Array.from({ length: 25 }, (_, i) => `Funder ${i}`),
    );
    const notice =
      'Funder lists were capped at 25 per work — 1 of the 1 work on this page carries more funders than are shown. Each work reports its full deposited total as funderCount; call crossref_get_work with that work doi for its whole funder list, or raise funderLimit to widen the cap here.';
    expect((result.structuredContent as { notice?: string }).notice).toBe(notice);
    const text = textOf(result);
    expect(text).toContain(notice);
    expect(text).toContain(
      `**Funders:** showing 25 of 381; call crossref_get_work with doi ${doi} for the whole list\n- Funder 0 — 10.13039/501100000 (AWARD-0)`,
    );
    expect(text).toContain('- Funder 24 — 10.13039/5011000024 (AWARD-24)');
    expect(text).not.toContain('Funder 25');
  });

  it('renders no block on an empty page, leaving the empty-page notice to lead content[]', async () => {
    http.route({ match: WORKS, respond: () => workList([], 0) });

    const result = await runToolContract(searchWorksTool, {
      query: 'q',
      fields: ['funder', 'license', 'link'],
      rows: 1,
    });

    expect((result.structuredContent as { works: unknown[] }).works).toEqual([]);
    expect((result.structuredContent as { notice?: string }).notice).toBe(
      'No results matched the query. Try broadening the search terms or removing filters.',
    );
    expect(textOf(result)).not.toMatch(/Funders|Licenses|Full-text links|capped/);
  });

  it('keeps a list of exactly 25 whole, with no cut claimed', async () => {
    http.route({
      match: WORKS,
      respond: () => workList([{ DOI: '10.5555/w25', funder: makeFunders(25) }]),
    });

    const result = await runToolContract(searchWorksTool, {
      query: 'q',
      fields: ['funder'],
      rows: 1,
    });

    const work = firstWork(result) as { funders: unknown[]; funderCount: number };
    expect(work.funders).toHaveLength(25);
    expect(work.funderCount).toBe(25);
    expect((result.structuredContent as { notice?: string }).notice).toBeUndefined();
    expect(textOf(result)).toContain('**Funders:**\n- Funder 0');
    expect(textOf(result)).not.toContain('showing');
  });

  /**
   * Each list is a section of its own at the end of its work's block, opened by a blank line, and
   * the block's closing blank line ends it — so the next work's heading is never read into the
   * last bullet, and every bullet stays an item of its own list.
   */
  it('renders each list as its own section, closed before the next work', async () => {
    http.route({
      match: WORKS,
      respond: () =>
        workList([
          { ...RECORD, title: ['First'], abstract: '<jats:p>Text.</jats:p>' },
          { ...RECORD, DOI: '10.5555/second', title: ['Second'] },
        ]),
    });

    const result = await runToolContract(searchWorksTool, {
      query: 'q',
      fields: ['title', 'abstract', 'funder', 'license', 'link'],
      rows: 2,
    });

    const kinds: string[] = [];
    const walker = new Parser().parse(textOf(result)).walker();
    for (let step = walker.next(); step; step = walker.next()) {
      if (step.entering) kinds.push(step.node.type);
    }
    expect(kinds.filter((kind) => kind === 'heading')).toHaveLength(2);
    expect(kinds.filter((kind) => kind === 'list')).toHaveLength(6);
    expect(kinds.filter((kind) => kind === 'item')).toHaveLength(8);
    expect(textOf(result)).toContain('**Abstract:** Text.\n\n**Funders:**');
  });
});

/**
 * `funderLimit` is `authorLimit` for the funder list: default 25, applied at most 500, and read
 * only where the selection carries funders.
 */
describe('crossref_search_works funderLimit', () => {
  type FunderPage = {
    works: { funders: { name: string }[]; funderCount: number }[];
    notice?: string;
  };

  /** A page of one work per count, each depositing that many funders. */
  async function funderPage(counts: number[], extra: Record<string, unknown>) {
    http.route({
      match: WORKS,
      respond: () =>
        workList(counts.map((n, i) => ({ DOI: `10.5555/f${i}`, funder: makeFunders(n) }))),
    });
    const result = await runToolContract(searchWorksTool, {
      query: 'q',
      fields: ['DOI', 'funder'],
      ...extra,
    } as never);
    expect(result.isError).toBeFalsy();
    return { page: result.structuredContent as FunderPage, text: textOf(result) };
  }

  it('returns a 381-funder list whole under funderLimit 400, on both surfaces, with no notice', async () => {
    const { page, text } = await funderPage([381], { funderLimit: 400 });

    expect(page.works[0]?.funders).toHaveLength(381);
    expect(page.works[0]?.funderCount).toBe(381);
    expect(page.works[0]?.funders.at(-1)?.name).toBe('Funder 380');
    expect(page.notice).toBeUndefined();
    expect(text).toContain('**Funders:**\n- Funder 0');
    expect(text).toContain('- Funder 380 ');
    expect(text).not.toContain('showing');
  });

  it('applies 500 for a larger funderLimit, naming the clamp', async () => {
    const { page, text } = await funderPage([381], { funderLimit: 1000 });

    const notice = 'funderLimit 1000 is above the per-call cap of 500, so 500 was applied.';
    expect(page.works[0]?.funders).toHaveLength(381);
    expect(page.notice).toBe(notice);
    expect(text).toContain(notice);
  });

  it('cuts each work on its own, counting only the ones cut', async () => {
    const { page, text } = await funderPage([3, 4, 9], { funderLimit: 3 });

    expect(page.works.map((w) => w.funders.length)).toEqual([3, 3, 3]);
    expect(page.works.map((w) => w.funderCount)).toEqual([3, 4, 9]);
    expect(page.notice).toBe(
      'Funder lists were capped at 3 per work — 2 of the 3 works on this page carry more funders than are shown. Each work reports its full deposited total as funderCount; call crossref_get_work with that work doi for its whole funder list, or raise funderLimit to widen the cap here.',
    );
    expect(text.match(/\*\*Funders:\*\* showing 3 of/g)).toHaveLength(2);
  });

  it.each([500, 501])(
    'offers no larger funderLimit for a list still cut at 500 (requested %d)',
    async (funderLimit) => {
      const { page } = await funderPage([501], { funderLimit });

      expect(page.works[0]?.funders).toHaveLength(500);
      expect(page.notice).toContain('Funder lists were capped at 500 per work');
      expect(page.notice).toContain(
        'for its whole funder list — 500 is the most funderLimit applies, so a larger value widens nothing here.',
      );
      expect(page.notice).not.toContain('raise funderLimit');
    },
  );

  /** A limit on a list the page does not carry was applied to nothing, so no clamp is claimed. */
  it.each([
    ['funderLimit with no funder selected', { fields: ['DOI', 'title'], funderLimit: 1000 }],
    ['funderLimit with fields omitted', { fields: undefined, funderLimit: 1000 }],
    ['authorLimit with no author selected', { fields: ['DOI', 'funder'], authorLimit: 1000 }],
  ])('says nothing of an oversized %s', async (_label, extra) => {
    const { page } = await funderPage([1], extra);

    expect(page.notice).toBeUndefined();
  });

  it.each([0, -1, 2.5])('refuses funderLimit %s before any request', async (funderLimit) => {
    const result = await runToolContract(searchWorksTool, {
      query: 'q',
      fields: ['funder'],
      funderLimit,
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('funderLimit');
    expect(http.calls).toHaveLength(0);
  });
});

/** The deposited record behind one captured `/works/{doi}` answer. */
function captured(file: string): Record<string, unknown> {
  const url = new URL(`../fixtures/works/${file}`, import.meta.url);
  return (JSON.parse(readFileSync(url, 'utf8')) as { message: Record<string, unknown> }).message;
}

/** Answer with `records` cut to the `select=` names, as Crossref does. */
function serve(...records: Record<string, unknown>[]) {
  http.route({
    match: WORKS,
    respond: (request) => {
      const names = new URL(request.url).searchParams.get('select')?.split(',') ?? [];
      return workList(
        records.map((record) =>
          Object.fromEntries(Object.entries(record).filter(([key]) => names.includes(key))),
        ),
      );
    },
  });
}

/**
 * Three more of the opt-in names, over captured records. The shapes and lines are
 * crossref_get_work's, tabled in `get-work-records.test.ts` and `get-work.tool.test.ts`.
 */
describe('crossref_search_works clinical-trial-number, assertion, and relation', () => {
  /** One registration, seven assertions, and `relation: {}`. */
  const TRIAL = captured('10.1038_s41598-025-13404-6.json');
  /** `references`, `is-supplemented-by`, and `has-review`, over two schemes and both parties. */
  const ELIFE = captured('10.7554_elife.03714.json');
  /** One relation type asserted by both parties, one id by each. */
  const OPTICA = captured('10.1364_oe.572415.json');

  it('returns doi and every trial number alone under fields ["clinical-trial-number"]', async () => {
    serve(captured('10.1136_gutjnl-2023-331742.json'));

    const result = await runToolContract(searchWorksTool, {
      filter: { doi: '10.1136/gutjnl-2023-331742' },
      fields: ['DOI', 'clinical-trial-number'],
    });

    expect(selected()).toEqual(['DOI', 'clinical-trial-number']);
    const work = firstWork(result) as { clinicalTrialNumbers: { number: string }[] };
    expect(Object.keys(work)).toEqual(['doi', 'clinicalTrialNumbers']);
    expect(work.clinicalTrialNumbers).toHaveLength(34);
    expect(work.clinicalTrialNumbers[0]).toEqual({
      number: 'nct03997383',
      registry: '10.18810/clinical-trials-gov',
    });
    // Deposited twice, at positions 4 and 6: the list is relayed whole, duplicates kept.
    expect(work.clinicalTrialNumbers.filter((t) => t.number === 'nct04136184')).toHaveLength(2);
    const text = textOf(result);
    expect(text).toContain(
      '\n\n**Clinical trial numbers:**\n- nct03997383 — 10.18810/clinical-trials-gov\n- nct01960348 — ',
    );
    expect(text.match(/^- nct\d{8} — /gm)).toHaveLength(34);
    expect((result.structuredContent as { notice?: string }).notice).toBeUndefined();
  });

  it('returns doi and assertions alone under fields ["assertion"], in deposited order', async () => {
    serve(TRIAL);

    const result = await runToolContract(searchWorksTool, {
      query: 'q',
      fields: ['assertion'],
      rows: 1,
    });

    expect(selected()).toEqual(['DOI', 'assertion']);
    const work = firstWork(result) as { assertions: Record<string, string>[] };
    expect(Object.keys(work)).toEqual(['doi', 'assertions']);
    expect(work.assertions).toHaveLength(7);
    expect(work.assertions[0]).toEqual({
      name: 'received',
      value: '20 January 2025',
      label: 'Received',
      group: 'ArticleHistory',
      groupLabel: 'Article History',
    });
    expect(work.assertions.map((a) => a.groupLabel)).toEqual([
      'Article History',
      'Article History',
      'Article History',
      'Declarations',
      'Competing interests',
      'Ethical approval',
      'Informed consent',
    ]);
    const text = renderedText(textOf(result));
    expect(text).toContain('Article History (ArticleHistory) — Received (received): 20 January');
    expect(text).toContain('Informed consent (EthicsHeading) — Ethics: Informed consent was');
  });

  it('returns doi and relations alone under fields ["relation"], grouped by type, scheme, and party', async () => {
    serve(ELIFE, OPTICA);

    const result = await runToolContract(searchWorksTool, {
      query: 'q',
      fields: ['relation'],
      rows: 2,
    });

    expect(selected()).toEqual(['DOI', 'relation']);
    const { works } = result.structuredContent as {
      works: { relations: { type: string; ids: string[] }[] }[];
    };
    expect(works.map((w) => Object.keys(w))).toEqual([
      ['doi', 'relations'],
      ['doi', 'relations'],
    ]);
    expect(works[0]?.relations.map((r) => [r.type, r.ids.length])).toEqual([
      ['references', 3],
      ['is-supplemented-by', 6],
      ['has-review', 2],
    ]);
    expect(works[1]?.relations).toEqual([
      {
        type: 'has-preprint',
        idType: 'doi',
        assertedBy: 'subject',
        ids: ['10.1364/opticaopen.29459153'],
      },
      {
        type: 'has-preprint',
        idType: 'doi',
        assertedBy: 'object',
        ids: ['10.1364/opticaopen.29459153', '10.1364/opticaopen.29459153.v1'],
      },
    ]);
    expect(renderedText(textOf(result))).toContain(
      'Relations:\nhas-preprint (doi, asserted by subject): 10.1364/opticaopen.29459153\nhas-preprint (doi, asserted by object): 10.1364/opticaopen.29459153, 10.1364/opticaopen.29459153.v1\n',
    );
  });

  it('returns the entries crossref_get_work returns for the same record', async () => {
    for (const record of [TRIAL, ELIFE, OPTICA]) {
      http.reset();
      serve(record);
      http.route({
        match: (request) => new URL(request.url).pathname.startsWith('/works/'),
        respond: () => singleRecord(record),
      });
      const row = firstWork(
        await runToolContract(searchWorksTool, {
          query: 'q',
          fields: ['clinical-trial-number', 'assertion', 'relation'],
          rows: 1,
        }),
      );
      const whole = (await runToolContract(getWorkTool, { doi: record.DOI as string }))
        .structuredContent as WorkOut;

      for (const key of ['clinicalTrialNumbers', 'assertions', 'relations']) {
        expect(row[key], `${record.DOI} ${key}`).toEqual(whole[key]);
      }
    }
  });

  /** Crossref sends `relation: {}` on a record that relates to nothing. */
  it('omits each, field and line, from a work that deposits none', async () => {
    serve({ DOI: '10.5555/sparse' }, { ...TRIAL, 'clinical-trial-number': [], assertion: [] });

    const result = await runToolContract(searchWorksTool, {
      query: 'q',
      fields: ['clinical-trial-number', 'assertion', 'relation'],
      rows: 2,
    });

    expect((result.structuredContent as { works: WorkOut[] }).works).toEqual([
      { doi: '10.5555/sparse' },
      { doi: '10.1038/s41598-025-13404-6' },
    ]);
    expect(textOf(result)).not.toMatch(/Clinical trial|Assertions|Relations/);
  });

  /** A selection names what the page carries, whatever else a record holds. */
  it.each([
    ['fields omitted', {}, []],
    ['fields empty', { fields: [] }, []],
    ['a selection naming none of them', { fields: ['DOI', 'title'] }, []],
    ['assertion alone', { fields: ['assertion'] }, ['assertions']],
    [
      'clinical-trial-number alone',
      { fields: ['clinical-trial-number'] },
      ['clinicalTrialNumbers'],
    ],
    ['relation alone', { fields: ['relation'] }, ['relations']],
  ])('returns only what is named with %s', async (_label, extra, expected) => {
    http.route({
      match: WORKS,
      respond: () => workList([{ ...TRIAL, relation: ELIFE.relation }]),
    });

    const work = firstWork(
      await runToolContract(searchWorksTool, { query: 'q', rows: 1, ...extra } as never),
    );

    expect(
      Object.keys(work).filter((key) =>
        ['clinicalTrialNumbers', 'assertions', 'relations'].includes(key),
      ),
    ).toEqual(expected);
  });

  /** Relations sit with the update links; the rest follow the abstract in get_work's order. */
  it('renders each list as its own section, closed before the next work', async () => {
    const lists = {
      relation: OPTICA.relation,
      'clinical-trial-number': TRIAL['clinical-trial-number'],
      assertion: TRIAL.assertion,
      funder: [{ name: 'A funder' }],
      license: [{ URL: 'https://example.com/license' }],
      link: [{ URL: 'https://example.com/pdf' }],
    };
    serve(
      { ...lists, DOI: '10.5555/one', title: ['First'], author: [{ name: 'A. Author' }] },
      { ...lists, DOI: '10.5555/two', title: ['Second'], author: [{ name: 'B. Author' }] },
    );

    const result = await runToolContract(searchWorksTool, {
      query: 'q',
      fields: ['title', 'author', ...OPT_IN],
      rows: 2,
    } as never);

    const kinds: string[] = [];
    const walker = new Parser().parse(textOf(result)).walker();
    for (let step = walker.next(); step; step = walker.next()) {
      if (step.entering) kinds.push(step.node.type);
    }
    expect(kinds.filter((kind) => kind === 'heading')).toHaveLength(2);
    expect(kinds.filter((kind) => kind === 'list')).toHaveLength(12);
    // 2 relation groups, 1 funder, 1 trial, 7 assertions, 1 license, 1 link, on each work.
    expect(kinds.filter((kind) => kind === 'item')).toHaveLength(26);
    expect(textOf(result).match(/^\*\*[^*:]+:\*\*/gm)).toEqual([
      ...['**DOI:**', '**Relations:**', '**Authors:**', '**Funders:**'],
      ...[
        '**Clinical trial numbers:**',
        '**Assertions:**',
        '**Licenses:**',
        '**Full-text links:**',
      ],
      ...['**DOI:**', '**Relations:**', '**Authors:**', '**Funders:**'],
      ...[
        '**Clinical trial numbers:**',
        '**Assertions:**',
        '**Licenses:**',
        '**Full-text links:**',
      ],
      '**totalResults:**',
      '**returned:**',
    ]);
  });
});

/**
 * What a book is told apart by, over captured records. The title rules and lines are tabled in
 * `work-titles.test.ts`; this proves the wiring on both surfaces.
 */
describe('crossref_search_works subtitle, editor, ISBN, and original-title', () => {
  /** One editor, no author, an original title that repeats the title. */
  const HEGEL = captured('10.1093_oxfordhb_9780199355228.001.0001.json');
  /** `subtitle: [""]`. */
  const NANO = captured('10.4028_b-orkie8.json');
  /** `title: [""]` beside an original title. */
  const UROLOGY = captured('10.5980_jpnjurol.98.194_2.json');
  /** A subtitle, four authors, no editor. */
  const MARKETING = captured('10.4324_9781032694238.json');
  /** Three titles and three subtitles, the second and third of each in `<i>`. */
  const MASKO = captured('10.7202_1116509ar.json');
  const MASKO_TITLES = [
    'Une cartographie pour le Masko Cimakanic Aski',
    'A Map for the Masko Cimakanic Aski',
    'Una cartografía para el Masko Cimakanic Aski',
  ];
  const MASKO_SUBTITLES = [
    'Témoignage de création chez les Atikamekw Nehirowisiwok',
    'Atikamekw Nehirowisiwok Creative Testimony',
    'Testimonio de la creación entre los Atikamekw Nehirowisiwok',
  ];

  const UROLOGY_TITLE =
    'WS4-3 SELDI-TOF MSを用いた、前立腺癌再燃に関する蛋白の同定(新規腫瘍マーカーの臨床応用, 第95回日本泌尿器科学会総会)';

  type Book = {
    title?: string;
    subtitle?: string;
    originalTitle?: string;
    editors?: Record<string, string>[];
    editorCount?: number;
    isbn?: string[];
  };

  it('returns the editor and ISBN of an edited book with fields omitted, and no repeated original title', async () => {
    serve(HEGEL);

    const result = await runToolContract(searchWorksTool, {
      filter: { doi: '10.1093/oxfordhb/9780199355228.001.0001' },
    });

    const work = firstWork(result) as Book;
    expect(work.title).toBe('The Oxford Handbook of Hegel');
    expect(work.editors).toEqual([{ given: 'Dean', family: 'Moyar' }]);
    expect(work.editorCount).toBe(1);
    expect(work.isbn).toEqual(['9780199355228']);
    for (const key of ['originalTitle', 'subtitle', 'authors', 'authorCount']) {
      expect(work).not.toHaveProperty(key);
    }
    const lines = textOf(result).split('\n');
    expect(lines[0]).toBe('### The Oxford Handbook of Hegel');
    expect(lines).toContain('**Editors:** Dean Moyar');
    expect(lines).toContain('**ISBN:** 9780199355228');
    expect(textOf(result)).not.toMatch(/Original title|Authors/);
    expect((result.structuredContent as { notice?: string }).notice).toBeUndefined();
  });

  it('heads a row whose title is blank with its original title, labelled', async () => {
    serve(UROLOGY);

    const result = await runToolContract(searchWorksTool, { query: 'q' });

    const work = firstWork(result) as Book;
    expect(work).not.toHaveProperty('title');
    expect(work.originalTitle).toBe(UROLOGY_TITLE);
    expect(textOf(result).split('\n')[0]).toBe(`### ${UROLOGY_TITLE} (original title)`);
    expect(textOf(result)).not.toContain('**Original title:**');
  });

  it('returns a subtitle under its heading, and none where a blank one is deposited', async () => {
    serve(MARKETING, NANO);

    const result = await runToolContract(searchWorksTool, { query: 'q' });

    const { works } = result.structuredContent as { works: Book[] };
    expect(works.map((w) => w.subtitle)).toEqual([
      'Applications, Challenges, and Ethics',
      undefined,
    ]);
    expect(works[1]).not.toHaveProperty('subtitle');
    expect(works.map((w) => w.isbn)).toEqual([['9781032694238'], ['9783035734560']]);
    expect(textOf(result)).toContain(
      '### Marketing and Gamification\n*Applications, Challenges, and Ethics*\n**DOI:** 10.4324/9781032694238',
    );
    expect(textOf(result)).toContain(
      '### Journal of Nano Research Vol. 53\n**DOI:** 10.4028/b-orkie8',
    );
  });

  it('gives an original title that differs from the title a line of its own', async () => {
    serve({
      DOI: '10.5555/audit',
      title: ['Agency Problem and Audit Effort'],
      'original-title': ['대리인문제와 감사노력'],
    });

    const result = await runToolContract(searchWorksTool, { query: 'q' });

    expect(firstWork(result)).toEqual({
      doi: '10.5555/audit',
      title: 'Agency Problem and Audit Effort',
      originalTitle: '대리인문제와 감사노력',
    });
    expect(textOf(result)).toContain(
      '### Agency Problem and Audit Effort\n**Original title:** 대리인문제와 감사노력\n**DOI:** 10.5555/audit',
    );
  });

  it('returns every title and subtitle of a trilingual article, each further one on its own line', async () => {
    serve(MASKO);

    const result = await runToolContract(searchWorksTool, { query: 'q' });

    expect(firstWork(result)).toMatchObject({
      title: MASKO_TITLES[0],
      titles: MASKO_TITLES,
      subtitle: MASKO_SUBTITLES[0],
      subtitles: MASKO_SUBTITLES,
    });
    expect(textOf(result).split('\n').slice(0, 7)).toEqual([
      `### ${MASKO_TITLES[0]}`,
      `*${MASKO_SUBTITLES[0]}*`,
      `**Other title:** ${MASKO_TITLES[1]}`,
      `**Other title:** ${MASKO_TITLES[2]}`,
      `**Other subtitle:** ${MASKO_SUBTITLES[1]}`,
      `**Other subtitle:** ${MASKO_SUBTITLES[2]}`,
      '**DOI:** 10.7202/1116509ar | **Type:** journal-article',
    ]);
  });

  it.each([
    ['title', { title: MASKO_TITLES[0], titles: MASKO_TITLES }, 'Other title'],
    ['subtitle', { subtitle: MASKO_SUBTITLES[0], subtitles: MASKO_SUBTITLES }, 'Other subtitle'],
    ['DOI', {}, undefined],
  ])('returns the titles fields ["%s"] selects, and no others', async (name, expected, label) => {
    serve(MASKO);

    const result = await runToolContract(searchWorksTool, { query: 'q', fields: [name] } as never);

    expect(firstWork(result)).toEqual({ doi: '10.7202/1116509ar', ...expected });
    const labels = textOf(result).match(/Other \w+(?=:\*\*)/g) ?? [];
    expect(labels).toEqual(label ? [label, label] : []);
  });

  it('says in fields that a title name fills the list too, and when the list comes back', () => {
    const description = searchWorksTool.input.shape.fields.description;
    expect(description).toContain('title → title and titles, subtitle → subtitle and subtitles,');
    expect(description).toContain('titles and subtitles only where it deposits two or more');
  });

  it('omits a title deposited blank, heading the row with its DOI', async () => {
    serve({ DOI: '10.5555/blank', title: [' '], subtitle: [], editor: [], ISBN: [] });

    const result = await runToolContract(searchWorksTool, { query: 'q' });

    expect(firstWork(result)).toEqual({ doi: '10.5555/blank' });
    expect(textOf(result).split('\n').slice(0, 2)).toEqual([
      '### 10.5555/blank',
      '**DOI:** 10.5555/blank',
    ]);
  });

  /** The deposited order of the names, less what is not deposited, with nothing else beside them. */
  it.each([
    ['subtitle', MARKETING, { subtitle: 'Applications, Challenges, and Ethics' }],
    ['editor', HEGEL, { editorCount: 1, editors: [{ given: 'Dean', family: 'Moyar' }] }],
    ['ISBN', HEGEL, { isbn: ['9780199355228'] }],
    ['original-title', UROLOGY, { originalTitle: UROLOGY_TITLE }],
  ])('returns doi and its own field alone under fields ["%s"]', async (name, record, expected) => {
    serve(record);

    const result = await runToolContract(searchWorksTool, { query: 'q', fields: [name] } as never);

    expect(selected()).toEqual(['DOI', name]);
    expect(firstWork(result)).toEqual({ doi: record.DOI, ...expected });
  });

  /** An organization that edits a volume deposits `name` alone. */
  it('returns an editor in the shape an author has, name-only entries included', async () => {
    const people = [
      { given: 'Dean', family: 'Moyar', sequence: 'first', ORCID: 'https://orcid.org/0' },
      { name: 'IEEE &amp; Friends', sequence: 'additional', affiliation: [] },
    ];
    serve({ DOI: '10.5555/both', author: people, editor: people });

    const result = await runToolContract(searchWorksTool, { query: 'q' });

    const names = [{ given: 'Dean', family: 'Moyar' }, { name: 'IEEE & Friends' }];
    expect(firstWork(result)).toEqual({
      doi: '10.5555/both',
      authorCount: 2,
      authors: names,
      editorCount: 2,
      editors: names,
    });
    expect(textOf(result)).toContain(
      '**Authors:** Dean Moyar, IEEE & Friends\n**Editors:** Dean Moyar, IEEE & Friends\n',
    );
  });

  it('takes rows 1000 with editors selected, with no clamp notice', async () => {
    http.route({
      match: WORKS,
      respond: () =>
        workList(Array.from({ length: 1000 }, (_, i) => ({ ...HEGEL, DOI: `10.5555/e${i}` }))),
    });

    const result = await runToolContract(searchWorksTool, {
      filter: { type: 'edited-book' },
      fields: ['DOI', 'title', 'editor'],
      rows: 1000,
    });

    expect(new URL(http.calls[0]?.request.url ?? '').searchParams.get('rows')).toBe('1000');
    expect((result.structuredContent as { works: Book[] }).works).toHaveLength(1000);
    expect((result.structuredContent as { notice?: string }).notice).toBeUndefined();
  });
});

/** `authorLimit` cuts the editor list as it cuts the author list, each on its own. */
describe('crossref_search_works editor cap', () => {
  const people = (count: number, prefix = 'E') =>
    Array.from({ length: count }, (_, i) => ({ given: `${prefix}${i}`, family: 'Name' }));

  type Page = {
    works: {
      authors?: unknown[];
      authorCount?: number;
      editors?: { given: string }[];
      editorCount?: number;
    }[];
    truncated?: boolean;
    cap?: number;
    notice?: string;
  };

  async function page(records: Record<string, unknown>[], input: Record<string, unknown>) {
    serve(...records);
    const result = await runToolContract(searchWorksTool, { query: 'q', ...input } as never);
    expect(result.isError).toBeFalsy();
    return { page: result.structuredContent as Page, text: textOf(result) };
  }

  const EDITORS_CUT_AT_3 =
    'Editor lists were capped at 3 per work — 1 of the 2 works on this page carries more editors than are shown. Each work reports its full deposited total as editorCount; call crossref_get_work with that work doi for its whole editor list, or raise authorLimit to widen the cap here.';

  it('cuts a long editor list, reporting the total and the route to the rest on both surfaces', async () => {
    const { page: cut, text } = await page(
      [
        { DOI: '10.5555/ten', editor: people(10) },
        { DOI: '10.5555/three', editor: people(3) },
      ],
      { authorLimit: 3 },
    );

    expect(cut.works.map((w) => [w.editors?.length, w.editorCount])).toEqual([
      [3, 10],
      [3, 3],
    ]);
    expect(cut.works[0]?.editors?.map((e) => e.given)).toEqual(['E0', 'E1', 'E2']);
    expect(cut).toMatchObject({ truncated: true, cap: 3, notice: EDITORS_CUT_AT_3 });
    expect(text).toContain(EDITORS_CUT_AT_3);
    expect(text).toContain(
      '**Editors:** E0 Name, E1 Name, E2 Name — showing 3 of 10; call crossref_get_work with doi 10.5555/ten for the whole list',
    );
    expect(text.match(/showing/g)).toHaveLength(1);
  });

  it('leaves a list at the limit whole, with nothing claiming it was cut', async () => {
    const { page: whole, text } = await page([{ DOI: '10.5555/w', editor: people(25) }], {});

    expect(whole.works[0]?.editors).toHaveLength(25);
    expect(whole).not.toHaveProperty('truncated');
    expect(whole).not.toHaveProperty('cap');
    expect(whole.notice).toBeUndefined();
    expect(text).not.toContain('showing');
  });

  it('names an author, an editor, and a funder cut in one notice, each with its own count', async () => {
    const { page: cut, text } = await page(
      [
        {
          DOI: '10.5555/all',
          author: people(5, 'A'),
          editor: people(4),
          funder: makeFunders(6),
        },
        { DOI: '10.5555/authors', author: people(4, 'A') },
      ],
      { fields: ['author', 'editor', 'funder'], authorLimit: 3, funderLimit: 2 },
    );

    expect(cut.works[0]).toMatchObject({ authorCount: 5, editorCount: 4, funderCount: 6 });
    expect(cut).toMatchObject({ truncated: true, cap: 3 });
    const notice = [
      'Author lists were capped at 3 per work — 2 of the 2 works on this page carry more authors than are shown. Each work reports its full deposited total as authorCount; call crossref_get_work with that work doi to page its whole author list, or raise authorLimit to widen the cap here.',
      EDITORS_CUT_AT_3,
      'Funder lists were capped at 2 per work — 1 of the 2 works on this page carries more funders than are shown. Each work reports its full deposited total as funderCount; call crossref_get_work with that work doi for its whole funder list, or raise funderLimit to widen the cap here.',
    ].join(' ');
    expect(cut.notice).toBe(notice);
    expect(text).toContain(notice);
  });

  it('reports no author cut on a page whose editors alone were cut, and the reverse', async () => {
    const record = { DOI: '10.5555/w', author: people(2, 'A'), editor: people(4) };
    const editors = await page([record], { authorLimit: 3 });
    expect(editors.page.notice).toMatch(/^Editor lists were capped at 3 per work/);
    expect(editors.page.notice).not.toContain('Author lists');

    http.reset();
    const authors = await page([{ ...record, author: people(4, 'A'), editor: people(2) }], {
      authorLimit: 3,
    });
    expect(authors.page.notice).toMatch(/^Author lists were capped at 3 per work/);
    expect(authors.page.notice).not.toContain('Editor lists');
  });

  const CLAMPED = 'authorLimit 1000 is above the per-call cap of 500, so 500 was applied.';
  it.each([
    ['editor alone', ['DOI', 'editor'], CLAMPED],
    ['author alone', ['DOI', 'author'], CLAMPED],
    ['neither', ['DOI', 'title'], undefined],
  ])('clamps authorLimit when the selection reads it: %s', async (_label, fields, notice) => {
    const { page: read } = await page([{ DOI: '10.5555/w', title: ['T'], editor: people(2) }], {
      fields,
      authorLimit: 1000,
    });

    expect(read.notice).toBe(notice);
  });

  it('offers no larger authorLimit for a list still cut at 500', async () => {
    const { page: cut } = await page([{ DOI: '10.5555/w', editor: people(501) }], {
      authorLimit: 500,
    });

    expect(cut.works[0]?.editors).toHaveLength(500);
    expect(cut.notice).toContain(
      'for its whole editor list — 500 is the most authorLimit applies, so a larger value widens nothing here.',
    );
    expect(cut.notice).not.toContain('raise authorLimit');
  });
});

/**
 * The people deposited outside the author and editor lists. How a role is read and which entries
 * are left out is tabled in `work-contributors.test.ts`; these prove the row, over captured
 * records where one shows the case.
 */
describe('crossref_search_works contributors', () => {
  const REVIEW = captured('10.5256_f1000research.210046.r547643.json');
  const CHAIRED = captured('10.32469_10355_60386.json');
  const PLACEHOLDER = captured('10.14264_d171147.json');

  const readers = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ family: `R${i}`, role: [{ role: 'reader' }] }));

  it.each([
    [
      'the reviewer of a peer review',
      REVIEW,
      { given: 'İpek', family: 'Saralar', roles: ['reviewer'] },
      '**Contributors:** İpek Saralar (reviewer)',
    ],
    [
      'the chair of a thesis',
      CHAIRED,
      { given: 'Bradley R.', family: 'Curs', roles: ['chair'] },
      '**Contributors:** Bradley R. Curs (chair)',
    ],
  ])('returns %s with fields omitted, on both surfaces', async (_label, record, person, line) => {
    serve(record);

    const result = await runToolContract(searchWorksTool, { filter: { doi: String(record.DOI) } });

    expect(firstWork(result)).toMatchObject({ contributorCount: 1, contributors: [person] });
    expect(textOf(result).split('\n')).toContain(line);
  });

  it.each([
    ['contributor', ['DOI', 'contributor', 'chair']],
    ['chair', ['DOI', 'chair', 'contributor']],
  ])('returns doi and every contributor alone under fields ["%s"]', async (name, names) => {
    serve({
      DOI: '10.5555/thesis',
      author: [{ family: 'X' }],
      contributor: [{ family: 'B', role: [{ role: 'reader' }] }],
      chair: [{ family: 'A', role: [{ role: 'chair' }] }],
    });

    const result = await runToolContract(searchWorksTool, { query: 'q', fields: [name] } as never);

    expect(selected()).toEqual(names);
    expect(firstWork(result)).toEqual({
      doi: '10.5555/thesis',
      contributorCount: 2,
      contributors: [
        { family: 'B', roles: ['reader'] },
        { family: 'A', roles: ['chair'] },
      ],
    });
  });

  it('counts and returns nobody for the entry of a thesis that names no one', async () => {
    serve(PLACEHOLDER);

    const result = await runToolContract(searchWorksTool, { query: 'q' });

    expect(firstWork(result)).toMatchObject({ authorCount: 1 });
    expect(firstWork(result)).not.toHaveProperty('contributors');
    expect(firstWork(result)).not.toHaveProperty('contributorCount');
    expect(textOf(result)).not.toContain('Contributors:');
  });

  it('shows a contributor deposited with a role and no name', async () => {
    serve({
      DOI: '10.5555/anonymous',
      contributor: [
        { sequence: 'first', role: [{ role: 'reviewer' }, { role: 'other' }] },
        { family: 'Named', role: [null] },
      ],
    });

    const result = await runToolContract(searchWorksTool, { query: 'q' });

    expect(firstWork(result)).toMatchObject({
      contributorCount: 2,
      contributors: [{ roles: ['reviewer', 'other'] }, { family: 'Named' }],
    });
    expect(textOf(result)).toContain('**Contributors:** (unknown) (reviewer, other), Named\n');
  });

  it('cuts the list at authorLimit after leaving out the empty entries, saying so on both surfaces', async () => {
    serve(
      {
        DOI: '10.5555/four',
        author: [{ family: 'A' }],
        contributor: [{ sequence: 'additional', role: [null] }, ...readers(3)],
        chair: [{ family: 'C' }],
      },
      { DOI: '10.5555/two', contributor: readers(2) },
    );

    const result = await runToolContract(searchWorksTool, { query: 'q', authorLimit: 2 });

    const page = result.structuredContent as Record<string, unknown> & {
      works: Record<string, unknown>[];
    };
    const [cut, whole] = page.works;
    expect(cut).toMatchObject({
      contributorCount: 4,
      contributors: [
        { family: 'R0', roles: ['reader'] },
        { family: 'R1', roles: ['reader'] },
      ],
    });
    expect(whole).toMatchObject({ contributorCount: 2 });
    const notice =
      'Contributor lists were capped at 2 per work — 1 of the 2 works on this page carries more contributors than are shown. Each work reports its full deposited total as contributorCount; call crossref_get_work with that work doi for its whole contributor list, or raise authorLimit to widen the cap here.';
    expect(page).toMatchObject({ truncated: true, cap: 2, notice });
    expect(textOf(result)).toContain(notice);
    expect(textOf(result)).toContain(
      '**Contributors:** R0 (reader), R1 (reader) — showing 2 of 4; call crossref_get_work with doi 10.5555/four for the whole list',
    );
  });

  it.each([['contributor'], ['chair']])(
    'reads authorLimit for fields ["%s"], naming its clamp',
    async (name) => {
      serve({ DOI: '10.5555/w', [name]: readers(1) });

      const result = await runToolContract(searchWorksTool, {
        query: 'q',
        fields: [name],
        authorLimit: 1000,
      } as never);

      expect((result.structuredContent as { notice?: string }).notice).toBe(
        'authorLimit 1000 is above the per-call cap of 500, so 500 was applied.',
      );
    },
  );
});

/**
 * The people of a row as 0.7.0 returned them, with the name suffixes it dropped, both surfaces, by
 * record: what a caller who asks for no `authorDetails` still gets. The file is never regenerated.
 * The captured records hold ORCIDs, affiliations, a cut author list, and editor lists; the deposited
 * ones hold what no captured record does.
 */
describe('crossref_search_works people named alone', () => {
  const PEOPLE = [
    captured('10.1101_2020.03.22.002386.json'),
    captured('10.1096_fasebj.29.1_supplement.729.14.json'),
    captured('10.1093_oxfordhb_9780199355228.001.0001.json'),
    captured('10.47094_978-65-6036-545-2.json'),
    captured('10.1039_d4ra08825e_v2_review1.json'),
    {
      DOI: '10.5555/roles',
      author: [
        {
          given: 'Harry Y.',
          family: 'McSween',
          suffix: 'Jr.',
          ORCID: 'https://orcid.org/0000-0001-5000-0007',
          sequence: 'first',
          affiliation: [{ name: 'University of *Tennessee*' }],
          role: [
            { role: 'author', vocabulary: 'crossref' },
            { role: 'corresponding-author', vocabulary: 'crossref' },
          ],
        },
        { name: 'ATLAS &amp; CMS', sequence: 'additional', affiliation: [] },
        { sequence: 'additional', affiliation: [], role: [null] },
      ],
      editor: [{ family: 'Moyar', role: [{ role: 'editor' }, { role: 'supervision' }] }],
    },
    { DOI: '10.5555/nobody', author: [], editor: [] },
  ];

  it('returns every row as it was, on both surfaces', async () => {
    const out: Record<string, unknown> = {};
    for (const record of PEOPLE) {
      http.reset();
      serve(record);
      const result = await runToolContract(searchWorksTool, {
        query: 'q',
        fields: ['author', 'editor'],
      });
      out[record.DOI as string] = {
        structuredContent: result.structuredContent,
        text: textOf(result),
      };
    }

    await expect(`${JSON.stringify(out, null, 2)}\n`).toMatchFileSnapshot(
      '../fixtures/works/__snapshots__/search-works-people.snap',
    );
  });
});

/**
 * Each person of a row as crossref_get_work returns them, on request. The shapes and the line are
 * that tool's, tabled in `work-contributors.test.ts`; these prove the switch, the rows it leaves
 * alone, and the list each work's people become.
 */
describe('crossref_search_works authorDetails', () => {
  /** Six authors at two institutions, three with an ORCID. */
  const WEI_WANG = captured('10.26434_chemrxiv-2025-l1bzs.json');
  const CREDITED = captured('10.3390_lubricants14090356.json');
  const PNNL = {
    name: 'Pacific Northwest National Laboratory',
    ror: 'https://ror.org/05h992307',
  };

  type Row = Record<string, unknown> & {
    doi: string;
    authors?: Record<string, unknown>[];
    editors?: Record<string, unknown>[];
    contributors?: Record<string, unknown>[];
  };

  async function search(records: Record<string, unknown>[], input: Record<string, unknown>) {
    http.reset();
    serve(...records);
    const result = await runToolContract(searchWorksTool, { query: 'q', ...input } as never);
    expect(result.isError).toBeFalsy();
    return {
      structured: result.structuredContent as Record<string, unknown> & { works: Row[] },
      text: textOf(result),
      url: http.calls[0]?.request.url,
    };
  }

  it('says where each author is, one to a line, for the author a coauthor made match', async () => {
    const { structured, text } = await search([WEI_WANG], { authorDetails: true });

    expect(structured.works[0]?.authors?.[3]).toEqual({
      given: 'Wei',
      family: 'Wang',
      orcid: 'https://orcid.org/0000-0002-5453-4695',
      affiliation: [PNNL],
    });
    // Deposited without an ORCID.
    expect(structured.works[0]?.authors?.[1]).toEqual({
      given: 'Heather',
      family: 'Job',
      affiliation: [PNNL],
    });
    expect(text).toContain(
      '\n\n**Authors:**\n- Clara Tamura [ORCID: https://orcid.org/0009-0002-7738-7760] — University of Washington (https://ror.org/00cvxb145)\n',
    );
    expect(text.split('\n')).toContain(
      '- Wei Wang [ORCID: https://orcid.org/0000-0002-5453-4695] — Pacific Northwest National Laboratory (https://ror.org/05h992307)',
    );
  });

  it.each([
    ['omitted fields', {}],
    ['people fields', { fields: ['author', 'editor', 'contributor', 'chair'] }],
    ['a cut list', { authorLimit: 1 }],
    ['every field', { fields: ACCEPTED }],
  ])('returns the same page for false as for nothing, with %s', async (_label, input) => {
    const records = RECORDS.map(({ score: _score, ...record }) => record);
    const page = { rows: records.length, ...input };

    const omitted = await search(records, page);
    const off = await search(records, { ...page, authorDetails: false });

    expect(off).toEqual(omitted);
    expect(JSON.stringify(off.structured.works.map((w) => [w.authors, w.editors]))).not.toMatch(
      /"(orcid|affiliation|roles)"/,
    );
  });

  it('changes nothing, and raises nothing, when fields selects no one', async () => {
    const without = await search([WEI_WANG], { fields: ['title'] });
    const withDetails = await search([WEI_WANG], { fields: ['title'], authorDetails: true });

    expect(withDetails).toEqual(without);
  });

  it('asks Crossref for the same page, at the rows its fields allow', async () => {
    const page = { fields: ['DOI', 'author'], rows: 1000 };
    const without = await search([WEI_WANG], page);
    const withDetails = await search([WEI_WANG], { ...page, authorDetails: true });

    expect(withDetails.url).toBe(without.url);
    expect(new URL(withDetails.url ?? '').searchParams.get('rows')).toBe('1000');
    expect(withDetails.structured).not.toHaveProperty('notice');
  });

  it('returns each person of every captured record as crossref_get_work does, author order aside', async () => {
    const { structured } = await search(RECORDS, {
      rows: RECORDS.length,
      authorLimit: 500,
      authorDetails: true,
    });

    expect(structured.works).toHaveLength(RECORDS.length);
    let detailed = 0;
    for (const [i, row] of structured.works.entries()) {
      http.reset();
      http.route({ match: /./, respond: () => singleRecord({ ...RECORDS[i], subtype: 'other' }) });
      const result = await runToolContract(getWorkTool, { doi: row.doi, limit: 500 });
      const whole = result.structuredContent as Row;
      for (const list of ['authors', 'editors', 'contributors'] as const) {
        const people = whole[list]?.map(({ sequence: _sequence, ...person }) => person);
        expect(row[list], `${row.doi} ${list}`).toEqual(people);
        detailed += people?.filter((p) => p.orcid ?? p.affiliation ?? p.roles).length ?? 0;
      }
    }
    expect(detailed).toBeGreaterThan(200);
  });

  it('carries the roles of an author beyond authorship', async () => {
    const { structured, text } = await search([CREDITED], { authorDetails: true });

    expect(structured.works[0]?.authors?.[3]).toMatchObject({
      family: 'Li',
      roles: ['writing-review-editing', 'supervision', 'project-administration'],
    });
    expect(text).toContain(
      '- Kun Li [roles: writing-review-editing, supervision, project-administration] — Hefei General Machinery Research Institute Co., Ltd., Hefei 230031, China\n',
    );
  });

  /** One of everything: a person with nothing deposited, an organization, and all three lists. */
  const MIXED = {
    DOI: '10.5555/mixed',
    title: ['Mixed'],
    author: [
      { given: 'A', family: 'One', ORCID: 'https://orcid.org/1', sequence: 'first' },
      { name: 'Group', affiliation: [], sequence: 'additional' },
      { sequence: 'additional', affiliation: [], role: [null] },
    ],
    editor: [{ family: 'E', affiliation: [{ name: 'MIT' }, { name: 'ETH *Z*' }] }],
    chair: [{ family: 'C', role: [{ role: 'chair' }], ORCID: 'https://orcid.org/2' }],
    'is-referenced-by-count': 3,
  };

  it('lists all three groups one person to a line, each list closed before what follows it', async () => {
    const { structured, text } = await search([MIXED, { DOI: '10.5555/next', title: ['Next'] }], {
      authorDetails: true,
    });

    expect(structured.works[0]).toMatchObject({
      authors: [{ given: 'A', family: 'One', orcid: 'https://orcid.org/1' }, { name: 'Group' }, {}],
      editors: [{ family: 'E', affiliation: [{ name: 'MIT' }, { name: 'ETH *Z*' }] }],
      contributors: [{ family: 'C', roles: ['chair'], orcid: 'https://orcid.org/2' }],
    });
    expect(commonmark(text)).toContain(
      [
        '<p><strong>Authors:</strong></p>',
        '<ul>',
        '<li>A One [ORCID: https://orcid.org/1]</li>',
        '<li>Group</li>',
        '<li>(unknown)</li>',
        '</ul>',
        '<p><strong>Editors:</strong></p>',
        '<ul>',
        '<li>E — MIT, ETH *Z*</li>',
        '</ul>',
        '<p><strong>Contributors:</strong></p>',
        '<ul>',
        '<li>C [ORCID: https://orcid.org/2] [roles: chair]</li>',
        '</ul>',
        '<p><strong>Cited by:</strong> 3</p>',
        '<h3>Next</h3>',
      ].join('\n'),
    );
  });

  it('keeps one person to a line for a work that deposits names alone beside one that does not', async () => {
    const { text } = await search(
      [MIXED, { DOI: '10.5555/names', author: [{ family: 'P' }, { family: 'Q' }] }],
      { authorDetails: true },
    );

    expect(text).toContain('\n**Authors:**\n- P\n- Q\n');
  });

  it('reads as names alone on a page where nobody deposits more', async () => {
    const records = [{ DOI: '10.5555/names', author: [{ family: 'P' }, { family: 'Q' }] }];
    const without = await search(records, {});

    expect(await search(records, { authorDetails: true })).toEqual(without);
    expect(without.text).toContain('**Authors:** P, Q\n');
  });

  it('keeps the full count and the notice of a list cut at authorLimit', async () => {
    const { structured, text } = await search([MIXED], { authorDetails: true, authorLimit: 1 });
    const off = await search([MIXED], { authorLimit: 1 });

    expect(structured.works[0]).toMatchObject({
      authorCount: 3,
      authors: [{ orcid: 'https://orcid.org/1' }],
      editorCount: 1,
      contributorCount: 1,
    });
    expect(structured).toMatchObject({ truncated: true, cap: 1, notice: off.structured.notice });
    expect(structured.notice).toMatch(/^Author lists were capped at 1 per work/);
    expect(text).toContain(
      '**Authors:** showing 1 of 3; call crossref_get_work with doi 10.5555/mixed to page the rest\n- A One [ORCID: https://orcid.org/1]\n\n**Editors:**\n',
    );
  });
});

/** The times crossref_search_works sorts and filters on, over a captured record. */
describe('crossref_search_works created and deposited', () => {
  const NUMPY_RECORD = captured('10.1038_s41586-020-2649-2.json');

  it('returns both under fields ["created", "deposited"], on both surfaces', async () => {
    serve(NUMPY_RECORD, { DOI: '10.5555/undated' });

    const result = await runToolContract(searchWorksTool, {
      query: 'q',
      fields: ['DOI', 'created', 'deposited'],
      rows: 1000,
    });

    expect(selected()).toEqual(['DOI', 'created', 'deposited']);
    expect(new URL(http.calls[0]?.request.url ?? '').searchParams.get('rows')).toBe('1000');
    expect((result.structuredContent as { works: WorkOut[] }).works).toEqual([
      {
        doi: '10.1038/s41586-020-2649-2',
        created: '2020-09-17T16:48:17Z',
        deposited: '2024-08-13T22:15:12Z',
      },
      { doi: '10.5555/undated' },
    ]);
    const text = textOf(result);
    expect(text).toContain(
      '**Registered:** 2020-09-17T16:48:17Z\n**Deposited:** 2024-08-13T22:15:12Z\n',
    );
    expect(text.match(/\*\*Registered:\*\*/g)).toHaveLength(1);
    expect((result.structuredContent as { notice?: string }).notice).toBeUndefined();
  });

  it.each([
    ['fields omitted', {}, []],
    ['fields empty', { fields: [] }, []],
    ['created alone', { fields: ['created'] }, ['created']],
    ['deposited alone', { fields: ['deposited'] }, ['deposited']],
  ])('returns only what is named with %s, whatever the record holds', async (_, input, keys) => {
    http.route({ match: WORKS, respond: () => workList([NUMPY_RECORD]) });

    const work = firstWork(
      await runToolContract(searchWorksTool, { query: 'q', ...input } as never),
    );

    expect(Object.keys(work).filter((key) => ['created', 'deposited'].includes(key))).toEqual(keys);
  });
});

/**
 * The 1000-row tier reaches pages Crossref cannot assemble when their works carry very long
 * author lists. The body is the one it sent for 297 collaboration papers under
 * `select=DOI,title,author`, its stack cut to one frame.
 */
it('fails a 1000-row author page Crossref refuses as too large with the advice to halve rows', async () => {
  http.route({
    match: WORKS,
    respond: () =>
      Response.json(
        {
          status: 'error',
          'message-type': 'exception',
          'message-version': '1.0.0',
          message: {
            name: 'class org.apache.http.ContentTooLongException',
            description:
              'org.apache.http.ContentTooLongException: entity content is too long [145009051] for the configured buffer limit [104857600]',
            message:
              'entity content is too long [145009051] for the configured buffer limit [104857600]',
            stack: [
              'org.elasticsearch.client.HeapBufferedAsyncResponseConsumer.onEntityEnclosed(HeapBufferedAsyncResponseConsumer.java:76)',
            ],
            cause: null,
          },
        },
        { status: 500 },
      ),
  });

  const result = await runToolContract(searchWorksTool, {
    filter: { prefix: '10.1103', funder: '501100013699' },
    fields: ['DOI', 'title', 'author'],
    rows: 1000,
  });

  expect(new URL(http.calls[0]?.request.url ?? '').searchParams.get('rows')).toBe('1000');
  expect(result.isError).toBe(true);
  const { error } = result.structuredContent as {
    error: { data: { reason: string; recovery: { hint: string } } };
  };
  expect(error.data.reason).toBe('page_too_large');
  expect(error.data.recovery.hint).toMatch(/halve rows/i);
  expect(renderedText(textOf(result))).toMatch(/halve rows/i);
  expect(http.calls).toHaveLength(1);
});

/**
 * What the default selection leaves a filter of the ~8,000 characters Crossref takes. The input
 * promises 70 DOIs of the long `10.1002/(sici)…` form: the 70 longest found made a request of
 * 7,098 characters on 2026-12-29, this share included.
 */
it.each<[number, Record<string, unknown>]>([
  [302, {}],
  [317, { query: 'graphene' }],
  [337, { query: 'graphene', cursor: '*' }],
  [332, { filter: { type: 'journal-article' } }],
])('asks for the default selection in at most %i characters for %j', async (limit, input) => {
  http.route({ match: WORKS, respond: () => workList([NUMPY]) });

  await runToolContract(searchWorksTool, input);

  const { pathname, search } = new URL(http.calls[0]?.request.url ?? '');
  expect(selected()).toEqual(DEFAULT_SELECT);
  expect((pathname + search).length).toBeLessThanOrEqual(limit);
});

it('says when a filter was matched only as typed, because its other spellings made it too long', async () => {
  http.route({
    match: WORKS,
    respond: (request) =>
      request.url.length > 2_500
        ? new Response('<h1>Bad Message 414</h1>', { status: 414, statusText: 'URI Too Long' })
        : workList([NUMPY]),
  });
  const encoded = Array.from({ length: 40 }, (_, i) => `10.1016/S0140-6736%28${i}%29`);

  const result = await runToolContract(searchWorksTool, {
    filter: { doi: encoded.join(',doi:') },
    fields: ['DOI'],
  });

  expect(firstWork(result).doi).toBe('10.1038/s41586-020-2649-2');
  const notice =
    'With the cleaned-up spelling of its DOIs and titles added, the filter was too long for Crossref, so its values were matched only as typed. Split them across calls to match both spellings.';
  expect((result.structuredContent as { notice?: string }).notice).toBe(notice);
  expect(renderedText(textOf(result))).toContain(notice);
});

/** The two answers Crossref's web server gives a request past its length limit, as captured. */
it.each([
  [414, 'URI Too Long'],
  [431, 'Request Header Fields Too Large'],
])('fails a filter Crossref answers %i with the advice to split it', async (status, reason) => {
  http.route({
    match: WORKS,
    respond: () =>
      new Response(`<h1>Bad Message ${status}</h1><pre>reason: ${reason}</pre>`, {
        status,
        statusText: reason,
        headers: { 'content-type': 'text/html;charset=iso-8859-1' },
      }),
  });

  const result = await runToolContract(searchWorksTool, {
    filter: { doi: Array.from({ length: 250 }, (_, i) => `10.5555/${i}`).join(',doi:') },
    fields: ['DOI'],
  });

  expect(result.isError).toBe(true);
  const { error } = result.structuredContent as {
    error: { code: number; data: { reason: string; recovery: { hint: string } } };
  };
  const recovery =
    'Shorten the query, or split the values a filter lists across several calls. The same request is refused every time.';
  expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
  expect(error.data.reason).toBe('request_too_long');
  expect(error.data.recovery.hint).toBe(recovery);
  expect(renderedText(textOf(result))).toContain(recovery);
  expect(JSON.stringify(error)).not.toContain('api.crossref.test');
  expect(http.calls).toHaveLength(1);
  expect(searchWorksTool.errors?.map((entry) => entry.reason)).toContain('request_too_long');
});

/**
 * The names the journal and funder works-list summaries read: `doi`, `title`, `originalTitle`,
 * `type`, `created`, `published` (the first of three date sources that names one), and
 * `isReferencedByCount`.
 */
const WORKS_LIST_SELECT = [
  'DOI',
  'title',
  'original-title',
  'type',
  'created',
  'published',
  'published-print',
  'published-online',
  'is-referenced-by-count',
];

const FIXTURES = new URL('../fixtures/works/', import.meta.url);

/**
 * Every captured full work record, plus two whose only date sits in a fallback source — no real
 * record lacks `published`, so without them nothing would show the fallbacks are read. Each
 * carries a `score`, as a search page's records do and a single-record fetch's do not, and lacks
 * any key a single-record fetch sends as `null`, as a search page's records do.
 */
const RECORDS: Record<string, unknown>[] = [
  ...readdirSync(FIXTURES)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map(
      (name) =>
        (
          JSON.parse(readFileSync(new URL(name, FIXTURES), 'utf8')) as {
            message: Record<string, unknown>;
          }
        ).message,
    ),
  {
    DOI: '10.5555/print-only',
    type: 'journal-article',
    'published-print': { 'date-parts': [[2019, 4]] },
  },
  {
    DOI: '10.5555/online-only',
    type: 'journal-article',
    'published-online': { 'date-parts': [[2021, 3]] },
  },
].map((record, i) => ({
  ...Object.fromEntries(Object.entries(record).filter(([, value]) => value !== null)),
  score: 40 - i,
}));

/** Whether a request is to this path on the configured Crossref host. */
function crossrefPath(path: string): (request: Request) => boolean {
  return (request) => {
    const url = new URL(request.url);
    return url.hostname === 'api.crossref.test' && url.pathname === path;
  };
}

/**
 * How the works route answers: every record whole, or each cut to the request's `select=` names
 * as Crossref cuts them — less one name, to show the projection reads it.
 */
type Answer = { kind: 'whole' } | { kind: 'selected'; without?: string };

/** One works list, driven through its tool for a page holding every record. */
type WorksListCase = {
  /** The names the list's request must carry in `select=`. */
  select: readonly string[];
  worksPath: string;
  /** Routes the call needs besides its works list — the journal or funder record. */
  setup(): void;
  run(): Promise<ToolResult>;
};

const LISTS: Record<string, WorksListCase> = {
  crossref_search_works: {
    select: DEFAULT_SELECT,
    worksPath: '/works',
    setup: () => {},
    run: () => runToolContract(searchWorksTool, { query: 'q', rows: RECORDS.length }),
  },
  'crossref_search_works naming every field': {
    select: ACCEPTED,
    worksPath: '/works',
    setup: () => {},
    run: () =>
      runToolContract(searchWorksTool, {
        query: 'q',
        fields: ACCEPTED,
        rows: RECORDS.length,
      } as never),
  },
  'crossref_search_journals works list': {
    select: WORKS_LIST_SELECT,
    worksPath: '/works',
    setup: () => {
      http.route({
        match: crossrefPath('/journals/0959-8138'),
        respond: () => singleRecord({ title: 'BMJ', ISSN: ['0959-8138', '1756-1833'] }),
      });
    },
    run: () =>
      runToolContract(searchJournalsTool, {
        issn: '0959-8138',
        include_works: true,
        rows: RECORDS.length,
      }),
  },
  'crossref_search_funders works list': {
    select: WORKS_LIST_SELECT,
    worksPath: '/funders/100000001/works',
    setup: () => {
      http.route({
        match: crossrefPath('/funders/100000001'),
        respond: () => singleRecord({ id: '100000001', name: 'National Science Foundation' }),
      });
    },
    run: () =>
      runToolContract(searchFundersTool, {
        funder_doi: '100000001',
        include_works: true,
        rows: RECORDS.length,
      }),
  },
};

/** Both result surfaces of one call, with the works route answering as `answer` says. */
async function surfaces(list: WorksListCase, answer: Answer) {
  http.reset();
  list.setup();
  http.route({
    match: crossrefPath(list.worksPath),
    respond: (request) => {
      const names = new URL(request.url).searchParams.get('select')?.split(',');
      if (answer.kind === 'whole' || names === undefined) return workList(RECORDS);
      const kept = names.filter((name) => name !== answer.without);
      return workList(
        RECORDS.map((record) =>
          Object.fromEntries(Object.entries(record).filter(([key]) => kept.includes(key))),
        ),
      );
    },
  });
  const result = await list.run();
  expect(result.isError).toBeFalsy();
  const works = http.calls.filter((call) => crossrefPath(list.worksPath)(call.request));
  expect(works).toHaveLength(1);
  return {
    select: new URL(works[0]?.request.url ?? '').searchParams.get('select')?.split(','),
    structured: result.structuredContent,
    text: textOf(result),
  };
}

describe('select= on every works list', () => {
  describe.each(Object.entries(LISTS))('%s', (_, list) => {
    it('names exactly the fields its summary reads', async () => {
      expect((await surfaces(list, { kind: 'whole' })).select).toEqual(list.select);
    });

    /**
     * The guard on the select list: a raw key the projection reads but the select leaves out
     * reaches the projection as absent, so the two outputs part on whichever surface carries it.
     */
    it('projects records cut to its select exactly as it projects them whole', async () => {
      const whole = await surfaces(list, { kind: 'whole' });
      const selected = await surfaces(list, { kind: 'selected' });

      expect(selected.structured).toEqual(whole.structured);
      expect(selected.text).toBe(whole.text);
    });

    it.each(list.select.filter((name) => name !== 'DOI'))(
      'reads %s — a record cut without it projects differently',
      async (name) => {
        const whole = await surfaces(list, { kind: 'whole' });
        const without = await surfaces(list, { kind: 'selected', without: name });

        expect(without.structured).not.toEqual(whole.structured);
      },
    );
  });
});
