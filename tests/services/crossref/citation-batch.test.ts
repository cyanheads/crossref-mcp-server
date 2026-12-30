/**
 * @fileoverview A citation batch at its own seam: the second look at a DOI with no record, the one
 * request for the updates recorded against the works cited, and the deadline both share with the
 * citations. The real client and retry loop run over a fetch fake on fake timers.
 * @module tests/services/crossref/citation-batch.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createFetchMock, createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  answerUpdates,
  askedAbout,
  CORRECTION,
  RETRACTION,
  transformUrl,
  UPDATE_CHECK,
} from '../../helpers/citation-requests.js';
import { answerAfter, hang, workList } from '../../helpers/crossref-responses.js';

vi.mock('@/config/server-config.js', () => ({
  getServerConfig: vi.fn().mockReturnValue({
    mailto: undefined,
    baseUrl: 'https://api.crossref.test',
    timeoutMs: 10_000,
    clampLimits: true,
    normalizeInputs: true,
    retractionReasons: false,
  }),
}));

import { getServerConfig } from '@/config/server-config.js';
import { formatCitations } from '@/services/crossref/citation-batch.js';
import { CrossrefClient } from '@/services/crossref/crossref-client.js';
import type { DoiReading } from '@/services/crossref/doi.js';

const TRANSFORM = /\/transform$/;

const http = createFetchMock();

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  http.reset();
  http.install();
});

afterEach(() => {
  http.restore();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const citation = () => new Response(' @article{OK}\n');
const status = (code: number, body = 'no') => new Response(body, { status: code });
const styleNotFound = () =>
  status(406, '{"code":"style-not-found","message":"Style [x] does not exist"}');

/** A citation response that ended on `url`, as `fetch` reports one it followed a 308 to. */
function redirectedTo(url: string): Response {
  return Object.defineProperties(citation(), {
    redirected: { value: true },
    url: { value: url },
  });
}

/** Start a BibTeX batch, and track whether and how it settled. */
function start(requests: readonly (string | DoiReading)[], signal?: AbortSignal) {
  const state: {
    settled: boolean;
    batch?: Awaited<ReturnType<typeof formatCitations>>;
    error?: unknown;
  } = { settled: false };
  formatCitations(
    new CrossrefClient(),
    requests.map((r) => (typeof r === 'string' ? { doi: r } : r)),
    { format: 'bibtex' },
    createMockContext(signal && { signal }),
  ).then(
    (batch) => Object.assign(state, { settled: true, batch }),
    (error: unknown) => Object.assign(state, { settled: true, error }),
  );
  return state;
}

/** The same, run to its end. */
async function run(requests: readonly (string | DoiReading)[]) {
  const state = start(requests);
  await vi.runAllTimersAsync();
  expect(state.settled).toBe(true);
  return state;
}

const sent = () => http.calls.map(({ request }) => request.url);
const updateChecks = () =>
  http.calls.map(({ request }) => request).filter(({ url }) => UPDATE_CHECK.test(url));

