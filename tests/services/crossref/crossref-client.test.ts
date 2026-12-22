/**
 * @fileoverview How requests of one tool call run together: the deadline they share, the side
 * request sent once, and what a side request's failure costs the answer beside it. The real retry
 * loop runs over a fetch fake on fake timers, so every elapsed time here is the client's own clock.
 * @module tests/services/crossref/crossref-client.test
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import {
  createFetchMock,
  createMockContext,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answerAfter, hang, singleRecord } from '../../helpers/crossref-responses.js';

vi.mock('@/config/server-config.js', () => ({
  getServerConfig: vi.fn().mockReturnValue({
    mailto: 'test@example.com',
    baseUrl: 'https://api.crossref.test',
    timeoutMs: 10_000,
    clampLimits: true,
  }),
}));

import { getServerConfig } from '@/config/server-config.js';
import { getReferencesTool, getWorkTool } from '@/mcp-server/tools/definitions/index.js';
import { bestEffort, CrossrefClient } from '@/services/crossref/crossref-client.js';
import { initCrossrefService } from '@/services/crossref/crossref-service.js';

const CROSSREF = /^https:\/\/api\.crossref\.test\//;
const DOI_ORG = /^https:\/\/doi\.org\//;
const PATH = '/journals?query=nature';

const http = createFetchMock();

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  http.reset();
  http.install();
  initCrossrefService();
});

afterEach(() => {
  http.restore();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const status = (code: number, headers?: Record<string, string>) => () =>
  new Response('no', { status: code, ...(headers && { headers }) });

/** A pending call's outcome, and whether it has one yet. */
function track<T>(promise: Promise<T>) {
  const state: { settled: boolean; value?: T; error?: unknown } = { settled: false };
  promise.then(
    (value) => Object.assign(state, { settled: true, value }),
    (error: unknown) => Object.assign(state, { settled: true, error }),
  );
  return state;
}

