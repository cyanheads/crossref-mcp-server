/**
 * @fileoverview End-to-end contract, concurrency, deadline, error-classification, and linear
 * scaling tests for `crossref_format_citations`. Drives the real `CrossrefService`, `withRetry`,
 * `httpErrorFromResponse`, and `formatCitationsTool` through a fetch fake so retry loops,
 * status mapping, header negotiation, concurrency limits, and deadline signals are all exercised.
 * @module tests/tools/format-citations.tool.test
 */

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { validateDefinitions } from '@cyanheads/mcp-ts-core/linter';
import {
  createFetchMock,
  createMockContext,
  getEnrichment,
  type MockContextLogger,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  answerUpdates,
  askedAbout,
  CORRECTION,
  RETRACTION,
  transformUrl,
  UPDATE_CHECK,
} from '../helpers/citation-requests.js';
import { renderedText } from '../helpers/content.js';
import {
  answerAfter,
  hang,
  type ToolResult,
  textOf,
  workList,
} from '../helpers/crossref-responses.js';
import { expectLinearScaling, repeatTo } from '../helpers/scaling.js';

const BASE_URL = 'https://api.crossref.test';
const TOTAL_ATTEMPTS = 4;
const VERIFIED_STYLES = [
  'apa',
  'ieee',
  'chicago-author-date',
  'elsevier-vancouver',
  'nature',
  'modern-language-association',
] as const;

const POLITE_POOL_SENTENCE =
  'Setting CROSSREF_MAILTO on the server moves requests into the polite pool, which has higher limits.';

vi.mock('@/config/server-config.js', () => ({
  getServerConfig: vi.fn().mockReturnValue({
    mailto: 'test@example.com',
    baseUrl: 'https://api.crossref.test',
    timeoutMs: 10_000,
    clampLimits: true,
    normalizeInputs: true,
    retractionReasons: false,
  }),
}));

import { getServerConfig } from '@/config/server-config.js';
import {
  formatCitationsTool,
  longestBacktickRun,
  MAX_CITATION_DOIS,
  STYLE_ID_PATTERN,
} from '@/mcp-server/tools/definitions/format-citations.tool.js';
import { normalizeCitationText, stripOuterNewlines } from '@/services/crossref/citation-batch.js';
import { initCrossrefService } from '@/services/crossref/crossref-service.js';

/**
 * A test that routes only citations has its update check answered with no updates; any other
 * request it does not route is rejected.
 */
const http = createFetchMock([], {
  onUnhandled: (request) =>
    UPDATE_CHECK.test(request.url)
      ? answerUpdates()(request)
      : Promise.reject(new Error(`Unhandled fetch request: ${request.url}`)),
});

function startWithConfig(overrides: {
  mailto?: string | undefined;
  baseUrl?: string;
  timeoutMs?: number;
}): void {
  vi.mocked(getServerConfig).mockReturnValueOnce({
    mailto: 'mailto' in overrides ? overrides.mailto : 'test@example.com',
    baseUrl: overrides.baseUrl ?? BASE_URL,
    timeoutMs: overrides.timeoutMs ?? 10_000,
    clampLimits: true,
    normalizeInputs: true,
    retractionReasons: false,
  });
  initCrossrefService();
}

function errorOf(result: ToolResult) {
  const structured = result.structuredContent as {
    error: {
      code: number;
      message: string;
      data?: Record<string, unknown> & { recovery?: { hint?: string } };
    };
  };
  return structured.error;
}

/** A grant: Crossref holds its record and can format it in none of the three formats. */
const GRANT = '10.55776/p37291';

/** What Crossref answers for a record it cannot format, whatever the format or style. */
const notAcceptable = () =>
  new Response('No acceptable resource available.', {
    status: 406,
    headers: { 'content-type': 'text/plain;charset=utf-8' },
  });

/** What Crossref answers for a style it does not have. */
const styleNotFound = () =>
  new Response(
    '{"code":"style-not-found","message":"Style [no-such-style] does not exist","doi":"10.1038\\/171737a0"}',
    { status: 406, headers: { 'content-type': 'text/x-bibliography' } },
  );

async function settle<T>(promise: Promise<T>): Promise<T> {
  await vi.runAllTimersAsync();
  return promise;
}

/** A call's result, and what it logged of a page-size clamp. */
async function runLogged(input: Parameters<typeof formatCitationsTool.handler>[0]) {
  const ctx = createMockContext({ errors: formatCitationsTool.errors });
  const output = await settle(Promise.resolve(formatCitationsTool.handler(input, ctx)));
  const { calls } = ctx.log as MockContextLogger;
  return {
    result: { structuredContent: { ...output, ...getEnrichment(ctx) } },
    logs: calls
      .filter(({ msg }) => msg === 'Clamped page-size input to per-call cap')
      .map(({ data }) => data),
  };
}

