/**
 * @fileoverview How requests of one tool call run together: the deadline they share, the bounds
 * of a side request, and what its failure costs the answer beside it. The real retry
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
      retractionReasons: false,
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

    expect(call.error).toMatchObject({ data: { reason: 'rate_limited', retryAfter: 2 } });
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

describe('a side request', () => {
  const tooMany = (retryAfter?: string) =>
    status(429, retryAfter === undefined ? undefined : { 'retry-after': retryAfter });
  const record = () => singleRecord({ title: 'Nature' });

  /** Answer the nth request with the nth of `answers`, and every one after the last with it. */
  function answerInTurn(...answers: ((request: Request) => Response | Promise<Response>)[]) {
    let sent = 0;
    http.route({
      match: CROSSREF,
      respond: (request) =>
        (answers[Math.min(sent++, answers.length - 1)] as (typeof answers)[number])(request),
    });
  }

  /** Send one, and note when it settles on the clock it started. */
  function sideRequest(deadlineMs?: number) {
    const began = Date.now();
    const deadline =
      deadlineMs === undefined ? undefined : { endsAt: began + deadlineMs, limitMs: 50_000 };
    const state: { after?: number } = {};
    const call = track(
      new CrossrefClient()
        .request(PATH, createMockContext(), { deadline, sideRequest: true })
        .finally(() => {
          state.after = Date.now() - began;
        }),
    );
    return Object.assign(call, { took: () => state.after });
  }

  it.each([
    { failure: 'a 503', respond: status(503), reason: 'upstream_unavailable' },
    { failure: 'a 504', respond: status(504), reason: 'request_timeout' },
    { failure: 'a 400', respond: status(400), reason: 'invalid_parameter' },
    {
      failure: 'a network failure',
      respond: () => Promise.reject(new TypeError('fetch failed')),
      reason: 'upstream_unavailable',
    },
  ])('is not retried after $failure', async ({ respond, reason }) => {
    answerInTurn(respond, record);
    const call = sideRequest();
    await vi.runAllTimersAsync();

    expect(call.error).toBeInstanceOf(McpError);
    expect(call.error).toMatchObject({ data: { reason } });
    expect(http.calls).toHaveLength(1);
  });

  it.each([
    { answers: [tooMany('2')], waits: 2_000 },
    { answers: [tooMany()], waits: 1_000 },
    { answers: [tooMany('0')], waits: 0 },
    { answers: [tooMany('2'), tooMany(), tooMany('5')], waits: 9_000 },
  ])('is sent again $waits ms on, after 429s alone', async ({ answers, waits }) => {
    answerInTurn(...answers, record);
    const call = sideRequest();
    await vi.runAllTimersAsync();

    expect(call.value).toMatchObject({ message: { title: 'Nature' } });
    expect(call.took()).toBe(waits);
    expect(http.calls).toHaveLength(answers.length + 1);
  });

  it('ends on another failure met after a 429', async () => {
    answerInTurn(tooMany('1'), status(503), record);
    const call = sideRequest();
    await vi.runAllTimersAsync();

    expect(call.error).toMatchObject({ data: { reason: 'upstream_unavailable' } });
    expect(call.took()).toBe(1_000);
    expect(http.calls).toHaveLength(2);
  });

  it.each([
    { label: 'each naming a 4 s wait', answers: [tooMany('4')], took: 8_000, requests: 3 },
    { label: 'none naming a wait', answers: [tooMany()], took: 7_000, requests: 4 },
    { label: 'naming a wait past the window', answers: [tooMany('11')], took: 0, requests: 1 },
    { label: 'the last left hanging', answers: [tooMany('4'), hang], took: 10_000, requests: 2 },
  ])(
    'reports the 429 inside one CROSSREF_TIMEOUT_MS when 429s do not clear, $label',
    async ({ answers, took, requests }) => {
      answerInTurn(...answers);
      const call = sideRequest();
      await vi.runAllTimersAsync();

      expect(call.error).toMatchObject({
        code: JsonRpcErrorCode.RateLimited,
        data: { reason: 'rate_limited' },
      });
      expect(call.took()).toBe(took);
      expect(http.calls).toHaveLength(requests);
    },
  );

  it('ends one CROSSREF_TIMEOUT_MS after it was sent when Crossref never answers', async () => {
    answerInTurn(hang);
    const call = sideRequest();
    await vi.runAllTimersAsync();

    expect(call.error).toMatchObject({ data: { reason: 'request_timeout' } });
    expect(call.took()).toBe(10_000);
    expect(http.calls).toHaveLength(1);
  });

  it.each([
    { label: 'a retry', answers: [tooMany('2'), hang], took: 3_000, requests: 2 },
    { label: 'a wait it has no time for', answers: [tooMany('4')], took: 0, requests: 1 },
  ])("ends $label at what is left of the call's deadline", async ({ answers, took, requests }) => {
    answerInTurn(...answers);
    const call = sideRequest(3_000);
    await vi.runAllTimersAsync();

    expect(call.error).toMatchObject({ data: { reason: 'rate_limited' } });
    expect(call.took()).toBe(took);
    expect(http.calls).toHaveLength(requests);
  });
});

describe('a caller already gone', () => {
  it('hears the cancellation, and nothing is sent or logged', async () => {
    const logWarn = vi.spyOn(logger, 'warning').mockImplementation(() => {});
    http.route({ match: CROSSREF, respond: () => singleRecord({}) });
    const controller = new AbortController();
    controller.abort(new Error('caller cancelled'));

    await expect(
      new CrossrefClient().request(PATH, createMockContext({ signal: controller.signal })),
    ).rejects.toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(http.calls).toHaveLength(0);
    expect(logWarn).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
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
      bestEffort(new CrossrefClient().request(PATH, ctx, { sideRequest: true }), ctx),
    );
    await vi.runAllTimersAsync();

    expect(call).toEqual({ settled: true, value: undefined });
  });

  it("rethrows the caller's cancellation", async () => {
    const controller = new AbortController();
    const ctx = createMockContext({ signal: controller.signal });
    http.route({ match: CROSSREF, respond: hang });
    const call = track(
      bestEffort(new CrossrefClient().request(PATH, ctx, { sideRequest: true }), ctx),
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