describe('a deadline several requests share', () => {
  it('opens at 50 s, or CROSSREF_TIMEOUT_MS when that is longer', () => {
    vi.setSystemTime(1_000_000);
    expect(new CrossrefClient().openCall()).toEqual({ endsAt: 1_050_000, limitMs: 50_000 });

    vi.mocked(getServerConfig).mockReturnValueOnce({
      mailto: undefined,
      baseUrl: 'https://api.crossref.test',
      timeoutMs: 70_000,
      clampLimits: true,
      normalizeInputs: true,
    });
    expect(new CrossrefClient().openCall()).toEqual({ endsAt: 1_070_000, limitMs: 70_000 });
  });

  it('leaves a request its own 25 s while the call has at least that left', async () => {
    http.route({ match: CROSSREF, respond: answerAfter(9_000, status(504)) });
    const client = new CrossrefClient();
    const deadline = client.openCall();
    await vi.advanceTimersByTimeAsync(25_000);

    const call = track(client.request(PATH, createMockContext(), { deadline }));
    await vi.advanceTimersByTimeAsync(24_999);
    expect(call.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(call.error).toMatchObject({
      message: 'Crossref did not answer within the 25000ms request deadline.',
      data: { reason: 'request_timeout', deadlineMs: 25_000 },
    });
  });

  it('cuts a request at what is left of the call, and names the shared deadline', async () => {
    http.route({ match: CROSSREF, respond: hang });
    const client = new CrossrefClient();
    const deadline = client.openCall();
    await vi.advanceTimersByTimeAsync(44_000);

    const call = track(client.request(PATH, createMockContext(), { deadline }));
    await vi.advanceTimersByTimeAsync(5_999);
    expect(call.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(call.error).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      message: "Crossref did not answer within the 50000ms deadline this call's requests share.",
      data: { reason: 'request_timeout', deadlineMs: 50_000 },
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reports the 429 it ran out of time to retry, not the cut attempt after it', async () => {
    let sent = 0;
    http.route({
      match: CROSSREF,
      respond: (request) => (++sent === 1 ? status(429, { 'retry-after': '2' })() : hang(request)),
    });
    const client = new CrossrefClient();
    const deadline = client.openCall();
    await vi.advanceTimersByTimeAsync(44_000);

    const call = track(client.request(PATH, createMockContext(), { deadline }));
    await vi.advanceTimersByTimeAsync(6_000);

    expect(call.error).toMatchObject({ data: { reason: 'rate_limited', retryAfter: '2' } });
    expect(sent).toBe(2);
  });

  it.each([0, 5_000])('sends nothing %i ms after the call ran out', async (late) => {
    http.route({ match: CROSSREF, respond: () => singleRecord({}) });
    const client = new CrossrefClient();
    const deadline = client.openCall();
    await vi.advanceTimersByTimeAsync(50_000 + late);

    const call = track(client.request(PATH, createMockContext(), { deadline }));
    await vi.advanceTimersByTimeAsync(1);

    expect(call.error).toMatchObject({ data: { reason: 'request_timeout', deadlineMs: 50_000 } });
    expect(http.calls).toHaveLength(0);
  });

  it('opens a window no longer than what is left of the call', () => {
    const client = new CrossrefClient();
    const ctx = createMockContext();
    const endsAt = Date.now() + 4_000;
    using cut = client.openWindow(ctx, { deadline: { endsAt, limitMs: 50_000 } });
    using whole = client.openWindow(ctx, { deadline: client.openCall() });
    using alone = client.openWindow(ctx);

    expect([cut.windowMs, whole.windowMs, alone.windowMs]).toEqual([4_000, 10_000, 10_000]);
  });
});

describe('a request sent once', () => {
  it.each([
    { failure: '503', respond: status(503), reason: 'upstream_unavailable' },
    { failure: '429', respond: status(429, { 'retry-after': '1' }), reason: 'rate_limited' },
    { failure: '504', respond: status(504), reason: 'request_timeout' },
  ])('is not retried after $failure', async ({ respond, reason }) => {
    http.route({ match: CROSSREF, respond: () => respond() });
    const call = track(
      new CrossrefClient().request(PATH, createMockContext(), { singleAttempt: true }),
    );
    await vi.runAllTimersAsync();

    expect(call.error).toBeInstanceOf(McpError);
    expect(call.error).toMatchObject({ data: { reason } });
    expect(http.calls).toHaveLength(1);
  });

  it('answers like any other request when Crossref does', async () => {
    http.route({ match: CROSSREF, respond: () => singleRecord({ title: 'Nature' }) });
    await expect(
      new CrossrefClient().request(PATH, createMockContext(), { singleAttempt: true }),
    ).resolves.toMatchObject({ message: { title: 'Nature' } });
  });
});

describe('a request stopped with its batch', () => {
  it.each([
    { when: 'in flight', respond: hang },
    { when: 'waiting to retry', respond: () => status(503)() },
  ])('ends at once and is not logged when $when', async ({ respond }) => {
    const logWarn = vi.spyOn(logger, 'warning').mockImplementation(() => {});
    http.route({ match: CROSSREF, respond });
    const stop = new AbortController();
    const call = track(
      new CrossrefClient().request(PATH, createMockContext(), { signal: stop.signal }),
    );
    await vi.advanceTimersByTimeAsync(100);
    expect(call.settled).toBe(false);
    stop.abort(new Error('a sibling failed the batch'));
    await vi.advanceTimersByTimeAsync(0);

    expect(call.settled).toBe(true);
    expect(call.error).toBeDefined();
    expect(call.error).not.toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(http.calls).toHaveLength(1);
    expect(logWarn).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("still ends as the caller's cancellation when it is the caller who cancels", async () => {
    http.route({ match: CROSSREF, respond: hang });
    const controller = new AbortController();
    const call = track(
      new CrossrefClient().request(PATH, createMockContext({ signal: controller.signal }), {
        signal: new AbortController().signal,
      }),
    );
    await vi.advanceTimersByTimeAsync(100);
    controller.abort(new Error('caller cancelled'));
    await vi.advanceTimersByTimeAsync(0);

    expect(call.error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
  });
});

describe('bestEffort', () => {
  it('reads an answer through', async () => {
    await expect(bestEffort(Promise.resolve({ n: 1 }), createMockContext())).resolves.toEqual({
      n: 1,
    });
  });

  it.each([429, 503, 400])('absorbs an HTTP %i', async (code) => {
    http.route({ match: CROSSREF, respond: () => status(code)() });
    const ctx = createMockContext();
    const call = track(
      bestEffort(new CrossrefClient().request(PATH, ctx, { singleAttempt: true }), ctx),
    );
    await vi.runAllTimersAsync();

    expect(call).toEqual({ settled: true, value: undefined });
  });

  it("rethrows the caller's cancellation", async () => {
    const controller = new AbortController();
    const ctx = createMockContext({ signal: controller.signal });
    http.route({ match: CROSSREF, respond: hang });
    const call = track(
      bestEffort(new CrossrefClient().request(PATH, ctx, { singleAttempt: true }), ctx),
    );
    await vi.advanceTimersByTimeAsync(100);
    controller.abort(new Error('caller cancelled'));
    await vi.runAllTimersAsync();

    expect(call.error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
  });

  it('rethrows what is not a request failure', async () => {
    const bug = new TypeError('undefined is not a function');
    await expect(bestEffort(Promise.reject(bug), createMockContext())).rejects.toBe(bug);
  });
});

/**
 * A DOI ending in punctuation that Crossref lacks is three requests: the record, the trimmed
 * spelling, and the registry. Each here takes as long as it can and still answer: two 503s and a
 * 404 inside the 25 s a request may take, twice, and then a registry that never answers.
 */
describe('a lookup that retries a trimmed DOI', () => {
  it.each([
    { name: 'crossref_get_work', tool: getWorkTool },
    { name: 'crossref_get_references', tool: getReferencesTool },
  ])('$name settles inside 50 s', async ({ tool }) => {
    let sent = 0;
    http.route(
      {
        match: CROSSREF,
        respond: (request) =>
          ++sent % 3 === 0
            ? answerAfter(8_000, status(404))(request)
            : answerAfter(6_500, status(503))(request),
      },
      { match: DOI_ORG, respond: hang },
    );

    const call = track(runToolContract(tool, { doi: '10.1038/not-registered.' }));
    await vi.advanceTimersByTimeAsync(49_999);
    expect(call.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(sent).toBe(6);
    expect(call.value?.structuredContent).toMatchObject({
      error: { data: { reason: 'doi_not_found' } },
    });
  });
});