describe('a DOI Crossref has no record of', () => {
  const TYPED = '10.1038/s41586-020-2649-2.';
  const CLEANED = '10.1038/s41586-020-2649-2';
  const request = { doi: TYPED, retryDoi: CLEANED };

  it('is asked for once more under its other spelling, and answers as the one found', async () => {
    http.route(
      { match: transformUrl(TYPED), respond: () => status(404) },
      { match: transformUrl(CLEANED), respond: citation },
      { match: UPDATE_CHECK, respond: answerUpdates() },
    );
    const { batch } = await run([request]);

    expect(batch?.results).toEqual([
      { doi: CLEANED, retriedFrom: TYPED, status: 'ok', citation: '@article{OK}', updates: [] },
    ]);
    expect(updateChecks().map(askedAbout)).toEqual([[CLEANED]]);
  });

  it('is asked for once when there is no other spelling', async () => {
    http.route({ match: TRANSFORM, respond: () => status(404) });
    const { batch } = await run(['10.1038/missing']);

    expect(batch?.results).toEqual([
      {
        doi: '10.1038/missing',
        status: 'error',
        reason: 'doi_not_found',
        message: 'No Crossref record for DOI: 10.1038/missing',
      },
    ]);
    expect(sent()).toEqual([transformUrl('10.1038/missing')]);
  });

  it('is its own failure when it is too long for Crossref to take at all', async () => {
    const long = `10.1000/${'x'.repeat(9_000)}`;
    http.route(
      {
        match: transformUrl(long),
        respond: () => status(414, '<h1>Bad Message 414</h1><pre>reason: URI Too Long</pre>'),
      },
      { match: TRANSFORM, respond: citation },
      { match: UPDATE_CHECK, respond: answerUpdates() },
    );
    const { batch } = await run([long, '10.1038/171737a0']);

    expect(batch?.results).toMatchObject([
      { doi: long, status: 'error', reason: 'doi_not_found' },
      { doi: '10.1038/171737a0', status: 'ok' },
    ]);
  });

  it('names both spellings when neither has a record, under the one typed', async () => {
    http.route({ match: TRANSFORM, respond: () => status(404) });
    const { batch } = await run([request]);

    expect(batch?.results).toEqual([
      {
        doi: TYPED,
        status: 'error',
        reason: 'doi_not_found',
        message: `No Crossref record for DOI: ${TYPED} — also looked up as ${CLEANED}`,
      },
    ]);
    expect(sent()).toEqual([transformUrl(TYPED), transformUrl(CLEANED)]);
  });

  it('is not asked for again when the typed spelling has a record', async () => {
    http.route(
      { match: transformUrl(TYPED), respond: citation },
      { match: UPDATE_CHECK, respond: answerUpdates() },
    );
    const { batch } = await run([request]);

    expect(batch?.results).toMatchObject([{ doi: TYPED, status: 'ok' }]);
    expect(batch?.results[0]).not.toHaveProperty('retriedFrom');
    expect(sent()).toHaveLength(2);
  });

  it('reads a second look that finds a record Crossref cannot format as that DOI’s own', async () => {
    http.route(
      { match: transformUrl(TYPED), respond: () => status(404) },
      {
        match: transformUrl(CLEANED),
        respond: () => status(406, 'No acceptable resource available.'),
      },
    );
    const { batch } = await run([request]);

    expect(batch?.results).toMatchObject([
      { doi: CLEANED, retriedFrom: TYPED, reason: 'format_unavailable' },
    ]);
  });

  it('reads an outage on the second look as an outage, not as no record', async () => {
    http.route(
      { match: transformUrl(TYPED), respond: () => status(404) },
      { match: transformUrl(CLEANED), respond: () => status(503) },
      { match: transformUrl('10.1038/ok'), respond: citation },
      { match: UPDATE_CHECK, respond: answerUpdates() },
    );
    const { batch } = await run([request, '10.1038/ok']);

    expect(batch?.results).toMatchObject([
      { doi: TYPED, status: 'error', reason: 'upstream_unavailable' },
      { doi: '10.1038/ok', status: 'ok' },
    ]);
  });

  it('gives a work its citation when the plain spelling of its DOI went unanswered', async () => {
    let outage = true;
    http.route(
      {
        match: transformUrl(TYPED),
        respond: () => {
          outage = false;
          return status(404);
        },
      },
      {
        match: transformUrl(CLEANED),
        respond: () => (outage ? status(503) : citation()),
      },
      { match: TRANSFORM, respond: citation },
      { match: UPDATE_CHECK, respond: answerUpdates() },
    );
    const { batch } = await run([CLEANED, '10.1038/ok', request]);

    expect(batch?.results).toMatchObject([
      { doi: CLEANED, retriedFrom: TYPED, status: 'ok' },
      { doi: '10.1038/ok', status: 'ok' },
    ]);
    expect(batch?.repeats).toEqual([{ doi: CLEANED }]);
  });

  it.each([
    { failure: 'a 429', respond: () => status(429), reason: 'rate_limited' },
    { failure: 'a rejected style', respond: styleNotFound, reason: 'style_not_found' },
  ])('fails the call on $failure on the second look', async ({ respond, reason }) => {
    http.route(
      { match: transformUrl(TYPED), respond: () => status(404) },
      { match: transformUrl(CLEANED), respond },
      { match: TRANSFORM, respond: citation },
    );
    const { error } = await run([request, '10.1038/never-asked']);

    expect(error).toMatchObject({ data: { reason } });
    expect(sent()).not.toContain(transformUrl('10.1038/never-asked'));
  });
});

