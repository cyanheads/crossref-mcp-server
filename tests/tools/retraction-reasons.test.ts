/**
 * @fileoverview The reasons Retraction Watch records, on the update entries of the three tools that
 * return them: supplied, not supplied (the default), not read in time, unreadable, and missing from
 * the data, each on both result surfaces. The definitions build their output schemas from the
 * switch at import, so each posture imports the whole server afresh and drives it over a fetch fake.
 * @module tests/tools/retraction-reasons.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { createFetchMock, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  answerUpdates,
  CORRECTION,
  RETRACTION,
  UPDATE_CHECK,
} from '../helpers/citation-requests.js';
import { renderedText } from '../helpers/content.js';
import {
  answerAfter,
  singleRecord,
  type ToolResult,
  textOf,
  workList,
} from '../helpers/crossref-responses.js';
import { answerData, DATA_URL } from '../helpers/retraction-watch.js';

const DOI = '10.1103/physrevlett.125.016001';
const NOTICE_DOI = '10.1103/physrevlett.125.079901';
const START = Date.UTC(2026, 11, 29, 9);

/** The same retraction as the publisher deposited it. */
const BY_PUBLISHER = { ...RETRACTION, source: 'publisher', 'record-id': undefined };
/** A Retraction Watch entry whose record the data does not hold. */
const UNKNOWN = { ...RETRACTION, 'record-id': '99999999' };

type Entry = Record<string, unknown>;
type Updates = { 'updated-by'?: Entry[]; 'update-to'?: Entry[] };

const http = createFetchMock();

/** The server as it starts with this value of the switch, over the config it reads itself. */
async function startServer(retractionReasons: string | undefined) {
  vi.resetModules();
  vi.stubEnv('CROSSREF_BASE_URL', 'https://api.crossref.test');
  vi.stubEnv('CROSSREF_MAILTO', undefined);
  vi.stubEnv('CROSSREF_RETRACTION_REASONS', retractionReasons);
  const [tools, crossref, retractionWatch] = await Promise.all([
    import('@/mcp-server/tools/definitions/index.js'),
    import('@/services/crossref/crossref-service.js'),
    import('@/services/retraction-watch/retraction-watch-service.js'),
  ]);
  crossref.initCrossrefService();
  retractionWatch.initRetractionWatchService({
    mcpServerName: 'crossref-mcp-server',
    mcpServerVersion: '1.2.3',
  });
  return tools;
}
type Server = Awaited<ReturnType<typeof startServer>>;

/** Each tool called for one work, and where its result carries that work's update links. */
const TOOLS = [
  {
    name: 'crossref_get_work',
    call: ({ getWorkTool }: Server, signal?: AbortSignal) =>
      runToolContract(getWorkTool, { doi: DOI }, signal && { context: { signal } }),
    route: (updates: Updates) =>
      http.route({
        match: `https://api.crossref.test/works/${encodeURIComponent(DOI)}`,
        respond: () => singleRecord({ DOI, title: ['Pentadiamond'], ...updates }),
      }),
    updatedBy: (result: ToolResult) =>
      (result.structuredContent as { updatedBy?: Entry[] }).updatedBy,
    /** What `notice` says of the updates themselves, whether or not reasons are supplied. */
    updateNotice:
      'Crossref records updates to this work: retraction (retraction-watch, publisher); correction (publisher). updatedBy names each notice DOI; call crossref_get_work with one to read it.',
  },
  {
    name: 'crossref_search_works',
    call: ({ searchWorksTool }: Server, signal?: AbortSignal) =>
      runToolContract(
        searchWorksTool,
        { query: 'pentadiamond' },
        signal && { context: { signal } },
      ),
    route: (updates: Updates) =>
      http.route({
        match: /^https:\/\/api\.crossref\.test\/works\?/,
        respond: () => workList([{ DOI, title: ['Pentadiamond'], ...updates }]),
      }),
    updatedBy: (result: ToolResult) =>
      (result.structuredContent as { works: Array<{ updatedBy?: Entry[] }> }).works[0]?.updatedBy,
    updateNotice: '',
  },
  {
    name: 'crossref_format_citations',
    call: ({ formatCitationsTool }: Server, signal?: AbortSignal) =>
      runToolContract(
        formatCitationsTool,
        { dois: [DOI, '10.1000/no-such-work'], format: 'bibtex' },
        signal && { context: { signal } },
      ),
    route: (updates: Updates) =>
      http.route(
        {
          match: `https://api.crossref.test/works/${encodeURIComponent(DOI)}/transform`,
          respond: () => new Response(`@article{Fujii_2020, title={Pentadiamond}, DOI={${DOI}}}`),
        },
        { match: /no-such-work|doi\.org/, respond: () => new Response('', { status: 404 }) },
        { match: UPDATE_CHECK, respond: answerUpdates({ [DOI]: updates['updated-by'] ?? [] }) },
      ),
    updatedBy: (result: ToolResult) =>
      (result.structuredContent as { results: Array<{ updatedBy?: Entry[] }> }).results[0]
        ?.updatedBy,
    updateNotice: `Crossref records updates to 1 cited work: ${DOI} (retraction, correction). updatedBy lists each notice.`,
  },
] as const;

