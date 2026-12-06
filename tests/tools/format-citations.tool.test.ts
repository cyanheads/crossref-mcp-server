/**
 * @fileoverview End-to-end contract, concurrency, deadline, error-classification, and linear
 * scaling tests for `crossref_format_citations`. Drives the real `CrossrefService`, `withRetry`,
 * `httpErrorFromResponse`, and `formatCitationsTool` through a fetch fake so retry loops,
 * status mapping, header negotiation, concurrency limits, and deadline signals are all exercised.
 * @module tests/tools/format-citations.tool.test
 */

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { validateDefinitions } from '@cyanheads/mcp-ts-core/linter';
import { createFetchMock, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderedText } from '../helpers/content.js';
import { hang, type ToolResult, textOf } from '../helpers/crossref-responses.js';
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
  }),
}));

import { getServerConfig } from '@/config/server-config.js';
import {
  formatCitationsTool,
  longestBacktickRun,
  MAX_CITATION_DOIS,
  STYLE_ID_PATTERN,
} from '@/mcp-server/tools/definitions/format-citations.tool.js';
import {
  initCrossrefService,
  normalizeCitationText,
  stripOuterNewlines,
} from '@/services/crossref/crossref-service.js';

const http = createFetchMock();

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

async function settle<T>(promise: Promise<T>): Promise<T> {
  await vi.runAllTimersAsync();
  return promise;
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

    it('rejects more than 25 DOIs', async () => {
      const dois = Array.from({ length: MAX_CITATION_DOIS + 1 }, (_, i) => `10.1000/item-${i}`);
      const result = await runToolContract(formatCitationsTool, {
        dois,
        format: 'bibtex',
      });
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
      expect(http.calls).toHaveLength(MAX_CITATION_DOIS);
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
      expect(http.calls).toHaveLength(1);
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
      expect(http.calls).toHaveLength(2);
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
          res.writeHead(308, { Location: '/works/10.3102%2F01623737004002141/transform' });
          res.end();
          return;
        }
        if (req.url === '/works/10.3102%2F01623737004002141/transform') {
          res.writeHead(200, { 'content-type': 'application/x-bibtex' });
          res.end(' @article{PRIME_1982, doi={10.3102/01623737004002141}}\n');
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
          '/works/10.3102%2F01623737004002141/transform',
        ]);
        expect(seenAccepts).toEqual(['application/x-bibtex', 'application/x-bibtex']);
        expect(result.structuredContent).toEqual({
          format: 'bibtex',
          results: [
            {
              doi: '10.2307/1164009',
              status: 'ok',
              citation: '@article{PRIME_1982, doi={10.3102/01623737004002141}}',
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
      expect(http.calls).toHaveLength(2);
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

    it('classifies a non-JSON HTML 406 on format=text as style_not_found without leaking HTML or URL', async () => {
      http.route({
        match: `${BASE_URL}/works/10.1038%2F171737a0/transform`,
        respond: () =>
          new Response('<html><body>Not Acceptable: unknown style</body></html>', {
            status: 406,
            headers: { 'content-type': 'text/html' },
          }),
      });

      const result = await settle(
        runToolContract(formatCitationsTool, {
          dois: ['10.1038/171737a0'],
          format: 'text',
          style: 'nonexistent-style',
        }),
      );

      expect(result.isError).toBe(true);
      const err = errorOf(result);
      expect(err.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(err.data).toMatchObject({
        reason: 'style_not_found',
        retryable: false,
        style: 'nonexistent-style',
      });
      expect(JSON.stringify(err)).not.toContain('<html>');
      expect(JSON.stringify(err.data)).not.toContain(BASE_URL);
    });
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
      expect(http.calls).toHaveLength(3);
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