/** Crossref prints a style's editor label for a work that has no editor, as MLA's `edited by ,`. */
describe('the label of an editor the work does not have', () => {
  const DOI = '10.1126/science.1225829';
  const PRINTED = 'Jinek, Martin, et al. “A Title.” Science, edited by , vol. 337, 2012.';
  /** The titles `PRINTED` holds, without which no label past the names comes out of it. */
  const RECORD = { title: ['A Title'], 'container-title': ['Science'] };
  /** The one citation, its work answered as `row` cut to the names asked for, as Crossref does. */
  const cite = async (
    row: Record<string, unknown> | undefined,
    { format = 'text', printed = PRINTED }: { format?: 'text' | 'ris'; printed?: string } = {},
  ) => {
    http.route(
      { match: TRANSFORM, respond: () => new Response(printed) },
      {
        match: UPDATE_CHECK,
        respond: ({ url }) => {
          if (!row) return status(503);
          const names = new URL(url).searchParams.get('select')?.split(',') ?? [];
          return workList([
            Object.fromEntries(
              Object.entries({ DOI, ...row }).filter(([key]) => names.includes(key)),
            ),
          ]);
        },
      },
    );
    const { results } = await formatCitations(
      new CrossrefClient(),
      [{ doi: DOI }],
      { format, style: 'modern-language-association' },
      createMockContext(),
    );
    return results[0];
  };

  it.each([
    ['the record says there is none', RECORD],
    ['its title is deposited with markup', { title: ['<i>A</i> Title'] }],
  ])('comes out when %s', async (_, row) => {
    expect(await cite(row)).toMatchObject({
      citation: 'Jinek, Martin, et al. “A Title.” Science, vol. 337, 2012.',
    });
  });

  it.each([
    ['the work has an editor', { ...RECORD, editor: [{ family: 'Moyar' }] }, 'text'],
    [
      'a title of its own reads like one',
      { ...RECORD, 'original-title': ['Smith , ed. Handbook'] },
      'text',
    ],
    [
      'the title of what holds it reads like one',
      { ...RECORD, 'container-title': ['Smith , ed. Handbook'] },
      'text',
    ],
    ['the work could not be read', undefined, 'text'],
    ['the format is not styled text', RECORD, 'ris'],
  ] as const)('stays when %s', async (_, row, format) => {
    expect(await cite(row, { format })).toMatchObject({ citation: PRINTED });
  });

  /**
   * The styles open the citation of a work without authors with its editors. A first author can be
   * deposited as the word itself, as on `10.1088/0957-0233/11/7/704` and `10.3233/ajw230016`.
   */
  it.each([
    [
      'comes out from where the authors would be when there are none',
      ', editor. “A Title.” Science, edited by , vol. 337, 2012.',
      RECORD,
      '“A Title.” Science, vol. 337, 2012.',
    ],
    [
      'stays as the first author, before other names',
      '(eds), M. Kochsiek and M. Gläser. 2000. “A Title.” Science, edited by , vol. 337.',
      { ...RECORD, author: [{ given: 'M Kochsiek and M Gläser', family: '(eds)' }] },
      '(eds), M. Kochsiek and M. Gläser. 2000. “A Title.” Science, vol. 337.',
    ],
    [
      'stays as the only author',
      'editor. (2023). A Title. Science, 337.',
      { ...RECORD, author: [{ family: 'editor' }] },
      'editor. (2023). A Title. Science, 337.',
    ],
  ])('%s', async (_, printed, row, expected) => {
    expect(await cite(row, { printed })).toMatchObject({ citation: expected });
  });

  /** A page of large-collaboration papers holds megabytes of authors, and the check has 10 s. */
  it.each([
    ['text', PRINTED, false],
    ['text', ', editor. “A Title.” Science, vol. 337, 2012.', true],
    ['ris', ', editor. “A Title.” Science, vol. 337, 2012.', false],
  ] as const)('asks for the authors of %s %j: %s', async (format, printed, asked) => {
    await cite(RECORD, { format, printed });
    const select = new URL(updateChecks()[0]?.url ?? '').searchParams.get('select')?.split(',');
    expect(select?.includes('author')).toBe(asked);
  });
});