const UPDATED = { year: 2020, month: 8, day: 14 };
const RW_ENTRY = {
  doi: NOTICE_DOI,
  type: 'retraction',
  source: 'retraction-watch',
  recordId: '24033',
  updated: UPDATED,
};
const PUBLISHER_ENTRIES = [
  { doi: NOTICE_DOI, type: 'retraction', source: 'publisher', updated: UPDATED },
  {
    doi: '10.1016/s0140-6736(20)31249-6',
    type: 'correction',
    source: 'publisher',
    updated: { year: 2020, month: 5, day: 30 },
  },
];

const CREDIT =
  'The reasons are from the Retraction Watch data Crossref publishes (https://gitlab.com/crossref/retraction-watch-data), read on 2026-12-29.';
const NOT_READ =
  'The reasons for the retraction-watch entries were not read for this answer, so none carries reasons here. The same call may return them later.';
const NOT_HELD =
  'The Retraction Watch data read on 2026-12-29 does not hold record 99999999, so no reasons are given for it.';

const noticeOf = (result: ToolResult) =>
  (result.structuredContent as { notice?: string }).notice ?? '';
/** The rendered lines naming the notice, one per entry. */
const updateLines = (result: ToolResult) =>
  renderedText(textOf(result))
    .split('\n')
    .filter((line) => line.startsWith(`${NOTICE_DOI} — `));
const dataRequests = () => http.calls.filter(({ request }) => request.url === DATA_URL).length;

/** `notice` holds these sentences in order, on both surfaces. */
function expectNotice(result: ToolResult, ...sentences: string[]) {
  const said = sentences.filter(Boolean).join(' ');
  expect(noticeOf(result)).toContain(said);
  expect(renderedText(textOf(result))).toContain(said);
}

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  http.reset();
  http.install();
});