describe('crossref_format_citations', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    http.reset();
    http.install();
    initCrossrefService();
  });

  afterEach(() => {
    http.restore();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('definition lint contract', () => {
    it('passes validateDefinitions (strict portability) with zero errors and zero warnings', () => {
      const report = validateDefinitions({ tools: [formatCitationsTool], portability: 'strict' });
      expect(report.passed).toBe(true);
      expect(report.errors).toEqual([]);
      expect(report.warnings).toEqual([]);
    });
  });

  it('describes what a caller gets, not how Crossref is asked (#150)', () => {
    const { description, input, output, enrichment } = formatCitationsTool;
    const advertised = [
      description,
      JSON.stringify(z.toJSONSchema(input, { io: 'input' })),
      JSON.stringify(z.toJSONSchema(output)),
      enrichment?.notice.description,
    ].join('\n');
    expect(advertised).toContain('remainingDois');
    expect(advertised).not.toMatch(
      /\/works|transform|content negotiation|HTTP \d|\b404\b|deadline|retr(?:y|ied)|CROSSREF_/,
    );
  });

  describe('input validation and boundaries', () => {
    it('rejects an empty dois array', async () => {
      const result = await runToolContract(formatCitationsTool, {
        dois: [],
        format: 'bibtex',
      });
      expect(result.isError).toBe(true);
      expect(errorOf(result).code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(http.calls).toHaveLength(0);
    });

    it('rejects more than 500 entries, duplicates included', async () => {
      const dois = Array.from({ length: 501 }, () => '10.1000/item');
      const result = await runToolContract(formatCitationsTool, { dois, format: 'bibtex' });
      expect(result.isError).toBe(true);
      expect(errorOf(result).code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(http.calls).toHaveLength(0);
    });

    it('accepts the exact 25-DOI cap', async () => {
      http.route({
        match: /\/works\/.*\/transform$/,
        respond: (req) => {
          const doi = decodeURIComponent(
            new URL(req.url).pathname.replace(/^\/works\//, '').replace(/\/transform$/, ''),
          );
          return new Response(` @article{KEY,\n  doi={${doi}}\n}\n`, {
            status: 200,
            headers: { 'content-type': 'application/x-bibtex' },
          });
        },
      });
      const dois = Array.from({ length: MAX_CITATION_DOIS }, (_, i) => `10.1000/item-${i}`);
      const result = await settle(runToolContract(formatCitationsTool, { dois, format: 'bibtex' }));
      expect(result.isError).toBeFalsy();
      const structured = result.structuredContent as {
        format: string;
        results: Array<{ doi: string; status: string }>;
      };
      expect(structured.results).toHaveLength(MAX_CITATION_DOIS);
      expect(structured.results.map((r) => r.doi)).toEqual(dois);
      expect(http.calls).toHaveLength(MAX_CITATION_DOIS + 1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it.each([
      'not-a-doi',
      '10.123/too-short-prefix',
      '10.1038/',
      'https://example.com/10.1038/171737a0',
    ])('rejects invalid DOI %s before making any HTTP call', async (badDoi) => {
      const result = await runToolContract(formatCitationsTool, {
        dois: [badDoi],
        format: 'bibtex',
      });
      expect(result.isError).toBe(true);
      expect(errorOf(result).code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(http.calls).toHaveLength(0);
    });

    it.each([
      'apa; foo=bar',
      'apa\r\nX-Injected: 1',
      'apa style',
      '-leading-hyphen',
      '../etc/passwd',
      '   ',
    ])(
      'rejects invalid or header-injecting style %j before making any HTTP call',
      async (badStyle) => {
        const result = await runToolContract(formatCitationsTool, {
          dois: ['10.1038/171737a0'],
          format: 'text',
          style: badStyle,
        });
        expect(result.isError).toBe(true);
        expect(errorOf(result).code).toBe(JsonRpcErrorCode.InvalidParams);
        expect(http.calls).toHaveLength(0);
      },
    );
  });

  describe('formats, headers, whitespace normalization, and notices', () => {
    it('formats bibtex, sends application/x-bibtex and polite-pool User-Agent, and trims leading space', async () => {
      const rawBibtex =
        ' @article{WATSON_1953,\n  title={Molecular Structure of Nucleic Acids},\n  DOI={10.1038/171737a0}\n}\n';
      http.route({
        match: `${BASE_URL}/works/10.1038%2F171737a0/transform`,
        respond: () =>
          new Response(rawBibtex, {
            status: 200,
            headers: { 'content-type': 'application/x-bibtex' },
          }),
      });

      const result = await settle(
        runToolContract(formatCitationsTool, {
          dois: ['10.1038/171737a0'],
          format: 'bibtex',
        }),
      );

      expect(result.isError).toBeFalsy();
      expect(http.calls).toHaveLength(2);
      expect(http.calls[0]?.request.headers.get('accept')).toBe('application/x-bibtex');
      expect(http.calls[0]?.request.headers.get('user-agent')).toContain(
        '(mailto:test@example.com)',
      );

      const expected = rawBibtex.trim();
      expect(result.structuredContent).toEqual({
        format: 'bibtex',
        results: [{ doi: '10.1038/171737a0', status: 'ok', citation: expected }],
      });
      expect(textOf(result)).toContain(`\`\`\`bibtex\n${expected}\n\`\`\``);
    });

    it('formats ris, sends application/x-research-info-systems, and preserves trailing space on ER  - ', async () => {
      const rawRis = '\nTY  - JOUR\nTI  - Molecular Structure\nDO  - 10.1038/171737a0\nER  - \n';
      http.route({
        match: `${BASE_URL}/works/10.1038%2F171737a0/transform`,
        respond: () =>
          new Response(rawRis, {
            status: 200,
            headers: { 'content-type': 'application/x-research-info-systems' },
          }),
      });

      const result = await settle(
        runToolContract(formatCitationsTool, {
          dois: ['10.1038/171737a0'],
          format: 'ris',
        }),
      );

      expect(result.isError).toBeFalsy();
      expect(http.calls[0]?.request.headers.get('accept')).toBe(
        'application/x-research-info-systems',
      );
      const expected = 'TY  - JOUR\nTI  - Molecular Structure\nDO  - 10.1038/171737a0\nER  - ';
      expect(result.structuredContent).toEqual({
        format: 'ris',
        results: [{ doi: '10.1038/171737a0', status: 'ok', citation: expected }],
      });
      expect(textOf(result)).toContain(`\`\`\`ris\n${expected}\n\`\`\``);
    });

    it('formats text with default apa when style is omitted or empty string, and lowercases uppercase style', async () => {
      for (const style of [undefined, '', 'APA']) {
        http.reset();
        http.route({
          match: `${BASE_URL}/works/10.1038%2F171737a0/transform`,
          respond: () =>
            new Response('\nWATSON, J. D., & CRICK, F. H. C. (1953). Molecular Structure. \n', {
              status: 200,
              headers: { 'content-type': 'text/x-bibliography' },
            }),
        });
        const result = await settle(
          runToolContract(formatCitationsTool, {
            dois: ['10.1038/171737a0'],
            format: 'text',
            ...(style !== undefined && { style }),
          }),
        );
        expect(result.isError).toBeFalsy();
        expect(http.calls[0]?.request.headers.get('accept')).toBe('text/x-bibliography; style=apa');
        expect(result.structuredContent).toEqual({
          format: 'text',
          style: 'apa',
          results: [
            {
              doi: '10.1038/171737a0',
              status: 'ok',
              citation: 'WATSON, J. D., & CRICK, F. H. C. (1953). Molecular Structure.',
            },
          ],
        });
        expect(textOf(result)).toContain('**Format:** text | **Style:** apa');
      }
    });

    it('accepts numeric CSL style IDs such as iso690-author-date-en and apa-6th-edition', async () => {
      http.route({
        match: `${BASE_URL}/works/10.1038%2F171737a0/transform`,
        respond: () => new Response('\nWATSON, J. D., 1953. \n', { status: 200 }),
      });

      const result = await settle(
        runToolContract(formatCitationsTool, {
          dois: ['10.1038/171737a0'],
          format: 'text',
          style: 'ISO690-Author-Date-EN',
        }),
      );

      expect(result.isError).toBeFalsy();
      expect(http.calls[0]?.request.headers.get('accept')).toBe(
        'text/x-bibliography; style=iso690-author-date-en',
      );
      expect(result.structuredContent).toMatchObject({
        format: 'text',
        style: 'iso690-author-date-en',
      });
    });

    it('unwraps resolver-wrapped DOIs, deduplicates case-insensitively preserving first-seen order, and notices both duplicates and ignored style', async () => {
      http.route({
        match: /\/works\/.*\/transform$/,
        respond: (req) => {
          const doi = decodeURIComponent(
            new URL(req.url).pathname.replace(/^\/works\//, '').replace(/\/transform$/, ''),
          );
          return new Response(` @article{k, doi={${doi}}}\n`, { status: 200 });
        },
      });

      const result = await settle(
        runToolContract(formatCitationsTool, {
          dois: [
            'https://doi.org/10.1038/171737a0',
            'doi:10.1038/171737A0',
            'https://dx.doi.org/10.1038/nature12373',
            '10.1038/171737a0',
          ],
          format: 'bibtex',
          style: 'ieee',
        }),
      );

      expect(result.isError).toBeFalsy();
      expect(http.calls).toHaveLength(3);
      expect(http.calls[0]?.request.headers.get('accept')).toBe('application/x-bibtex');

      const structured = result.structuredContent as {
        format: string;
        style?: string;
        notice?: string;
        results: Array<{ doi: string; status: string }>;
      };
      expect(structured.style).toBeUndefined();
      expect(structured.results.map((r) => r.doi)).toEqual([
        '10.1038/171737a0',
        '10.1038/nature12373',
      ]);
      expect(structured.notice).toContain('Removed 2 duplicate DOIs');
      expect(structured.notice).toContain('Ignored style "ieee"');
      expect(textOf(result)).toContain('Removed 2 duplicate DOIs');
      expect(textOf(result)).toContain('Ignored style "ieee"');
    });

    it('emits no ignored-style notice when style is blank ("") on bibtex or ris', async () => {
      http.route({
        match: `${BASE_URL}/works/10.1038%2F171737a0/transform`,
        respond: () => new Response('TY  - JOUR\nER  - \n', { status: 200 }),
      });

      const result = await settle(
        runToolContract(formatCitationsTool, {
          dois: ['10.1038/171737a0'],
          format: 'ris',
          style: '',
        }),
      );

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).not.toHaveProperty('notice');
      expect(result.structuredContent).not.toHaveProperty('style');
    });

    it('follows real HTTP 308 DOI alias redirects to the canonical transform URL while keeping the requested DOI', async () => {
      http.restore();
      vi.useRealTimers();

      const seenPaths: string[] = [];
      const seenAccepts: (string | undefined)[] = [];
      const server = createServer((req, res) => {
        seenPaths.push(req.url ?? '');
        seenAccepts.push(req.headers.accept);
        if (req.url === '/works/10.2307%2F1164009/transform') {
          res.writeHead(308, { Location: '/works/10.3102/01623737004002141/transform' });
          res.end();
          return;
        }
        if (req.url === '/works/10.3102/01623737004002141/transform') {
          res.writeHead(200, { 'content-type': 'application/x-bibtex' });
          res.end(' @article{PRIME_1982, doi={10.3102/01623737004002141}}\n');
          return;
        }
        if (req.url?.startsWith('/works?')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              message: {
                items: [{ DOI: '10.3102/01623737004002141', 'updated-by': [CORRECTION] }],
              },
            }),
          );
          return;
        }
        res.writeHead(404);
        res.end('not found');
      });

      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address() as AddressInfo;
      try {
        startWithConfig({ baseUrl: `http://127.0.0.1:${port}` });
        const result = await runToolContract(formatCitationsTool, {
          dois: ['10.2307/1164009'],
          format: 'bibtex',
        });

        expect(result.isError).toBeUndefined();
        expect(seenPaths).toEqual([
          '/works/10.2307%2F1164009/transform',
          '/works/10.3102/01623737004002141/transform',
          '/works?rows=1&filter=doi%3A10.3102%2F01623737004002141&select=DOI,title,original-title,container-title,editor,updated-by',
        ]);
        expect(seenAccepts.slice(0, 2)).toEqual(['application/x-bibtex', 'application/x-bibtex']);
        expect(result.structuredContent).toEqual({
          format: 'bibtex',
          results: [
            {
              doi: '10.2307/1164009',
              status: 'ok',
              citation: '@article{PRIME_1982, doi={10.3102/01623737004002141}}',
              updatedBy: [
                {
                  doi: '10.1016/s0140-6736(20)31249-6',
                  type: 'correction',
                  source: 'publisher',
                  updated: { year: 2020, month: 5, day: 30 },
                },
              ],
            },
          ],
        });
      } finally {
        await new Promise<void>((resolve, reject) =>
          server.close((err) => (err ? reject(err) : resolve())),
        );
      }
    });
  });

  describe('updates recorded against the cited works (#142)', () => {
    const RETRACTED = '10.1103/physrevlett.125.016001';
    const CORRECTED = '10.1016/s0140-6736(20)31180-6';
    const PLAIN = '10.1038/171737a0';

    /** The batch over `dois`, with every citation answered and `respond` answering the check. */
    async function cite(
      dois: string[],
      respond: (request: Request) => Response,
      format: 'bibtex' | 'ris' | 'text' = 'bibtex',
    ) {
      http.route(
        { match: /\/transform$/, respond: () => new Response('CITATION', { status: 200 }) },
        { match: UPDATE_CHECK, respond },
      );
      return await settle(runToolContract(formatCitationsTool, { dois, format }));
    }

    it.each(['text', 'bibtex', 'ris'] as const)(
      'carries updatedBy on the item and in content[], and names a retracted work in notice: %s',
      async (format) => {
        const result = await cite(
          [RETRACTED, PLAIN],
          answerUpdates({ [RETRACTED]: [RETRACTION] }),
          format,
        );

        const notice = `Crossref records updates to 1 cited work: ${RETRACTED} (retraction). updatedBy lists each notice.`;
        expect(result.structuredContent).toEqual({
          format,
          ...(format === 'text' && { style: 'apa' }),
          results: [
            {
              doi: RETRACTED,
              status: 'ok',
              citation: 'CITATION',
              updatedBy: [
                {
                  doi: '10.1103/physrevlett.125.079901',
                  type: 'retraction',
                  source: 'retraction-watch',
                  recordId: '24033',
                  updated: { year: 2020, month: 8, day: 14 },
                },
              ],
            },
            { doi: PLAIN, status: 'ok', citation: 'CITATION' },
          ],
          notice,
        });
        expect(renderedText(textOf(result))).toContain(notice);
        expect(textOf(result)).toContain(
          '\n\n**Updated by:**\n- 10.1103/physrevlett.125.079901 — retraction (retraction-watch, record 24033), 2020-08-14\n\n',
        );
      },
    );

    it.each([
      'retraction',
      'partial_retraction',
      'withdrawal',
      'removal',
      'expression_of_concern',
      // Two publishers' own spellings.
      'expression-of-concern',
      'Retraction',
    ])('names a work with a recorded %s in notice', async (type) => {
      const result = await cite([PLAIN], answerUpdates({ [PLAIN]: [{ ...RETRACTION, type }] }));
      expect(result.structuredContent).toMatchObject({
        notice: `Crossref records updates to 1 cited work: ${PLAIN} (${type}). updatedBy lists each notice.`,
      });
    });

    it.each(['correction', 'erratum', 'new_version', 'addendum', 'retration'])(
      'leaves a work with only a recorded %s to updatedBy',
      async (type) => {
        const result = await cite([PLAIN], answerUpdates({ [PLAIN]: [{ ...CORRECTION, type }] }));
        expect(result.structuredContent).toMatchObject({
          results: [{ updatedBy: [{ type }] }],
        });
        expect(result.structuredContent).not.toHaveProperty('notice');
      },
    );

    it('quotes every type recorded for a named work once, in deposited order', async () => {
      const result = await cite(
        [CORRECTED, PLAIN, RETRACTED],
        answerUpdates({
          [CORRECTED]: [
            { ...CORRECTION, type: 'expression_of_concern' },
            CORRECTION,
            RETRACTION,
            { ...RETRACTION, source: 'publisher' },
          ],
          [PLAIN]: [CORRECTION],
          [RETRACTED]: [RETRACTION],
        }),
      );
      expect(result.structuredContent).toMatchObject({
        notice: `Crossref records updates to 2 cited works: ${CORRECTED} (expression_of_concern, correction, retraction); ${RETRACTED} (retraction). updatedBy lists each notice.`,
      });
    });

    it('names the works the check did not cover', async () => {
      const result = await cite(['10.1234/a,b', PLAIN, '10.1000/no-row'], (request) =>
        workList(
          askedAbout(request)
            .filter((doi) => doi === PLAIN)
            .map((DOI) => ({ DOI })),
        ),
      );
      const notice =
        'The check for updates did not cover 2 cited works: 10.1234/a,b; 10.1000/no-row. Call crossref_get_work for the updates recorded for one.';
      expect(result.structuredContent).toMatchObject({ notice });
      expect(renderedText(textOf(result))).toContain(notice);
    });

    it('returns the citations and says so when the check fails', async () => {
      const result = await cite([PLAIN], () => new Response('', { status: 503 }));
      const notice =
        'The check for updates did not run, so no citation here carries updatedBy. Call crossref_get_work for the updates recorded for one work.';
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual({
        format: 'bibtex',
        results: [{ doi: PLAIN, status: 'ok', citation: 'CITATION' }],
        notice,
      });
      expect(renderedText(textOf(result))).toContain(notice);
    });
  });

  describe('more than 25 distinct DOIs (#143)', () => {
    /** Each DOI as a different one of the forms a caller types, and the bare DOI it names. */
    const typed = (i: number) =>
      [`10.1000/item-${i}`, `https://doi.org/10.1000/item-${i}`, `doi:10.1000/Item-${i}`][i % 3] ??
      '';
    const bare = (i: number) => (i % 3 === 2 ? `10.1000/Item-${i}` : `10.1000/item-${i}`);

    type Batch = {
      results: Array<{ doi: string; status: string; citation?: string }>;
      remainingDois?: string[];
      notice?: string;
    };

    beforeEach(() => {
      http.route({
        match: /\/transform$/,
        respond: (request) =>
          new Response(decodeURIComponent(new URL(request.url).pathname.split('/')[2] ?? '')),
      });
    });

    it('formats every DOI once, in order, when remainingDois goes back until none remain', async () => {
      const dois = Array.from({ length: 57 }, (_, i) => typed(i));
      const formatted: string[] = [];
      const notices: (string | undefined)[] = [];
      const remaining: (string[] | undefined)[] = [];
      let next: string[] | undefined = dois;
      while (next) {
        const result = await settle(
          runToolContract(formatCitationsTool, { dois: next, format: 'ris' }),
        );
        const batch = result.structuredContent as Batch;
        formatted.push(...batch.results.map((r) => r.citation ?? ''));
        notices.push(batch.notice);
        remaining.push(batch.remainingDois);
        next = batch.remainingDois;
      }

      expect(formatted).toEqual(Array.from({ length: 57 }, (_, i) => bare(i)));
      expect(remaining).toEqual([dois.slice(25), dois.slice(50), undefined]);
      expect(notices).toEqual([
        'Processed the first 25 of 57 distinct DOIs; pass the 32 in remainingDois as dois on the next call.',
        'Processed the first 25 of 32 distinct DOIs; pass the 7 in remainingDois as dois on the next call.',
        undefined,
      ]);
    });

    it('lists every remaining DOI in content[] as typed', async () => {
      const awkward = [
        '10.1002/(SICI)1097-4571(199806)49:8<693::AID-ASI4>3.0.CO;2-O',
        '10.1000/<r1:abc>',
        '10.1000/a*b*c_d_`e`',
        'https://doi.org/10.1038/nature12373?utm=x',
      ];
      const dois = [...Array.from({ length: 25 }, (_, i) => bare(i)), ...awkward];
      const result = await settle(runToolContract(formatCitationsTool, { dois, format: 'text' }));

      expect((result.structuredContent as Batch).remainingDois).toEqual(awkward);
      expect(renderedText(textOf(result))).toContain(
        `Remaining DOIs (4):\n${awkward.join('\n')}\n`,
      );
    });

    it('counts distinct DOIs, not entries, and records a cut like every other clamp', async () => {
      const repeated = Array.from({ length: 30 }, (_, i) => `10.1000/item-${i % 20}`);
      const { result: whole, logs: quiet } = await runLogged({ dois: repeated, format: 'ris' });
      expect(whole.structuredContent).not.toHaveProperty('remainingDois');
      expect(whole.structuredContent).toMatchObject({
        notice:
          'Removed 10 duplicate DOIs (matched case-insensitively), preserving first-seen order.',
      });
      expect(quiet).toEqual([]);

      const dois = [...repeated, ...Array.from({ length: 10 }, (_, i) => `10.1000/more-${i}`)];
      const { result: cut, logs } = await runLogged({ dois, format: 'ris', style: 'ieee' });
      expect((cut.structuredContent as Batch).remainingDois).toEqual(dois.slice(35));
      expect((cut.structuredContent as Batch).notice).toBe(
        'Processed the first 25 of 30 distinct DOIs; pass the 5 in remainingDois as dois on the next call. Removed 10 duplicate DOIs (matched case-insensitively), preserving first-seen order. Ignored style "ieee" because format "ris" does not use CSL styles.',
      );
      expect(logs).toEqual([
        { tool: 'crossref_format_citations', param: 'dois', requested: 30, applied: 25 },
      ]);
    });

    it.each([
      { clamp: undefined, most: 500, offersRest: true },
      { clamp: 'false', most: 25, offersRest: false },
    ])('takes at most $most entries with CROSSREF_CLAMP_LIMITS=$clamp', async (posture) => {
      vi.resetModules();
      vi.stubEnv('CROSSREF_CLAMP_LIMITS', posture.clamp);
      const { formatCitationsTool: tool } = await import(
        '@/mcp-server/tools/definitions/format-citations.tool.js'
      );
      vi.unstubAllEnvs();

      const { properties } = z.toJSONSchema(tool.input, { io: 'input' }) as unknown as {
        properties: { dois: { minItems: number; maxItems: number; description: string } };
      };
      expect(properties.dois).toMatchObject({ minItems: 1, maxItems: posture.most });
      expect(properties.dois.description.includes('remainingDois')).toBe(posture.offersRest);
      expect(tool.description.includes('remainingDois')).toBe(posture.offersRest);

      const accepts = (n: number) =>
        tool.input.safeParse({ dois: Array(n).fill('10.1000/item'), format: 'ris' }).success;
      expect([accepts(posture.most), accepts(posture.most + 1)]).toEqual([true, false]);
    });

    it('keeps a DOI that failed out of remainingDois', async () => {
      http.reset();
      http.route({ match: /\/transform$/, respond: () => new Response('', { status: 404 }) });
      const dois = Array.from({ length: 26 }, (_, i) => bare(i));
      const result = await settle(runToolContract(formatCitationsTool, { dois, format: 'ris' }));

      const batch = result.structuredContent as Batch;
      expect(batch.results.map((r) => r.status)).toEqual(Array(25).fill('error'));
      expect(batch.remainingDois).toEqual([dois[25]]);
    });
  });

  describe('a DOI as pasted (#133)', () => {
    /** Crossref holds only `held`; every other DOI is a 404. */
    function hold(held: string) {
      http.route(
        { match: transformUrl(held), respond: () => new Response('CITATION') },
        { match: /\/transform$/, respond: () => new Response('', { status: 404 }) },
      );
    }
    const cite = (dois: string[]) =>
      settle(runToolContract(formatCitationsTool, { dois, format: 'bibtex' }));

    it.each([
      ['10.1038/s41586-020-2649-2.', '10.1038/s41586-020-2649-2.', '10.1038/s41586-020-2649-2'],
      [
        'https://doi.org/10.1016/S0140-6736%2820%2931180-6',
        '10.1016/S0140-6736%2820%2931180-6',
        '10.1016/S0140-6736(20)31180-6',
      ],
      [
        'https://doi.org/10.1038/nature12373?utm=x',
        '10.1038/nature12373?utm=x',
        '10.1038/nature12373',
      ],
    ])(
      'finds %s under its cleaned spelling, and names both in notice',
      async (raw, first, found) => {
        hold(found);
        const result = await cite([raw]);

        const notice = `No Crossref record was found for ${first}; it was found as ${found}.`;
        expect(result.structuredContent).toEqual({
          format: 'bibtex',
          results: [{ doi: found, status: 'ok', citation: 'CITATION' }],
          notice,
        });
        expect(textOf(result)).toContain(`## ${found} (ok)`);
        expect(renderedText(textOf(result))).toContain(notice);
        expect(http.calls.slice(0, 2).map(({ request }) => request.url)).toEqual([
          transformUrl(first),
          transformUrl(found),
        ]);
      },
    );

    it('names each respelled DOI of a batch in one sentence', async () => {
      http.route(
        { match: /\.\/transform$/, respond: () => new Response('', { status: 404 }) },
        { match: /\/transform$/, respond: () => new Response('CITATION') },
      );
      const result = await cite(['10.1000/one.', '10.1000/two', '10.1000/three.']);
      expect(result.structuredContent).toMatchObject({
        notice:
          'No Crossref record was found for 2 DOIs as given; each was found as the DOI after its arrow: 10.1000/one. → 10.1000/one; 10.1000/three. → 10.1000/three.',
      });
    });

    it('cites a work once when two of the DOIs lead to it under one spelling', async () => {
      http.route(
        { match: /found(?:\.|%2C)\/transform$/, respond: () => new Response('', { status: 404 }) },
        { match: /\/transform$/, respond: () => new Response('[1]M. R. Mehra, “Item.”') },
        { match: UPDATE_CHECK, respond: answerUpdates({ '10.1000/found': [RETRACTION] }) },
      );
      const { structuredContent } = await settle(
        runToolContract(formatCitationsTool, {
          dois: ['10.1000/found.', '10.1000/other', '10.1000/found', '10.1000/found,'],
          format: 'text',
          style: 'ieee',
        }),
      );
      expect(structuredContent).toMatchObject({
        results: [
          { doi: '10.1000/found', citation: '[1] M. R. Mehra, “Item.”' },
          { doi: '10.1000/other', citation: '[2] M. R. Mehra, “Item.”' },
        ],
        notice:
          'Crossref records updates to 1 cited work: 10.1000/found (retraction). updatedBy lists each notice. No Crossref record was found for 2 DOIs as given; each was found as the DOI after its arrow: 10.1000/found. → 10.1000/found; 10.1000/found, → 10.1000/found. Removed 2 duplicate DOIs (matched case-insensitively), preserving first-seen order.',
      });
      expect((structuredContent as { results: unknown[] }).results).toHaveLength(2);
    });

    it('never cuts a bare DOI at its ?', async () => {
      hold('10.1038/nature12373');
      const result = await cite(['10.1038/nature12373?utm=x']);
      expect(result.structuredContent).toMatchObject({
        results: [
          {
            doi: '10.1038/nature12373?utm=x',
            reason: 'doi_not_found',
            message: 'No Crossref record for DOI: 10.1038/nature12373?utm=x',
          },
        ],
      });
      expect(http.calls).toHaveLength(1);
    });

    it('reads every wrapped form as its DOI, and one DOI in two forms once', async () => {
      hold('10.1038/nature12373');
      const result = await cite([
        ' 10.1038/nature12373 ',
        'DOI: 10.1038/nature12373',
        '<https://doi.org/10.1038/nature12373>',
        'www.doi.org/10.1038/nature12373',
        'https://doi.org/10.1038%2Fnature12373',
      ]);
      expect(result.structuredContent).toEqual({
        format: 'bibtex',
        results: [{ doi: '10.1038/nature12373', status: 'ok', citation: 'CITATION' }],
        notice:
          'Removed 4 duplicate DOIs (matched case-insensitively), preserving first-seen order.',
      });
      expect(http.calls).toHaveLength(2);
    });
  });

  describe('citation text (#135, #136)', () => {
    /** Bodies as Crossref sends them, cut to the values the conversion touches. */
    const BODIES = {
      bibtex:
        ' @article{Barton_2012, title={HER2 status reported on Onco\n                    <i>type</i>\n                    DX}, volume={62}, DOI={10.3322/caac.21133}, publisher={Wiley}, year={2012}, month=Jan }\n',
      ris: 'TY  - JOUR\nDO  - 10.3322/caac.21133\nTI  - HER2 status reported on Onco\n                    <i>type</i>\n                    DX\nPB  - Wiley\nER  - \n',
      text: 'Barton, M. K. (2012). HER2 status reported on Onco\n                    <i>type</i>\n                    DX. CA, 62(2), 71–72. https://doi.org/10.3322/caac.21133\n',
    };
    const CITATIONS = {
      bibtex:
        '@article{Barton_2012, title={HER2 status reported on Onco type DX}, volume={62}, DOI={10.3322/caac.21133}, publisher={Wiley}, year={2012}, month=Jan }',
      ris: 'TY  - JOUR\nDO  - 10.3322/caac.21133\nTI  - HER2 status reported on Onco type DX\nPB  - Wiley\nER  - ',
      text: 'Barton, M. K. (2012). HER2 status reported on Onco type DX. CA, 62(2), 71–72. https://doi.org/10.3322/caac.21133',
    };

    it.each(['bibtex', 'ris', 'text'] as const)(
      'reads deposited markup as text on both surfaces: %s',
      async (format) => {
        http.route({ match: /\/transform$/, respond: () => new Response(BODIES[format]) });
        const result = await settle(
          runToolContract(formatCitationsTool, { dois: ['10.3322/caac.21133'], format }),
        );
        expect(result.structuredContent).toMatchObject({
          results: [{ status: 'ok', citation: CITATIONS[format] }],
        });
        expect(renderedText(textOf(result))).toContain(CITATIONS[format]);
      },
    );

    /** The title of `10.1111/aspp.12149`, whose style capitalizes the letter after each tag. */
    it('reads a word split by small caps whole on both surfaces, in the case it was deposited', async () => {
      http.route({
        match: /\/transform$/,
        respond: () =>
          new Response(
            'Abazov, Rafis. “Megabits versus Wahhabits: <Scp>K</Scp>Azakhstan’s Policy on <Scp>I</Scp>Slamic Content on the Internet.” Asian Politics &Amp; Policy, 2014.\n',
          ),
      });
      const result = await settle(
        runToolContract(formatCitationsTool, {
          dois: ['10.1111/aspp.12149'],
          format: 'text',
          style: 'modern-language-association',
        }),
      );
      const citation =
        'Abazov, Rafis. “Megabits versus Wahhabits: Kazakhstan’s Policy on Islamic Content on the Internet.” Asian Politics & Policy, 2014.';
      expect(result.structuredContent).toMatchObject({ results: [{ status: 'ok', citation }] });
      expect(renderedText(textOf(result))).toContain(citation);
    });

    /** `ieee` as Crossref formats it, one DOI to a request, and a DOI it has no record of. */
    function routeIeee() {
      http.route(
        {
          match: transformUrl('10.1000/missing'),
          respond: () => new Response('', { status: 404 }),
        },
        {
          match: /\/transform$/,
          respond: (request) =>
            new Response(
              `[1]M. R. Mehra, “Item,” doi: ${decodeURIComponent(new URL(request.url).pathname.split('/')[2] ?? '')}.\n`,
            ),
        },
      );
    }
    const ieee = (dois: string[]) =>
      settle(runToolContract(formatCitationsTool, { dois, format: 'text', style: 'ieee' }));

    it('numbers the citations of a numbered style, a failed DOI taking no number', async () => {
      routeIeee();
      const result = await ieee(['10.1000/a', '10.1000/missing', '10.1000/b']);
      expect(result.structuredContent).toMatchObject({
        results: [
          { citation: '[1] M. R. Mehra, “Item,” doi: 10.1000/a.' },
          { reason: 'doi_not_found' },
          { citation: '[2] M. R. Mehra, “Item,” doi: 10.1000/b.' },
        ],
      });
      expect(result.structuredContent).not.toHaveProperty('notice');
      expect(renderedText(textOf(result))).toContain('[2] M. R. Mehra, “Item,” doi: 10.1000/b.');
    });

    it('leaves the numbers and says so when no title could be read to tell them by', async () => {
      http.route(
        { match: /\/transform$/, respond: () => new Response('1.Mehra, M. R. Item. J.\n') },
        { match: UPDATE_CHECK, respond: () => new Response('', { status: 503 }) },
      );
      const result = await settle(
        runToolContract(formatCitationsTool, {
          dois: ['10.1000/a', '10.1000/b'],
          format: 'text',
          style: 'nature',
        }),
      );
      const notice =
        "The numbers of these citations were not set, because the titles that tell a style's number from a title starting with 1 could not be read. If the style is a numbered one, number them by their position in results.";
      expect(result.structuredContent).toMatchObject({
        results: [
          { status: 'ok', citation: '1.Mehra, M. R. Item. J.' },
          { status: 'ok', citation: '1.Mehra, M. R. Item. J.' },
        ],
        notice: `The check for updates did not run, so no citation here carries updatedBy. Call crossref_get_work for the updates recorded for one work. ${notice}`,
      });
      expect(renderedText(textOf(result))).toContain(notice);
    });

    it('says numbering starts over in each call when DOIs of a numbered style remain', async () => {
      routeIeee();
      const dois = Array.from({ length: 26 }, (_, i) => `10.1000/item-${i}`);
      const { structuredContent } = await ieee(dois);
      expect(structuredContent).toMatchObject({
        notice:
          'Processed the first 25 of 26 distinct DOIs; pass the 1 in remainingDois as dois on the next call. Numbering starts at 1 again in each call.',
      });
    });
  });

  it('puts every caveat in notice in one fixed order', async () => {
    http.route(
      { match: /respelled\.\/transform$/, respond: () => new Response('', { status: 404 }) },
      { match: /\/transform$/, respond: () => new Response('CITATION') },
      { match: UPDATE_CHECK, respond: answerUpdates({ '10.1000/item-0': [RETRACTION] }) },
    );
    const items = Array.from({ length: 24 }, (_, i) => `10.1000/item-${i}`);
    const result = await settle(
      runToolContract(formatCitationsTool, {
        dois: ['10.1000/respelled.', '10.1234/a,b', ...items, '10.1000/item-0'],
        format: 'ris',
        style: 'ieee',
      }),
    );
    expect((result.structuredContent as { notice: string }).notice).toBe(
      [
        'Crossref records updates to 1 cited work: 10.1000/item-0 (retraction). updatedBy lists each notice.',
        'The check for updates did not cover 1 cited work: 10.1234/a,b. Call crossref_get_work for the updates recorded for one.',
        'Processed the first 25 of 26 distinct DOIs; pass the 1 in remainingDois as dois on the next call.',
        'No Crossref record was found for 10.1000/respelled.; it was found as 10.1000/respelled.',
        'Removed 1 duplicate DOI (matched case-insensitively), preserving first-seen order.',
        'Ignored style "ieee" because format "ris" does not use CSL styles.',
      ].join(' '),
    );
  });

  describe('404 per-item doi_not_found without doi.org lookups', () => {
    it('returns per-item doi_not_found on 404 without calling doi.org and keeps sibling ok items intact', async () => {
      http.route({
        match: `${BASE_URL}/works/10.1038%2F171737a0/transform`,
        respond: () => new Response(' @article{WATSON_1953}\n', { status: 200 }),
      });
      http.route({
        match: `${BASE_URL}/works/10.5281%2Fzenodo.3547644/transform`,
        respond: () => new Response('Resource not found.', { status: 404 }),
      });

      const result = await settle(
        runToolContract(formatCitationsTool, {
          dois: ['10.1038/171737a0', '10.5281/zenodo.3547644'],
          format: 'bibtex',
        }),
      );

      expect(result.isError).toBeFalsy();
      expect(http.calls).toHaveLength(3);
      expect(http.calls.every((call) => new URL(call.request.url).origin === BASE_URL)).toBe(true);
      expect(result.structuredContent).toEqual({
        format: 'bibtex',
        results: [
          { doi: '10.1038/171737a0', status: 'ok', citation: '@article{WATSON_1953}' },
          {
            doi: '10.5281/zenodo.3547644',
            status: 'error',
            reason: 'doi_not_found',
            message: 'No Crossref record for DOI: 10.5281/zenodo.3547644',
          },
        ],
      });
      expect(textOf(result)).toContain('10.5281/zenodo.3547644 (error)');
      expect(textOf(result)).toContain('doi_not_found');
    });

    it('returns per-item doi_not_found (not a call-level throw) when every DOI in the batch 404s', async () => {
      http.route({
        match: /\/works\/.*\/transform$/,
        respond: () => new Response('Resource not found.', { status: 404 }),
      });

      const result = await settle(
        runToolContract(formatCitationsTool, {
          dois: ['10.1038/missing-1', '10.1038/missing-2'],
          format: 'text',
          style: 'nonexistent-style-xyz',
        }),
      );

      expect(result.isError).toBeFalsy();
      expect(http.calls).toHaveLength(2);
      expect(result.structuredContent).toEqual({
        format: 'text',
        style: 'nonexistent-style-xyz',
        results: [
          {
            doi: '10.1038/missing-1',
            status: 'error',
            reason: 'doi_not_found',
            message: 'No Crossref record for DOI: 10.1038/missing-1',
          },
          {
            doi: '10.1038/missing-2',
            status: 'error',
            reason: 'doi_not_found',
            message: 'No Crossref record for DOI: 10.1038/missing-2',
          },
        ],
      });
    });
  });

  describe('406 style_not_found fast abort', () => {
    it('classifies HTTP 406 with content-type text/x-bibliography, aborts remaining DOIs immediately, lists verified recovery styles on both surfaces, and keeps URL off error.data', async () => {
      const logWarn = vi.spyOn(logger, 'warning').mockImplementation(() => {});
      let abortedInFlight = false;

      http.route({
        match: `${BASE_URL}/works/10.1038%2F171737a0/transform`,
        respond: () =>
          new Response(
            JSON.stringify({
              code: 'style-not-found',
              message: 'Style [vancouver] does not exist',
              doi: '10.1038/171737a0',
            }),
            {
              status: 406,
              headers: { 'content-type': 'text/x-bibliography' },
            },
          ),
      });
      http.route({
        match: `${BASE_URL}/works/10.1038%2Fsecond/transform`,
        respond: (req) => {
          req.signal.addEventListener('abort', () => {
            abortedInFlight = true;
          });
          return hang(req);
        },
      });
      http.route({
        match: /\/works\/10\.1038%2F(third|fourth|fifth)\/transform$/,
        respond: (req) => hang(req),
      });

      const result = await settle(
        runToolContract(formatCitationsTool, {
          dois: [
            '10.1038/171737a0',
            '10.1038/second',
            '10.1038/third',
            '10.1038/fourth',
            '10.1038/fifth',
          ],
          format: 'text',
          style: 'vancouver',
        }),
      );

      expect(result.isError).toBe(true);
      const err = errorOf(result);
      expect(err.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(err.data).toMatchObject({
        reason: 'style_not_found',
        retryable: false,
        style: 'vancouver',
      });
      expect(JSON.stringify(err.data)).not.toContain(BASE_URL);
      expect(JSON.stringify(err.data)).not.toContain('Style [vancouver]');

      const hint = err.data?.recovery?.hint ?? '';
      const rendered = renderedText(textOf(result));
      for (const style of VERIFIED_STYLES) {
        expect(hint).toContain(style);
        expect(rendered).toContain(style);
      }

      // 406 is non-retryable and aborts in-flight siblings without launching queued DOIs 4 and 5.
      expect(abortedInFlight).toBe(true);
      expect(http.calls.map((c) => c.request.url)).not.toContain(
        `${BASE_URL}/works/10.1038%2Ffourth/transform`,
      );
      expect(http.calls.map((c) => c.request.url)).not.toContain(
        `${BASE_URL}/works/10.1038%2Ffifth/transform`,
      );
      // URL logged once via Pino-only logger for the 406 failure.
      expect(logWarn).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(logWarn.mock.calls[0])).toContain(
        `${BASE_URL}/works/10.1038%2F171737a0/transform`,
      );
      expect(vi.getTimerCount()).toBe(0);
    });

    it('fails the call on a rejected style although a DOI with no citation came first', async () => {
      startWithConfig({ mailto: undefined });
      http.route({ match: transformUrl(GRANT), respond: notAcceptable });
      http.route({ match: transformUrl('10.1038/171737a0'), respond: styleNotFound });

      const result = await settle(
        runToolContract(formatCitationsTool, {
          dois: [GRANT, '10.1038/171737a0'],
          format: 'text',
          style: 'no-such-style',
        }),
      );

      expect(errorOf(result)).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: { reason: 'style_not_found', style: 'no-such-style' },
      });
    });
  });

  describe('406 per-item format_unavailable', () => {
    it.each(['text', 'bibtex', 'ris'] as const)(
      'keeps the other citations when Crossref cannot format one work as %s',
      async (format) => {
        http.route({
          match: transformUrl('10.1038/171737a0'),
          respond: () => new Response('WATSON and CRICK', { status: 200 }),
        });
        http.route({ match: transformUrl(GRANT), respond: notAcceptable });

        const result = await settle(
          runToolContract(formatCitationsTool, { dois: ['10.1038/171737a0', GRANT], format }),
        );

        expect(result.isError).toBeFalsy();
        const message = `Crossref has a record for 10.55776/p37291 but cannot format it as ${format}. Call crossref_get_work for its metadata.`;
        expect(result.structuredContent).toMatchObject({
          results: [
            { doi: '10.1038/171737a0', status: 'ok', citation: 'WATSON and CRICK' },
            { doi: GRANT, status: 'error', reason: 'format_unavailable', message },
          ],
        });
        expect(renderedText(textOf(result))).toContain(`Reason: format_unavailable — ${message}`);
        expect(JSON.stringify(result)).not.toContain('No acceptable resource available');
        expect(JSON.stringify(result)).not.toContain(BASE_URL);
      },
    );

    it.each(['apa', 'no-such-style'])(
      'returns per-item errors when no DOI can be formatted, with style %s',
      async (style) => {
        http.route({ match: /\/works\/.*\/transform$/, respond: notAcceptable });

        const result = await settle(
          runToolContract(formatCitationsTool, {
            dois: [GRANT, '10.3030/101025814'],
            format: 'text',
            style,
          }),
        );

        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).toMatchObject({
          results: [
            { doi: GRANT, status: 'error', reason: 'format_unavailable' },
            { doi: '10.3030/101025814', status: 'error', reason: 'format_unavailable' },
          ],
        });
        expect(http.calls).toHaveLength(2);
      },
    );

    it.each<[string, () => Response]>([
      [
        'HTML',
        () =>
          new Response('<html><body>Not Acceptable: unknown style</body></html>', {
            status: 406,
            headers: { 'content-type': 'text/html' },
          }),
      ],
      ['JSON with another code', () => Response.json({ code: 'other' }, { status: 406 })],
      ['JSON null', () => new Response('null', { status: 406 })],
      ['empty', () => new Response(null, { status: 406 })],
      [
        'over the byte bound',
        () => new Response(`{"code":"style-not-found"${' '.repeat(200_000)}}`, { status: 406 }),
      ],
      [
        'that never ends',
        () =>
          new Response(
            new ReadableStream({
              start: (c) => c.enqueue(new TextEncoder().encode('{"code":"style-not-found"')),
            }),
            { status: 406 },
          ),
      ],
    ])(
      'reads a 406 body that is %s as no citation, not a rejected style',
      async (_kind, respond) => {
        http.route({ match: transformUrl('10.1038/171737a0'), respond });

        const result = await settle(
          runToolContract(formatCitationsTool, {
            dois: ['10.1038/171737a0'],
            format: 'text',
            style: 'nonexistent-style',
          }),
        );

        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).toMatchObject({
          results: [{ doi: '10.1038/171737a0', status: 'error', reason: 'format_unavailable' }],
        });
        expect(JSON.stringify(result)).not.toContain('<html>');
        expect(JSON.stringify(result)).not.toContain(BASE_URL);
      },
    );
  });

  describe('429 rate_limited fast abort and retry behavior', () => {
    it('aborts remaining work immediately on unrecoverable 429 and adds polite-pool advice only when mailto is unset', async () => {
      startWithConfig({ mailto: undefined });
      http.route({
        match: /\/works\/.*\/transform$/,
        respond: () => new Response('', { status: 429, headers: { 'retry-after': '120' } }),
      });

      const result = await settle(
        runToolContract(formatCitationsTool, {
          dois: ['10.1038/one', '10.1038/two', '10.1038/three'],
          format: 'bibtex',
        }),
      );

      expect(result.isError).toBe(true);
      const err = errorOf(result);
      expect(err.code).toBe(JsonRpcErrorCode.RateLimited);
      expect(err.data).toMatchObject({ reason: 'rate_limited', status: 429 });
      expect(JSON.stringify(err.data)).not.toContain(BASE_URL);
      expect(err.data?.recovery?.hint).toContain('Retry-After: 120');
      expect(err.data?.recovery?.hint).toContain(POLITE_POOL_SENTENCE);
      expect(textOf(result)).toContain(POLITE_POOL_SENTENCE);
      // Anonymous concurrency is 1 and Retry-After: 120 fails fast without starting DOI 2 or 3.
      expect(http.calls).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('omits polite-pool advice on 429 when CROSSREF_MAILTO is configured and cancels in-flight siblings', async () => {
      let siblingAborted = false;
      http.route({
        match: `${BASE_URL}/works/10.1038%2Fone/transform`,
        respond: () => new Response('', { status: 429, headers: { 'retry-after': '120' } }),
      });
      http.route({
        match: `${BASE_URL}/works/10.1038%2Ftwo/transform`,
        respond: (req) => {
          req.signal.addEventListener('abort', () => {
            siblingAborted = true;
          });
          return hang(req);
        },
      });
      http.route({
        match: /\/works\/10\.1038%2F(three|four)\/transform$/,
        respond: (req) => hang(req),
      });

      const result = await settle(
        runToolContract(formatCitationsTool, {
          dois: ['10.1038/one', '10.1038/two', '10.1038/three', '10.1038/four'],
          format: 'bibtex',
        }),
      );

      expect(result.isError).toBe(true);
      const err = errorOf(result);
      expect(err.code).toBe(JsonRpcErrorCode.RateLimited);
      expect(err.data?.recovery?.hint).not.toContain(POLITE_POOL_SENTENCE);
      expect(siblingAborted).toBe(true);
      expect(http.calls.map((c) => c.request.url)).not.toContain(
        `${BASE_URL}/works/10.1038%2Ffour/transform`,
      );
      expect(vi.getTimerCount()).toBe(0);
    });

    it('recovers when a transient 429 clears on retry', async () => {
      let attempts = 0;
      http.route({
        match: `${BASE_URL}/works/10.1038%2F171737a0/transform`,
        respond: () => {
          attempts++;
          if (attempts === 1) return new Response('', { status: 429 });
          return new Response(' @article{OK}\n', { status: 200 });
        },
      });

      const result = await settle(
        runToolContract(formatCitationsTool, {
          dois: ['10.1038/171737a0'],
          format: 'bibtex',
        }),
      );

      expect(result.isError).toBeFalsy();
      expect(attempts).toBe(2);
      expect(result.structuredContent).toEqual({
        format: 'bibtex',
        results: [{ doi: '10.1038/171737a0', status: 'ok', citation: '@article{OK}' }],
      });
    });
  });

  describe('partial transient failures vs total outage', () => {
    it('preserves per-item upstream_unavailable and request_timeout beside ok and doi_not_found items', async () => {
      http.route({
        match: `${BASE_URL}/works/10.1038%2Fok/transform`,
        respond: () => new Response(' @article{OK}\n', { status: 200 }),
      });
      http.route({
        match: `${BASE_URL}/works/10.1038%2Fmissing/transform`,
        respond: () => new Response('Resource not found.', { status: 404 }),
      });
      http.route({
        match: `${BASE_URL}/works/10.1038%2Fdown/transform`,
        respond: () => new Response('java.lang.RuntimeException: boom', { status: 503 }),
      });
      http.route({
        match: `${BASE_URL}/works/10.1038%2Fslow/transform`,
        respond: (req) => hang(req),
      });

      const result = await settle(
        runToolContract(formatCitationsTool, {
          dois: ['10.1038/ok', '10.1038/missing', '10.1038/down', '10.1038/slow'],
          format: 'bibtex',
        }),
      );

      expect(result.isError).toBeFalsy();
      const structured = result.structuredContent as {
        format: string;
        results: Array<{ doi: string; status: string; reason?: string; message?: string }>;
      };
      expect(structured.results).toHaveLength(4);
      expect(structured.results[0]).toEqual({
        doi: '10.1038/ok',
        status: 'ok',
        citation: '@article{OK}',
      });
      expect(structured.results[1]).toMatchObject({
        doi: '10.1038/missing',
        status: 'error',
        reason: 'doi_not_found',
      });
      expect(structured.results[2]).toMatchObject({
        doi: '10.1038/down',
        status: 'error',
        reason: 'upstream_unavailable',
      });
      // Raw 5xx body must never leak into per-item message either.
      expect(structured.results[2]?.message).not.toContain('RuntimeException');
      expect(structured.results[3]).toMatchObject({
        doi: '10.1038/slow',
        status: 'error',
        reason: 'request_timeout',
      });
      expect(vi.getTimerCount()).toBe(0);
    });

    it('preserves later ok and 404 items when index 0 fails transiently', async () => {
      http.route({
        match: /\/works\/10\.1038%2Fdown\/transform$/,
        respond: () => new Response('Bad Gateway', { status: 502 }),
      });
      http.route({
        match: /\/works\/10\.1038%2Fok\/transform$/,
        respond: () => new Response(' @article{OK}\n', { status: 200 }),
      });
      http.route({
        match: /\/works\/10\.1038%2Fmissing\/transform$/,
        respond: () => new Response('Resource not found.', { status: 404 }),
      });

      const result = await settle(
        runToolContract(formatCitationsTool, {
          dois: ['10.1038/down', '10.1038/ok', '10.1038/missing'],
          format: 'bibtex',
        }),
      );

      expect(result.isError).toBeUndefined();
      const structured = result.structuredContent as {
        results: Array<{ doi: string; status: string; reason?: string; citation?: string }>;
      };
      expect(structured.results).toHaveLength(3);
      expect(structured.results[0]).toMatchObject({
        doi: '10.1038/down',
        status: 'error',
        reason: 'upstream_unavailable',
      });
      expect(structured.results[1]).toEqual({
        doi: '10.1038/ok',
        status: 'ok',
        citation: '@article{OK}',
      });
      expect(structured.results[2]).toMatchObject({
        doi: '10.1038/missing',
        status: 'error',
        reason: 'doi_not_found',
      });
    });

    it('throws call-level upstream_unavailable on total 5xx outage without leaking URL or raw 5xx body', async () => {
      http.route({
        match: /\/works\/.*\/transform$/,
        respond: () =>
          new Response('java.lang.NullPointerException\n\tat org.crossref', { status: 500 }),
      });

      const result = await settle(
        runToolContract(formatCitationsTool, {
          dois: ['10.1038/one', '10.1038/two'],
          format: 'bibtex',
        }),
      );

      expect(result.isError).toBe(true);
      const err = errorOf(result);
      expect(err.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(err.data).toMatchObject({ reason: 'upstream_unavailable', status: 500 });
      expect(JSON.stringify(err)).not.toContain(BASE_URL);
      expect(JSON.stringify(err)).not.toContain('NullPointerException');
      expect(http.calls).toHaveLength(2 * TOTAL_ATTEMPTS);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('treats HTML error pages and empty 200 bodies as retryable upstream_unavailable', async () => {
      let htmlAttempts = 0;
      let emptyAttempts = 0;
      http.route({
        match: `${BASE_URL}/works/10.1038%2Fhtml/transform`,
        respond: () => {
          htmlAttempts++;
          if (htmlAttempts === 1) {
            return new Response('<!DOCTYPE html><html><body>Maintenance</body></html>', {
              status: 200,
              headers: { 'content-type': 'text/html' },
            });
          }
          return new Response(' @article{RECOVERED}\n', { status: 200 });
        },
      });
      http.route({
        match: `${BASE_URL}/works/10.1038%2Fempty/transform`,
        respond: () => {
          emptyAttempts++;
          return new Response('   \n  ', { status: 200 });
        },
      });

      const result = await settle(
        runToolContract(formatCitationsTool, {
          dois: ['10.1038/html', '10.1038/empty'],
          format: 'bibtex',
        }),
      );

      expect(result.isError).toBeFalsy();
      expect(htmlAttempts).toBe(2);
      expect(emptyAttempts).toBe(TOTAL_ATTEMPTS);
      expect(result.structuredContent).toMatchObject({
        format: 'bibtex',
        results: [
          { doi: '10.1038/html', status: 'ok', citation: '@article{RECOVERED}' },
          { doi: '10.1038/empty', status: 'error', reason: 'upstream_unavailable' },
        ],
      });
    });
  });

  describe('concurrency limits and 45 s batch deadline', () => {
    it('runs up to 3 requests in flight when CROSSREF_MAILTO is set', async () => {
      let inFlight = 0;
      let peakInFlight = 0;
      const gates: Array<PromiseWithResolvers<Response>> = [];

      http.route({
        match: /\/works\/.*\/transform$/,
        respond: () => {
          inFlight++;
          peakInFlight = Math.max(peakInFlight, inFlight);
          const gate = Promise.withResolvers<Response>();
          gates.push(gate);
          return gate.promise.finally(() => {
            inFlight--;
          });
        },
      });

      const dois = ['10.1038/a', '10.1038/b', '10.1038/c', '10.1038/d', '10.1038/e'];
      const pending = runToolContract(formatCitationsTool, { dois, format: 'bibtex' });
      await vi.advanceTimersByTimeAsync(0);

      expect(peakInFlight).toBe(3);
      expect(inFlight).toBe(3);
      expect(http.calls).toHaveLength(3);

      // Release first wave; workers pick up remaining 2 DOIs.
      for (let i = 0; i < 3; i++) {
        gates[i]?.resolve(new Response(` @article{A${i}}\n`, { status: 200 }));
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(http.calls).toHaveLength(5);
      expect(peakInFlight).toBe(3);

      for (let i = 3; i < 5; i++) {
        gates[i]?.resolve(new Response(` @article{A${i}}\n`, { status: 200 }));
      }
      const result = await pending;
      expect(result.isError).toBeFalsy();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('serializes to concurrency 1 when CROSSREF_MAILTO is unset', async () => {
      startWithConfig({ mailto: undefined });
      let inFlight = 0;
      let peakInFlight = 0;
      const gates: Array<PromiseWithResolvers<Response>> = [];

      http.route({
        match: /\/works\/.*\/transform$/,
        respond: () => {
          inFlight++;
          peakInFlight = Math.max(peakInFlight, inFlight);
          const gate = Promise.withResolvers<Response>();
          gates.push(gate);
          return gate.promise.finally(() => {
            inFlight--;
          });
        },
      });

      const dois = ['10.1038/a', '10.1038/b', '10.1038/c'];
      const pending = runToolContract(formatCitationsTool, { dois, format: 'bibtex' });
      await vi.advanceTimersByTimeAsync(0);

      expect(peakInFlight).toBe(1);
      expect(http.calls).toHaveLength(1);
      expect(http.calls[0]?.request.headers.get('user-agent')).not.toContain('mailto:');

      for (let i = 0; i < dois.length; i++) {
        gates[i]?.resolve(new Response(` @article{B${i}}\n`, { status: 200 }));
        await vi.advanceTimersByTimeAsync(0);
      }

      const result = await pending;
      expect(result.isError).toBeFalsy();
      expect(peakInFlight).toBe(1);
      expect(http.calls).toHaveLength(4);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('bounds the entire batch to 45 s, keeping completed items and marking unstarted items request_timeout', async () => {
      startWithConfig({ mailto: undefined, timeoutMs: 20_000 });

      http.route({
        match: `${BASE_URL}/works/10.1038%2Ffast/transform`,
        respond: () => new Response(' @article{FAST}\n', { status: 200 }),
      });
      http.route({
        match: `${BASE_URL}/works/10.1038%2Fslow-1/transform`,
        respond: (req) => hang(req),
      });
      http.route({
        match: `${BASE_URL}/works/10.1038%2Fslow-2/transform`,
        respond: (req) => hang(req),
      });
      http.route({
        match: `${BASE_URL}/works/10.1038%2Fslow-3/transform`,
        respond: (req) => hang(req),
      });
      http.route({
        match: `${BASE_URL}/works/10.1038%2Fnever-started/transform`,
        respond: (req) => hang(req),
      });

      const pending = runToolContract(formatCitationsTool, {
        dois: [
          '10.1038/fast',
          '10.1038/slow-1',
          '10.1038/slow-2',
          '10.1038/slow-3',
          '10.1038/never-started',
        ],
        format: 'bibtex',
      });

      // fast finishes at 0ms; slow-1 times out at 20s; slow-2 times out at 40s; slow-3 is cut at 45s.
      await vi.advanceTimersByTimeAsync(45_000);
      const result = await pending;

      expect(result.isError).toBeFalsy();
      const structured = result.structuredContent as {
        results: Array<{ doi: string; status: string; reason?: string }>;
      };
      expect(structured.results.map((r) => [r.doi, r.status, r.reason])).toEqual([
        ['10.1038/fast', 'ok', undefined],
        ['10.1038/slow-1', 'error', 'request_timeout'],
        ['10.1038/slow-2', 'error', 'request_timeout'],
        ['10.1038/slow-3', 'error', 'request_timeout'],
        ['10.1038/never-started', 'error', 'request_timeout'],
      ]);
      // never-started must never have been fetched after the 45 s batch deadline elapsed.
      expect(http.calls.map((c) => c.request.url)).not.toContain(
        `${BASE_URL}/works/10.1038%2Fnever-started/transform`,
      );
      expect(vi.getTimerCount()).toBe(0);
    });

    it('throws call-level request_timeout when every item in the batch times out', async () => {
      http.route({
        match: /\/works\/.*\/transform$/,
        respond: (req) => hang(req),
      });

      const result = await settle(
        runToolContract(formatCitationsTool, {
          dois: ['10.1038/slow-a', '10.1038/slow-b'],
          format: 'bibtex',
        }),
      );

      expect(result.isError).toBe(true);
      expect(errorOf(result)).toMatchObject({
        code: JsonRpcErrorCode.Timeout,
        data: { reason: 'request_timeout' },
      });
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('one request inside the batch', () => {
    type Results = { results: Array<{ status: string; reason?: string; message?: string }> };

    it('ends its retries at 25 s and leaves the DOIs after it their own', async () => {
      http.route({
        match: `${BASE_URL}/works/10.1038%2Fslow-504/transform`,
        respond: answerAfter(9_000, () => new Response('no', { status: 504 })),
      });
      http.route({
        match: `${BASE_URL}/works/10.1038%2Fok/transform`,
        respond: () => new Response(' @article{OK}\n', { status: 200 }),
      });
      startWithConfig({ mailto: undefined });

      const pending = runToolContract(formatCitationsTool, {
        dois: ['10.1038/slow-504', '10.1038/ok'],
        format: 'bibtex',
      });
      await vi.advanceTimersByTimeAsync(24_999);
      expect(http.calls.map((c) => c.request.url)).not.toContain(
        `${BASE_URL}/works/10.1038%2Fok/transform`,
      );
      await vi.advanceTimersByTimeAsync(20_000);

      const { results } = (await pending).structuredContent as Results;
      expect(results).toEqual([
        {
          doi: '10.1038/slow-504',
          status: 'error',
          reason: 'request_timeout',
          message: 'Crossref did not answer within the 25000ms request deadline.',
        },
        { doi: '10.1038/ok', status: 'ok', citation: '@article{OK}' },
      ]);
    });

    it('reports the 429 the batch ran out of time to retry', async () => {
      startWithConfig({ mailto: undefined, timeoutMs: 20_000 });
      let sent = 0;
      http.route({
        match: `${BASE_URL}/works/10.1038%2Flimited/transform`,
        respond: (req) =>
          ++sent === 1
            ? new Response('', { status: 429, headers: { 'retry-after': '3' } })
            : hang(req),
      });
      http.route({ match: /\/works\/.*\/transform$/, respond: hang });

      const pending = runToolContract(formatCitationsTool, {
        dois: ['10.1038/slow-1', '10.1038/slow-2', '10.1038/limited'],
        format: 'bibtex',
      });
      await vi.advanceTimersByTimeAsync(45_000);

      expect(sent).toBe(2);
      expect(errorOf(await pending)).toMatchObject({
        code: JsonRpcErrorCode.RateLimited,
        data: { reason: 'rate_limited', retryAfter: 3 },
      });
      expect(vi.getTimerCount()).toBe(0);
    });

    it('logs one line per DOI that failed, with its URL', async () => {
      const logWarn = vi.spyOn(logger, 'warning').mockImplementation(() => {});
      http.route({
        match: /\/works\/10\.1038%2Fdown-\d\/transform$/,
        respond: () => new Response('', { status: 503 }),
      });
      http.route({
        match: `${BASE_URL}/works/10.1038%2Fmissing/transform`,
        respond: () => new Response('Resource not found.', { status: 404 }),
      });

      await settle(
        runToolContract(formatCitationsTool, {
          dois: ['10.1038/down-1', '10.1038/missing', '10.1038/down-2'],
          format: 'bibtex',
        }),
      );

      const logged = logWarn.mock.calls.filter(
        ([message]) => message === 'Crossref request failed',
      );
      expect(logged).toHaveLength(2);
      expect(JSON.stringify(logged)).toContain(`${BASE_URL}/works/10.1038%2Fdown-1/transform`);
      expect(JSON.stringify(logged)).toContain(`${BASE_URL}/works/10.1038%2Fdown-2/transform`);
    });
  });

  describe('caller cancellation (ctx.signal)', () => {
    it('sends zero requests when caller signal is already aborted', async () => {
      const controller = new AbortController();
      controller.abort(new Error('pre-aborted'));

      const result = await runToolContract(
        formatCitationsTool,
        { dois: ['10.1038/171737a0'], format: 'bibtex' },
        { context: { signal: controller.signal } },
      );

      expect(result.isError).toBe(true);
      expect(errorOf(result).code).toBe(JsonRpcErrorCode.RequestCancelled);
      expect(http.calls).toHaveLength(0);
    });

    it('aborts in-flight work immediately on caller cancel and never degrades to partial success', async () => {
      const controller = new AbortController();
      let inFlightAborted = false;

      http.route({
        match: `${BASE_URL}/works/10.1038%2Fdone/transform`,
        respond: () => new Response(' @article{DONE}\n', { status: 200 }),
      });
      http.route({
        match: `${BASE_URL}/works/10.1038%2Fpending/transform`,
        respond: (req) => {
          req.signal.addEventListener('abort', () => {
            inFlightAborted = true;
          });
          return hang(req);
        },
      });
      http.route({
        match: /\/works\/10\.1038%2Fqueued-\d\/transform$/,
        respond: (req) => hang(req),
      });

      const pending = runToolContract(
        formatCitationsTool,
        {
          dois: [
            '10.1038/done',
            '10.1038/pending',
            '10.1038/queued-1',
            '10.1038/queued-2',
            '10.1038/queued-3',
          ],
          format: 'bibtex',
        },
        { context: { signal: controller.signal } },
      );

      await vi.advanceTimersByTimeAsync(0);
      controller.abort(new Error('caller cancelled'));
      await vi.advanceTimersByTimeAsync(0);

      const result = await pending;
      expect(result.isError).toBe(true);
      expect(errorOf(result).code).toBe(JsonRpcErrorCode.RequestCancelled);
      expect(inFlightAborted).toBe(true);
      expect(http.calls.map((c) => c.request.url)).not.toContain(
        `${BASE_URL}/works/10.1038%2Fqueued-3/transform`,
      );
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('pure helpers', () => {
    it('normalizes whitespace per format without mangling RIS end tag', () => {
      expect(normalizeCitationText(' @article{A}\n', 'bibtex')).toBe('@article{A}');
      expect(normalizeCitationText('\n  Author (2024). \n', 'text')).toBe('Author (2024).');
      expect(normalizeCitationText('\r\nTY  - JOUR\nER  - \r\n', 'ris')).toBe('TY  - JOUR\nER  - ');
      expect(stripOuterNewlines('\n\r\nhello  \n\r')).toBe('hello  ');
    });

    it('measures longest contiguous backtick runs accurately', () => {
      expect(longestBacktickRun('no backticks')).toBe(0);
      expect(longestBacktickRun('single ` and `` double')).toBe(2);
      expect(longestBacktickRun('triple ``` and ````` five and `` two')).toBe(5);
    });
  });
});

describe('crossref_format_citations linear scaling', () => {
  it.each<[string, (size: number) => string]>([
    ['valid style characters', (size) => repeatTo('a-', size)],
    ['mismatch at end after long valid prefix', (size) => `${repeatTo('a', size - 1)}!`],
    ['line breaks throughout', (size) => repeatTo('  \r\n', size)],
    ['long line ending in a break', (size) => `${repeatTo('§1 x', size - 2)}\ny`],
  ])(
    'STYLE_ID_PATTERN scales linearly on %s',
    (_label, make) => {
      expectLinearScaling(make, (input) => STYLE_ID_PATTERN.test(input));
    },
    0,
  );

  it.each<[string, (size: number) => string]>([
    ['solid backtick run', (size) => repeatTo('`', size)],
    ['alternating backtick runs', (size) => repeatTo('```x', size)],
    ['line breaks throughout', (size) => repeatTo('  \r\n', size)],
    ['long line ending in a break', (size) => `${repeatTo('§1 x', size - 2)}\ny`],
  ])(
    'longestBacktickRun scales linearly on %s',
    (_label, make) => {
      expectLinearScaling(make, longestBacktickRun);
    },
    0,
  );

  it.each<[string, (size: number) => string]>([
    [
      'leading and trailing newlines around content',
      (size) => `\r\n${repeatTo('x', size - 4)}\r\n`,
    ],
    ['line breaks throughout', (size) => repeatTo('  \r\n', size)],
    ['long line ending in a break', (size) => `${repeatTo('§1 x', size - 2)}\ny`],
  ])(
    'stripOuterNewlines scales linearly on %s',
    (_label, make) => {
      expectLinearScaling(make, stripOuterNewlines);
    },
    0,
  );

  it.each<[string, 'bibtex' | 'ris' | 'text', (size: number) => string]>([
    ['bibtex with repeated backtick runs', 'bibtex', (size) => repeatTo('```a', size)],
    ['ris with line breaks throughout', 'ris', (size) => repeatTo('  \r\n', size)],
    ['text with long line ending in a break', 'text', (size) => `${repeatTo('§1 x', size - 2)}\ny`],
    ['text with line breaks throughout', 'text', (size) => repeatTo('  \r\n', size)],
  ])(
    'format() scales linearly on %s',
    (_label, format, make) => {
      const render = formatCitationsTool.format;
      if (!render) throw new Error('formatCitationsTool.format is undefined');
      expectLinearScaling(make, (citation) =>
        render({
          format,
          ...(format === 'text' ? { style: 'apa' } : {}),
          results: [{ doi: '10.1038/171737a0', status: 'ok', citation }],
        }),
      );
    },
    0,
  );
});