describe('the updates recorded against the works cited', () => {
  it('are asked for in one request, after every citation has settled', async () => {
    http.route(
      { match: transformUrl('10.1038/missing'), respond: () => status(404) },
      { match: TRANSFORM, respond: citation },
      { match: UPDATE_CHECK, respond: answerUpdates() },
    );
    await run(['10.1038/171737a0', '10.1038/missing', '10.1016/S0140-6736(20)31180-6']);

    expect(sent()).toHaveLength(4);
    const last = new URL(sent()[3] ?? '');
    expect(last.pathname).toBe('/works');
    expect(Object.fromEntries(last.searchParams)).toEqual({
      filter: 'doi:10.1038/171737a0,doi:10.1016/S0140-6736(20)31180-6',
      select: 'DOI,title,original-title,container-title,editor,updated-by',
      rows: '2',
    });
    // An encoded comma takes three characters of the request length Crossref limits.
    expect(last.search).not.toContain('%2C');
  });

  it('come back beside their own work, whatever the letter case and the order', async () => {
    http.route(
      { match: TRANSFORM, respond: citation },
      {
        match: UPDATE_CHECK,
        respond: () =>
          workList([
            { DOI: '10.1016/s0140-6736(20)31180-6', 'updated-by': [CORRECTION, RETRACTION] },
            { DOI: '10.1038/171737a0' },
          ]),
      },
    );
    const { batch } = await run(['10.1038/171737A0', '10.1016/S0140-6736(20)31180-6']);

    expect(batch).toMatchObject({
      updateCheckFailed: false,
      results: [
        { doi: '10.1038/171737A0', updates: [] },
        {
          doi: '10.1016/S0140-6736(20)31180-6',
          updates: [
            { DOI: '10.1016/s0140-6736(20)31249-6', type: 'correction', source: 'publisher' },
            { DOI: '10.1103/physrevlett.125.079901', type: 'retraction', 'record-id': '24033' },
          ],
        },
      ],
    });
  });

  it('cover a full batch, past the 20 rows Crossref sends unasked', async () => {
    http.route(
      { match: TRANSFORM, respond: citation },
      {
        match: UPDATE_CHECK,
        respond: (request) => {
          const rows = Number(new URL(request.url).searchParams.get('rows') ?? 20);
          return workList(
            askedAbout(request)
              .slice(0, rows)
              .map((DOI) => ({ DOI })),
          );
        },
      },
    );
    const dois = Array.from({ length: 25 }, (_, i) => `10.1000/item-${i}`);
    const { batch } = await run(dois);

    expect(updateChecks()).toHaveLength(1);
    expect(batch?.results).toHaveLength(25);
    expect(batch?.results.every((r) => r.status === 'ok' && r.updates?.length === 0)).toBe(true);
  });

  it.each<[string, string, string]>([
    [
      'slashes left as they are',
      '/works/10.3102/01623737004002141/transform',
      '10.3102/01623737004002141',
    ],
    [
      'an encoded slash',
      '/works/10.3102%2F01623737004002141/transform',
      '10.3102/01623737004002141',
    ],
    [
      'the path of the citations in the DOI itself',
      '/works/10.1234/works/transform/7/transform',
      '10.1234/works/transform/7',
    ],
    ['an escape that is none', '/works/10.1000/100%sure/transform', '10.2307/1164009'],
    ['no DOI', '/works//transform', '10.2307/1164009'],
    ['another route', '/works/10.3102/01623737004002141', '10.2307/1164009'],
  ])('are asked for under the DOI an alias led to: %s', async (_label, path, asked) => {
    http.route(
      { match: TRANSFORM, respond: () => redirectedTo(`https://api.crossref.test${path}`) },
      { match: UPDATE_CHECK, respond: answerUpdates({ [asked]: [RETRACTION] }) },
    );
    const { batch } = await run(['10.2307/1164009']);

    expect(updateChecks().map(askedAbout)).toEqual([[asked]]);
    expect(batch?.results).toMatchObject([
      { doi: '10.2307/1164009', updates: [{ type: 'retraction' }] },
    ]);
  });

  it('are asked for once when two DOIs lead to one work, and reach both', async () => {
    http.route(
      {
        match: transformUrl('10.2307/1164009'),
        respond: () => redirectedTo('https://api.crossref.test/works/10.3102/prime/transform'),
      },
      { match: TRANSFORM, respond: citation },
      { match: UPDATE_CHECK, respond: answerUpdates({ '10.3102/prime': [RETRACTION] }) },
    );
    const { batch } = await run(['10.2307/1164009', '10.3102/PRIME']);

    expect(updateChecks()).toHaveLength(1);
    expect(new URL(updateChecks()[0]?.url ?? '').searchParams.get('rows')).toBe('1');
    expect(batch?.results).toMatchObject([
      { doi: '10.2307/1164009', updates: [{ type: 'retraction' }] },
      { doi: '10.3102/PRIME', updates: [{ type: 'retraction' }] },
    ]);
  });

  it('leave out a DOI with a comma, which would refuse the whole filter', async () => {
    http.route(
      { match: TRANSFORM, respond: citation },
      { match: UPDATE_CHECK, respond: answerUpdates() },
    );
    const { batch } = await run(['10.1234/a,b', '10.1038/171737a0']);

    expect(updateChecks().map(askedAbout)).toEqual([['10.1038/171737a0']]);
    expect(batch?.updateCheckFailed).toBe(false);
    expect(batch?.results[0]).not.toHaveProperty('updates');
    expect(batch?.results[1]).toHaveProperty('updates', []);
  });

  it('are not asked for when only DOIs with a comma were cited', async () => {
    http.route({ match: TRANSFORM, respond: citation });
    const { batch } = await run(['10.1234/a,b']);

    expect(updateChecks()).toHaveLength(0);
    expect(batch?.updateCheckFailed).toBe(false);
    expect(batch?.results[0]).not.toHaveProperty('updates');
  });

  it('stay unknown for a DOI with no row, or a row that cannot be read', async () => {
    http.route(
      { match: TRANSFORM, respond: citation },
      {
        match: UPDATE_CHECK,
        respond: () =>
          workList([
            { DOI: '10.1000/unreadable', 'updated-by': [{ DOI: '10.1000/notice' }] },
            null,
            { DOI: '10.1000/read', 'updated-by': [{ ...RETRACTION, updated: {} }] },
          ]),
      },
    );
    const { batch } = await run(['10.1000/no-row', '10.1000/unreadable', '10.1000/read']);

    expect(batch?.updateCheckFailed).toBe(false);
    expect(batch?.results[0]).not.toHaveProperty('updates');
    expect(batch?.results[1]).not.toHaveProperty('updates');
    expect(batch?.results[2]).toMatchObject({ updates: [{ type: 'retraction' }] });
  });

  const tooMany = (retryAfter?: string) =>
    new Response('', { status: 429, headers: retryAfter ? { 'retry-after': retryAfter } : {} });

  it.each([
    { wait: 'the Retry-After it names', retryAfter: '3', answeredAt: 3_000 },
    { wait: 'a second', retryAfter: undefined, answeredAt: 1_000 },
  ])(
    'are asked for again after a 429, once $wait has passed',
    async ({ retryAfter, answeredAt }) => {
      http.route(
        { match: TRANSFORM, respond: citation },
        {
          match: UPDATE_CHECK,
          respond: (request) =>
            updateChecks().length === 1
              ? tooMany(retryAfter)
              : answerUpdates({ '10.1038/171737a0': [CORRECTION] })(request),
        },
      );
      const state = start(['10.1038/171737a0']);
      await vi.advanceTimersByTimeAsync(answeredAt - 1);
      expect(state.settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);

      expect(state.batch).toMatchObject({
        updateCheckFailed: false,
        results: [{ status: 'ok', updates: [{ type: 'correction' }] }],
      });
      expect(updateChecks()).toHaveLength(2);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each([
    { retryAfter: '4', sentAt: [0, 4_000, 8_000], endsAt: 8_000 },
    { retryAfter: undefined, sentAt: [0, 1_000, 3_000, 7_000], endsAt: 7_000 },
    { retryAfter: '11', sentAt: [0], endsAt: 0 },
  ])(
    'are given up on inside one window when every answer is a 429 with Retry-After $retryAfter',
    async ({ retryAfter, sentAt, endsAt }) => {
      const at: number[] = [];
      const began = Date.now();
      http.route(
        { match: TRANSFORM, respond: citation },
        {
          match: UPDATE_CHECK,
          respond: () => {
            at.push(Date.now() - began);
            return tooMany(retryAfter);
          },
        },
      );
      const state = start(['10.1038/171737a0']);
      await vi.advanceTimersByTimeAsync(endsAt);

      expect(at).toEqual(sentAt);
      expect(state.batch).toEqual({
        numbering: 'none',
        repeats: [],
        updateCheckFailed: true,
        results: [{ doi: '10.1038/171737a0', status: 'ok', citation: '@article{OK}' }],
      });
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each<[string, () => Response | Promise<Response>]>([
    ['a 503', () => status(503)],
    ['a 400', () => status(400)],
    ['a 414', () => status(414)],
    ['a network failure', () => Promise.reject(new TypeError('fetch failed'))],
    ['an HTML page', () => new Response('<!DOCTYPE html><html></html>')],
    ['an empty body', () => new Response('')],
    ['a body that is not JSON', () => new Response('{"message":')],
    ['JSON null', () => new Response('null')],
    ['a body with no list', () => Response.json({ message: {} })],
  ])('that end in %s cost the citations nothing, after one attempt', async (_label, respond) => {
    http.route({ match: TRANSFORM, respond: citation }, { match: UPDATE_CHECK, respond });
    const { batch } = await run(['10.1038/171737a0']);

    expect(batch).toEqual({
      numbering: 'none',
      repeats: [],
      updateCheckFailed: true,
      results: [{ doi: '10.1038/171737a0', status: 'ok', citation: '@article{OK}' }],
    });
    expect(updateChecks()).toHaveLength(1);
  });

  /** `10.1016/j.pharma.2011.07.001` in `din-1505-2`, which prints no number, and `nature`. */
  it.each<[string, string, Record<string, unknown>, string[], string]>([
    ['title', '1er semestre 2011. In: J', { title: ['1er semestre 2011'] }, ['1er', '1er'], 'none'],
    [
      'original title',
      '1. 序論. In: J',
      { title: ['Introduction'], 'original-title': ['1. 序論'] },
      ['1. 序論', '1. 序論'],
      'none',
    ],
    ['name', '1.Doe, J. On X. J', { title: ['On X'] }, ['1. Doe', '2. Doe'], 'set'],
  ])('say by the titles beside them whether a citation opens with its %s', async (...row) => {
    const [, body, record, opens, numbering] = row;
    http.route(
      { match: TRANSFORM, respond: () => new Response(body) },
      {
        match: UPDATE_CHECK,
        respond: (request) => workList(askedAbout(request).map((DOI) => ({ DOI, ...record }))),
      },
    );
    const { batch } = await run(['10.1000/a', '10.1000/b']);
    expect(batch).toMatchObject({ numbering, updateCheckFailed: false });
    expect(updateChecks()).toHaveLength(1);
    for (const [index, item] of batch?.results.entries() ?? []) {
      expect((item as { citation: string }).citation.startsWith(opens[index] ?? '-')).toBe(true);
    }
  });

  it('are not asked for when nothing was cited', async () => {
    http.route(
      { match: transformUrl('10.55776/p37291'), respond: () => status(406) },
      { match: TRANSFORM, respond: () => status(404) },
    );
    const { batch } = await run(['10.55776/p37291', '10.1038/missing']);

    expect(updateChecks()).toHaveLength(0);
    expect(batch?.updateCheckFailed).toBe(false);
  });

  it('end with the caller’s cancellation', async () => {
    http.route({ match: TRANSFORM, respond: citation }, { match: UPDATE_CHECK, respond: hang });
    const controller = new AbortController();
    const state = start(['10.1038/171737a0'], controller.signal);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(updateChecks()).toHaveLength(1);
    controller.abort(new Error('caller cancelled'));
    await vi.runAllTimersAsync();

    expect(state.error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('the 45 s a batch may take', () => {
  /** 25 DOIs, the most one call formats, on the anonymous pool's one request at a time. */
  const DOIS = Array.from({ length: 25 }, (_, i) => `10.1000/item-${i}`);

  it('covers 25 citations and the update check', async () => {
    http.route(
      { match: TRANSFORM, respond: answerAfter(1_700, citation) },
      { match: UPDATE_CHECK, respond: answerAfter(2_400, answerUpdates()) },
    );
    const state = start(DOIS);
    await vi.advanceTimersByTimeAsync(25 * 1_700 + 2_400);

    expect(state.batch?.updateCheckFailed).toBe(false);
    expect(state.batch?.results.every((r) => r.status === 'ok' && r.updates)).toBe(true);
  });

  it('covers a second look at every DOI and the update check', async () => {
    http.route(
      { match: /\.\/transform$/, respond: answerAfter(800, () => status(404)) },
      { match: TRANSFORM, respond: answerAfter(800, citation) },
      { match: UPDATE_CHECK, respond: answerAfter(2_400, answerUpdates()) },
    );
    const state = start(DOIS.map((doi) => ({ doi: `${doi}.`, retryDoi: doi })));
    await vi.advanceTimersByTimeAsync(50 * 800 + 2_400);

    expect(state.batch?.updateCheckFailed).toBe(false);
    expect(state.batch?.results.map((r) => r.doi)).toEqual(DOIS);
  });

  it.each([
    { each: 1_000, doneAt: 25_000, endsAt: 35_000, by: "one attempt's window" },
    { each: 1_600, doneAt: 40_000, endsAt: 45_000, by: 'the deadline' },
  ])(
    'ends an update check that never answers at $endsAt ms, by $by, with every citation',
    async ({ each, doneAt, endsAt }) => {
      http.route(
        { match: TRANSFORM, respond: answerAfter(each, citation) },
        { match: UPDATE_CHECK, respond: hang },
      );
      const state = start(DOIS);
      await vi.advanceTimersByTimeAsync(doneAt);
      expect(updateChecks()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(endsAt - doneAt - 1);
      expect(state.settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);

      expect(state.batch?.updateCheckFailed).toBe(true);
      expect(state.batch?.results.filter((r) => r.status === 'ok')).toHaveLength(25);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('ends the batch at 45 s with what it has, and asks nothing after', async () => {
    http.route(
      { match: /item-\d\/transform$/, respond: answerAfter(2_000, citation) },
      { match: TRANSFORM, respond: hang },
    );
    const state = start(DOIS);
    await vi.advanceTimersByTimeAsync(44_999);
    expect(state.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    // Ten answer by 20 s, two spend a 10 s window each, and one is cut at 45 s.
    expect(sent()).toHaveLength(13);
    expect(state.batch?.updateCheckFailed).toBe(true);
    expect(state.batch?.results.filter((r) => r.status === 'ok')).toHaveLength(10);
    expect(state.batch?.results.slice(12)).toEqual(
      DOIS.slice(12).map((doi) => ({
        doi,
        status: 'error',
        reason: 'request_timeout',
        message: "Crossref did not answer within the 45000ms deadline this call's requests share.",
      })),
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is CROSSREF_TIMEOUT_MS when that is longer, for the update check too', async () => {
    vi.mocked(getServerConfig).mockReturnValueOnce({
      mailto: undefined,
      baseUrl: 'https://api.crossref.test',
      timeoutMs: 60_000,
      clampLimits: true,
      normalizeInputs: true,
      retractionReasons: false,
    });
    http.route(
      { match: TRANSFORM, respond: answerAfter(50_000, citation) },
      { match: UPDATE_CHECK, respond: hang },
    );
    const state = start(['10.1038/171737a0']);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(state.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(state.batch).toMatchObject({ updateCheckFailed: true, results: [{ status: 'ok' }] });
  });
});