afterEach(async () => {
  const { getRetractionWatchService } = await import(
    '@/services/retraction-watch/retraction-watch-service.js'
  );
  await getRetractionWatchService().close();
  http.restore();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe.each(TOOLS)('$name, reasons supplied', ({ call, route, updatedBy, updateNotice }) => {
  let server: Server;
  beforeEach(async () => {
    server = await startServer('true');
  });

  it('says why on each retraction-watch entry, and whose the reasons are', async () => {
    route({ 'updated-by': [RETRACTION, BY_PUBLISHER, CORRECTION] });
    http.route({ match: DATA_URL, respond: answerData() });
    const result = await call(server);

    expect(updatedBy(result)).toEqual([
      { ...RW_ENTRY, reasons: ['Error in Analyses', 'Error in Results and/or Conclusions'] },
      ...PUBLISHER_ENTRIES,
    ]);
    expect(updateLines(result)).toEqual([
      `${NOTICE_DOI} — retraction (retraction-watch, record 24033), 2020-08-14 — reasons: Error in Analyses; Error in Results and/or Conclusions`,
      `${NOTICE_DOI} — retraction (publisher), 2020-08-14`,
    ]);
    expectNotice(result, updateNotice, CREDIT);
  });

  it('names a record the data does not hold, and credits no one when nothing was read from it', async () => {
    route({ 'updated-by': [UNKNOWN] });
    http.route({ match: DATA_URL, respond: answerData() });
    const result = await call(server);

    expect(updatedBy(result)).toEqual([{ ...RW_ENTRY, recordId: '99999999' }]);
    expect(updateLines(result)).toEqual([
      `${NOTICE_DOI} — retraction (retraction-watch, record 99999999), 2020-08-14`,
    ]);
    expectNotice(result, NOT_HELD);
    expect(noticeOf(result)).not.toContain('The reasons are from');
  });

  it('answers without reasons when the data takes too long, and with them on a later call', async () => {
    route({ 'updated-by': [RETRACTION, BY_PUBLISHER, CORRECTION] });
    http.route({ match: DATA_URL, respond: answerAfter(20_000, answerData()) });
    const early = call(server);
    await vi.advanceTimersByTimeAsync(5_000);
    const result = await early;
    expect(Date.now() - START).toBe(5_000);

    expect(result.isError).toBeFalsy();
    expect(updatedBy(result)).toEqual([RW_ENTRY, ...PUBLISHER_ENTRIES]);
    expect(updateLines(result)).toEqual([
      `${NOTICE_DOI} — retraction (retraction-watch, record 24033), 2020-08-14`,
      `${NOTICE_DOI} — retraction (publisher), 2020-08-14`,
    ]);
    expectNotice(result, updateNotice, NOT_READ);

    await vi.advanceTimersByTimeAsync(15_000);
    const later = await call(server);
    expect(updatedBy(later)?.[0]?.reasons).toEqual([
      'Error in Analyses',
      'Error in Results and/or Conclusions',
    ]);
    expect(dataRequests()).toBe(1);
  });

  it('answers at once, without reasons, when the data cannot be read', async () => {
    route({ 'updated-by': [RETRACTION] });
    http.route({ match: DATA_URL, respond: () => new Response('down', { status: 503 }) });
    const result = await call(server);
    expect(result.isError).toBeFalsy();
    expect(updatedBy(result)).toEqual([RW_ENTRY]);
    expectNotice(result, NOT_READ);
    expect(Date.now()).toBe(START);
  });

  it('is cancelled by its caller alone, while the download goes on', async () => {
    route({ 'updated-by': [RETRACTION] });
    http.route({ match: DATA_URL, respond: answerAfter(3_000, answerData()) });
    const leaving = new AbortController();
    const gone = call(server, leaving.signal);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(dataRequests()).toBe(1);
    leaving.abort();
    expect((await gone).isError).toBe(true);

    const staying = call(server);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(updatedBy(await staying)?.[0]?.reasons).toHaveLength(2);
    expect(dataRequests()).toBe(1);
  });

  it.each<[string, Updates]>([
    ['no update is recorded', {}],
    ['every update is from a publisher', { 'updated-by': [BY_PUBLISHER, CORRECTION] }],
  ])('requests no data when %s', async (_case, updates) => {
    route(updates);
    const result = await call(server);
    expect(result.isError).toBeFalsy();
    expect(dataRequests()).toBe(0);
    expect(noticeOf(result)).not.toMatch(/reasons/);
  });
});

describe('reasons across a page', () => {
  /** A notice Crossref carries from Retraction Watch, for one work per record ID. */
  const notice = (doi: string, ...recordIds: string[]) => ({
    DOI: doi,
    title: ['Retraction'],
    'update-to': recordIds.map((id) => ({ ...RETRACTION, DOI: `10.1000/${id}`, 'record-id': id })),
  });

  it('come with updateTo entries too, and each missing record is named once', async () => {
    const { searchWorksTool } = await startServer('true');
    http.route(
      {
        match: /^https:\/\/api\.crossref\.test\/works\?/,
        respond: () =>
          workList([
            notice('10.1000/a', '537', '88888888'),
            notice('10.1000/b', '99999999', '227', '88888888'),
            { DOI: '10.1000/c', title: ['Not a notice'] },
          ]),
      },
      { match: DATA_URL, respond: answerData() },
    );
    const result = await runToolContract(searchWorksTool, { query: 'retraction' });
    const { works } = result.structuredContent as {
      works: Array<{ updateTo?: Array<{ recordId: string; reasons?: string[] }> }>;
    };
    expect(
      works.map((work) => work.updateTo?.map(({ recordId, reasons }) => [recordId, reasons])),
    ).toEqual([
      [
        ['537', ['Error in Text', 'Upgrade/Update of Prior Notice(s)']],
        ['88888888', undefined],
      ],
      [
        ['99999999', undefined],
        ['227', ['Error in Data', 'Notice - Limited or No Information']],
        ['88888888', undefined],
      ],
      undefined,
    ]);
    expect(renderedText(textOf(result))).toContain(
      '10.1000/227 — retraction (retraction-watch, record 227), 2020-08-14 — reasons: Error in Data; Notice - Limited or No Information',
    );
    expectNotice(
      result,
      CREDIT,
      'The Retraction Watch data read on 2026-12-29 does not hold records 88888888, 99999999, so no reasons are given for them.',
    );
  });

  it('come with a notice read by its own DOI, which records no update against itself', async () => {
    const { getWorkTool } = await startServer('true');
    http.route(
      {
        match: /^https:\/\/api\.crossref\.test\//,
        respond: () => singleRecord(notice(NOTICE_DOI, '360')),
      },
      { match: DATA_URL, respond: answerData() },
    );
    const result = await runToolContract(getWorkTool, { doi: NOTICE_DOI });
    expect(result.structuredContent).toMatchObject({
      updateTo: [
        {
          recordId: '360',
          reasons: ['Notice - Limited or No Information', 'Objections by Third Party'],
        },
      ],
      notice: CREDIT,
    });
  });
});

/**
 * Crossref has no update type for a reinstatement, and types the entry of a reinstated paper as a
 * retraction. Retraction Watch says which it is.
 */
describe('a record Retraction Watch files under another nature than the entry has', () => {
  const RECORDS = new TextEncoder().encode(
    'Record ID,RetractionNature,Reason\n24033,Retraction,Error in Analyses;\n51529,Reinstatement,Date of Article and/or Notice Unknown;Removed;\n19937,Expression of concern,EOC Lifted;\n77,,Removed;\n',
  );
  const REINSTATED =
    'Retraction Watch files record 51529 as "Reinstatement", where its entry says "retraction": check the page of the work at its publisher before relying on that type.';

  it.each(TOOLS)('is named in the notice of $name', async ({ call, route, updatedBy }) => {
    const server = await startServer('true');
    route({ 'updated-by': [RETRACTION, { ...RETRACTION, 'record-id': '51529' }] });
    http.route({ match: DATA_URL, respond: answerData(RECORDS) });
    const result = await call(server);

    expect(updatedBy(result)).toEqual([
      { ...RW_ENTRY, reasons: ['Error in Analyses'] },
      {
        ...RW_ENTRY,
        recordId: '51529',
        reasons: ['Date of Article and/or Notice Unknown', 'Removed'],
      },
    ]);
    expectNotice(result, CREDIT, REINSTATED);
  });

  it('is named once for each record, and never where the two agree or the data gives none', async () => {
    const { getWorkTool } = await startServer('true');
    const entry = (id: string, type: string) => ({ ...RETRACTION, type, 'record-id': id });
    http.route(
      {
        match: /^https:\/\/api\.crossref\.test\//,
        respond: () =>
          singleRecord({
            DOI,
            title: ['Pentadiamond'],
            'updated-by': [
              entry('51529', 'retraction'),
              entry('19937', 'retraction'),
              entry('51529', 'retraction'),
              entry('77', 'retraction'),
            ],
            'update-to': [entry('19937', 'expression_of_concern'), entry('24033', 'retraction')],
          }),
      },
      { match: DATA_URL, respond: answerData(RECORDS) },
    );
    const result = await runToolContract(getWorkTool, { doi: DOI });
    expectNotice(
      result,
      CREDIT,
      'Retraction Watch files record 51529 as "Reinstatement", where its entry says "retraction", and record 19937 as "Expression of concern", where its entry says "retraction": check the page of the work at its publisher before relying on that type.',
    );
  });
});

describe('a reason holding Markdown', () => {
  it('reads the same on both surfaces', async () => {
    const reason = '*Paper* [Mill](https://example.com) <b>`x`</b>';
    const { getWorkTool } = await startServer('true');
    http.route(
      {
        match: /^https:\/\/api\.crossref\.test\//,
        respond: () => singleRecord({ DOI, title: ['Pentadiamond'], 'updated-by': [RETRACTION] }),
      },
      {
        match: DATA_URL,
        respond: answerData(
          new TextEncoder().encode(
            `Record ID,RetractionNature,Reason\n24033,Retraction,${reason};\n`,
          ),
        ),
      },
    );
    const result = await runToolContract(getWorkTool, { doi: DOI });
    expect(result.structuredContent).toMatchObject({ updatedBy: [{ reasons: [reason] }] });
    expect(updateLines(result)[0]).toMatch(/ — reasons: /);
    expect(updateLines(result)[0]?.split(' — reasons: ')[1]).toBe(reason);
  });
});

describe.each(TOOLS)('$name, reasons not supplied', ({ call, route, updatedBy, updateNotice }) => {
  it.each([undefined, '', 'false'])(
    'returns what it always has, with the switch at %j',
    async (value) => {
      const server = await startServer(value);
      route({ 'updated-by': [RETRACTION, BY_PUBLISHER, CORRECTION] });
      const result = await call(server);

      expect(updatedBy(result)).toEqual([RW_ENTRY, ...PUBLISHER_ENTRIES]);
      expect(updateLines(result)).toEqual([
        `${NOTICE_DOI} — retraction (retraction-watch, record 24033), 2020-08-14`,
        `${NOTICE_DOI} — retraction (publisher), 2020-08-14`,
      ]);
      expect(noticeOf(result)).toBe(updateNotice);
      expect(textOf(result)).not.toMatch(/reasons/i);
      expect(dataRequests()).toBe(0);
    },
  );
});

describe('what a caller is told of reasons', () => {
  /** Everything `tools/list` says of the three tools. */
  const advertised = ({ getWorkTool, searchWorksTool, formatCitationsTool }: Server) =>
    [getWorkTool, searchWorksTool, formatCitationsTool].map((definition) =>
      JSON.stringify([
        definition.description,
        z.toJSONSchema(definition.input, { io: 'input' }),
        z.toJSONSchema(definition.output, { io: 'output' }),
        z.toJSONSchema(z.object(definition.enrichment ?? {})),
      ]),
    );

  it('names the field on a server that supplies them, and no environment variable', async () => {
    for (const text of advertised(await startServer('true'))) {
      expect(text).toContain('"reasons":{');
      expect(text).toContain('where the reasons on retraction-watch entries');
      expect(text).not.toContain('CROSSREF_');
    }
  });

  it('is nothing on a server that does not', async () => {
    for (const text of advertised(await startServer(undefined))) {
      expect(text).not.toMatch(/reasons/i);
    }
  });

  it('is nothing where the switch is malformed, which stops the server in setup', async () => {
    vi.resetModules();
    vi.stubEnv('CROSSREF_RETRACTION_REASONS', 'not-a-bool');
    const server = await import('@/mcp-server/tools/definitions/index.js');
    for (const text of advertised(server)) expect(text).not.toMatch(/reasons/i);
    const { getServerConfig } = await import('@/config/server-config.js');
    expect(() => getServerConfig()).toThrow(/CROSSREF_RETRACTION_REASONS/);
    // The service this file closes after each test.
    await startServer(undefined);
  });
});

describe('the server that supplies them', () => {
  it('starts no download at startup, names itself in the one it makes, and ends it on shutdown', async () => {
    const createApp = vi.fn();
    vi.doMock('@cyanheads/mcp-ts-core', async (importOriginal) => ({
      ...(await importOriginal<typeof import('@cyanheads/mcp-ts-core')>()),
      createApp,
    }));
    try {
      vi.resetModules();
      vi.stubEnv('CROSSREF_RETRACTION_REASONS', 'true');
      vi.stubEnv('CROSSREF_MAILTO', 'operator@example.com');
      await import('@/index.js');
      const options = createApp.mock.calls[0]?.[0];
      await options.setup({
        config: { mcpServerName: 'crossref-mcp-server', mcpServerVersion: '1.2.3' },
      });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(http.calls).toHaveLength(0);

      http.route({ match: DATA_URL, respond: answerData(undefined, { how: 'stall' }) });
      const { getRetractionWatchService } = await import(
        '@/services/retraction-watch/retraction-watch-service.js'
      );
      const waiting = getRetractionWatchService().read(new AbortController().signal);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(http.calls[0]?.request.headers.get('user-agent')).toBe('crossref-mcp-server/1.2.3');

      await options.teardown();
      expect(await waiting).toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.doUnmock('@cyanheads/mcp-ts-core');
    }
  });
});
