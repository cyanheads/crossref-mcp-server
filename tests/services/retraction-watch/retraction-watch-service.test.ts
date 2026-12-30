/**
 * @fileoverview The Retraction Watch data as the service holds it: one download however many calls
 * want it, how long a call waits and what ends its wait, when a copy is renewed, and what a failure
 * costs. The real service runs over a fetch fake on fake timers.
 * @module tests/services/retraction-watch/retraction-watch-service.test
 */

import { createFetchMock } from '@cyanheads/mcp-ts-core/testing';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import {
  getRetractionWatchService,
  initRetractionWatchService,
  type RetractionReasons,
  type RetractionWatchService,
} from '@/services/retraction-watch/retraction-watch-service.js';
import { answerAfter, hang } from '../../helpers/crossref-responses.js';
import { answerData, CSV, DATA_URL, fedBody, REASONS } from '../../helpers/retraction-watch.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const START = Date.UTC(2026, 11, 29, 9);

const http = createFetchMock();
let service: RetractionWatchService;
let warning: MockInstance<typeof logger.warning>;

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  warning = vi.spyOn(logger, 'warning').mockImplementation(() => {});
  vi.spyOn(logger, 'info').mockImplementation(() => {});
  http.reset();
  http.install();
  initRetractionWatchService({ mcpServerName: 'crossref-mcp-server', mcpServerVersion: '1.2.3' });
  service = getRetractionWatchService();
});

afterEach(async () => {
  await service.close();
  expect(vi.getTimerCount()).toBe(0);
  http.restore();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const caller = () => new AbortController().signal;

/** A call's outcome as it stands now, `pending` while it waits. */
function track(call: Promise<RetractionReasons | undefined>) {
  const state: { outcome: unknown } = { outcome: 'pending' };
  call.then(
    (data) => {
      state.outcome = data ?? 'none';
    },
    (error: unknown) => {
      state.outcome = error;
    },
  );
  return state;
}

/** Let everything already due run, without moving the clock. */
const settle = () => vi.advanceTimersByTimeAsync(0);

const reasonsOf = (data: RetractionReasons | undefined) =>
  data && Object.fromEntries([...data.byRecordId].map(([id, { reasons }]) => [id, reasons]));

/** The published file with one record's reasons changed. */
const REVISED = new TextEncoder().encode(
  new TextDecoder()
    .decode(CSV)
    .replace('Error in Analyses;Error in Results and/or Conclusions;,No,,', 'Paper Mill;,No,,'),
);

/** Load the published file, then forget the request that did. */
async function loaded(): Promise<RetractionReasons> {
  http.route({ match: DATA_URL, once: true, respond: answerData() });
  const data = await service.read(caller());
  if (!data) throw new Error('The first load failed.');
  return data;
}

describe('the first call that needs a reason', () => {
  it('downloads the data, and reads every record of it', async () => {
    http.route({ match: DATA_URL, respond: answerData() });
    await settle();
    expect(http.calls).toHaveLength(0);

    const data = await service.read(caller());
    expect(reasonsOf(data)).toEqual(REASONS);
    expect(data?.readAt).toEqual(new Date(START));
    expect(http.calls).toHaveLength(1);
  });

  it('tells the host the server and its version, and nothing else', async () => {
    await loaded();
    const request = http.calls[0]?.request;
    expect(request?.url).toBe(DATA_URL);
    expect(Object.fromEntries(request?.headers ?? [])).toEqual({
      'user-agent': 'crossref-mcp-server/1.2.3',
      'accept-encoding': 'identity',
    });
  });

  it('shares its download with the calls that follow, and answers later ones from memory', async () => {
    http.route({
      match: DATA_URL,
      respond: (request) => answerAfter(2 * SECOND, answerData())(request),
    });
    const first = track(service.read(caller()));
    await vi.advanceTimersByTimeAsync(SECOND);
    const second = track(service.read(caller()));
    await vi.advanceTimersByTimeAsync(999);
    expect([first.outcome, second.outcome]).toEqual(['pending', 'pending']);
    await vi.advanceTimersByTimeAsync(1);
    expect(reasonsOf(first.outcome as RetractionReasons)).toEqual(REASONS);
    expect(second.outcome).toBe(first.outcome);

    expect(await service.read(caller())).toBe(first.outcome);
    expect(http.calls).toHaveLength(1);
  });
});

describe('a call that stops waiting', () => {
  it('ends at once when its caller cancels, and the download goes on for the rest', async () => {
    http.route({ match: DATA_URL, respond: answerAfter(3 * SECOND, answerData()) });
    const leaving = new AbortController();
    const reason = new Error('The caller hung up.');
    const gone = track(service.read(leaving.signal));
    const staying = track(service.read(caller()));
    await vi.advanceTimersByTimeAsync(SECOND);
    leaving.abort(reason);
    await settle();
    expect(gone.outcome).toBe(reason);
    expect(staying.outcome).toBe('pending');
    expect(http.calls[0]?.request.signal.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(2 * SECOND);
    expect(reasonsOf(staying.outcome as RetractionReasons)).toEqual(REASONS);
  });

  it('leaves a download that no one waits for running', async () => {
    http.route({ match: DATA_URL, respond: answerAfter(3 * SECOND, answerData()) });
    const only = new AbortController();
    const gone = track(service.read(only.signal));
    await settle();
    only.abort(new Error('The caller hung up.'));
    await vi.advanceTimersByTimeAsync(3 * SECOND);
    expect(gone.outcome).toBeInstanceOf(Error);
    expect(reasonsOf(await service.read(caller()))).toEqual(REASONS);
    expect(http.calls).toHaveLength(1);
  });

  it('starts nothing for a caller already gone', async () => {
    const reason = new Error('Gone before the call.');
    await expect(service.read(AbortSignal.abort(reason))).rejects.toBe(reason);
    expect(http.calls).toHaveLength(0);
  });

  it('gives up five seconds into the download, as does every call that joined it', async () => {
    http.route({ match: DATA_URL, respond: answerAfter(8 * SECOND, answerData()) });
    const first = track(service.read(caller()));
    await vi.advanceTimersByTimeAsync(4 * SECOND);
    const joined = track(service.read(caller()));
    await vi.advanceTimersByTimeAsync(999);
    expect([first.outcome, joined.outcome]).toEqual(['pending', 'pending']);
    await vi.advanceTimersByTimeAsync(1);
    expect([first.outcome, joined.outcome]).toEqual(['none', 'none']);

    // Six seconds in, a call is not held up at all. Node warns on stderr of a delay below zero.
    await vi.advanceTimersByTimeAsync(SECOND);
    const timer = vi.spyOn(globalThis, 'setTimeout');
    const late = track(service.read(caller()));
    await vi.advanceTimersByTimeAsync(1);
    expect(late.outcome).toBe('none');
    expect(timer.mock.calls.map(([, delay]) => delay ?? 0).filter((delay) => delay < 0)).toEqual(
      [],
    );
    timer.mockRestore();

    await vi.advanceTimersByTimeAsync(2 * SECOND);
    expect(reasonsOf(await service.read(caller()))).toEqual(REASONS);
    expect(http.calls).toHaveLength(1);
    expect(warning).not.toHaveBeenCalled();
  });
});

describe('a copy a day old', () => {
  it('answers without a request until then', async () => {
    const data = await loaded();
    await vi.advanceTimersByTimeAsync(24 * HOUR - 1);
    expect(await service.read(caller())).toBe(data);
    expect(http.calls).toHaveLength(1);
  });

  it('answers while it is checked, and is kept when the file has not changed', async () => {
    const data = await loaded();
    http.route({
      match: DATA_URL,
      respond: answerAfter(3 * SECOND, () => new Response(null, { status: 304 })),
    });
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    const during = track(service.read(caller()));
    await settle();
    expect(during.outcome).toBe(data);
    expect(http.calls[1]?.request.headers.get('if-none-match')).toBe('"v1"');

    await vi.advanceTimersByTimeAsync(3 * SECOND);
    const checked = await service.read(caller());
    expect(checked?.byRecordId).toBe(data.byRecordId);
    expect(checked?.readAt).toEqual(new Date(START + 24 * HOUR + 3 * SECOND));

    // The check counts as a reading, so the next one is a day later.
    await vi.advanceTimersByTimeAsync(24 * HOUR - 1);
    await service.read(caller());
    expect(http.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await service.read(caller());
    expect(http.calls).toHaveLength(3);
  });

  it('answers while a newer one arrives, which then replaces it', async () => {
    const data = await loaded();
    http.route({
      match: DATA_URL,
      respond: answerAfter(3 * SECOND, answerData(REVISED, { etag: '"v2"' })),
    });
    await vi.advanceTimersByTimeAsync(30 * HOUR);
    const [one, other] = await Promise.all([service.read(caller()), service.read(caller())]);
    expect([one, other]).toEqual([data, data]);
    expect(http.calls).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(3 * SECOND);
    const renewed = await service.read(caller());
    expect(reasonsOf(renewed)).toEqual({ ...REASONS, '24033': ['Paper Mill'] });
    expect(renewed?.readAt).toEqual(new Date(START + 30 * HOUR + 3 * SECOND));

    await vi.advanceTimersByTimeAsync(24 * HOUR);
    await service.read(caller());
    expect(http.calls[2]?.request.headers.get('if-none-match')).toBe('"v2"');
  });

  it('is asked for whole when it came without an ETag', async () => {
    http.route({ match: DATA_URL, respond: answerData(CSV, { etag: null }) });
    await service.read(caller());
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    await service.read(caller());
    await settle();
    expect(http.calls).toHaveLength(2);
    expect(http.calls[1]?.request.headers.has('if-none-match')).toBe(false);
  });

  it('is kept, with the date it was read, when it cannot be renewed', async () => {
    const data = await loaded();
    http.route(
      { match: DATA_URL, once: true, respond: () => new Response('down', { status: 503 }) },
      { match: DATA_URL, once: true, respond: answerData(CSV.subarray(0, 4000)) },
      { match: DATA_URL, respond: answerData(REVISED) },
    );
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    expect(await service.read(caller())).toBe(data);
    await settle();
    expect(warning).toHaveBeenCalledTimes(1);

    // Not asked for again until five minutes later, and answered with throughout.
    await vi.advanceTimersByTimeAsync(5 * MINUTE - 1);
    expect(await service.read(caller())).toBe(data);
    expect(http.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(await service.read(caller())).toBe(data);
    await settle();
    expect(http.calls).toHaveLength(3);
    // A body cut short does not replace it either.
    expect(await service.read(caller())).toBe(data);
    expect(warning).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    await service.read(caller());
    await settle();
    expect(reasonsOf(await service.read(caller()))?.['24033']).toEqual(['Paper Mill']);
  });
});

describe('a download that fails', () => {
  const lastRecord = CSV.lastIndexOf(0x0a, CSV.length - 2) + 1;

  it.each<[string, (request: Request) => Response | Promise<Response>, RegExp]>([
    [
      'the host is down',
      () => new Response('<html>down</html>', { status: 503 }),
      /The data's host answered HTTP 503\./,
    ],
    [
      'the file is gone',
      () => new Response('404', { status: 404 }),
      /The data's host answered HTTP 404\./,
    ],
    [
      'a 304 answers a request that held nothing',
      () => new Response(null, { status: 304 }),
      /The data's host answered HTTP 304\./,
    ],
    [
      'the host cannot be reached',
      () => Promise.reject(new TypeError('fetch failed', { cause: new Error('ECONNREFUSED') })),
      /ECONNREFUSED/,
    ],
    [
      'the body is a sign-in page',
      () => new Response('<!DOCTYPE html>\n<html lang="en">\n<body>Sign in</body>\n</html>\n'),
      /The CSV header lacks "Record ID", "RetractionNature", "Reason"\./,
    ],
    ['the body is empty', () => new Response(''), /The CSV body has no records\./],
    [
      'the body is a header alone',
      answerData(CSV.subarray(0, CSV.indexOf(0x0a) + 1)),
      /The CSV body has no records\./,
    ],
    ['the connection drops', answerData(CSV, { how: 'drop' }), /terminated/],
    [
      'the body is cut short',
      answerData(CSV.subarray(0, lastRecord + 200)),
      /under a header of 21\.|ends inside a quoted value\./,
    ],
  ])('leaves the call without the data when %s', async (_failure, respond, logged) => {
    http.route({ match: DATA_URL, respond });
    const call = track(service.read(caller()));
    // At once, not when its wait runs out.
    await settle();
    expect(call.outcome).toBe('none');
    expect(warning).toHaveBeenCalledTimes(1);
    expect(warning.mock.calls[0]?.[0]).toMatch(/^Retraction Watch data not read: /);
    expect(warning.mock.calls[0]?.[0]).toMatch(logged);
  });

  it('is not tried again for five minutes, however many calls come', async () => {
    http.route(
      { match: DATA_URL, once: true, respond: () => new Response('down', { status: 503 }) },
      { match: DATA_URL, respond: answerData() },
    );
    expect(await service.read(caller())).toBeUndefined();
    await vi.advanceTimersByTimeAsync(5 * MINUTE - 1);
    expect(await service.read(caller())).toBeUndefined();
    expect(http.calls).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(reasonsOf(await service.read(caller()))).toEqual(REASONS);
    expect(http.calls).toHaveLength(2);
  });

  it('stops reading a body that is not the file', async () => {
    let body: ReturnType<typeof fedBody> | undefined;
    http.route({
      match: DATA_URL,
      respond: (request) => {
        body = fedBody(request);
        body.push(new TextEncoder().encode('<!DOCTYPE html>\n'));
        return new Response(body.stream);
      },
    });
    expect(await service.read(caller())).toBeUndefined();
    expect(body?.state.cancelled).toBe(true);
  });

  it.each<[string, (request: Request) => Response | Promise<Response>]>([
    ['never answers', hang],
    ['stops partway through the body', answerData(CSV, { how: 'stall' })],
  ])('is ended after thirty seconds without a byte when the host %s', async (_stall, respond) => {
    http.route({ match: DATA_URL, respond });
    const call = track(service.read(caller()));
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    expect(call.outcome).toBe('none');
    await vi.advanceTimersByTimeAsync(25 * SECOND - 1);
    expect(warning).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(warning.mock.calls[0]?.[0]).toBe(
      'Retraction Watch data not read: No byte arrived for 30 seconds.',
    );
  });

  it('runs past thirty seconds while bytes keep coming, and no longer than five minutes', async () => {
    const bodies: Array<ReturnType<typeof fedBody>> = [];
    http.route({
      match: DATA_URL,
      respond: (request) => {
        const body = fedBody(request);
        bodies.push(body);
        return new Response(body.stream);
      },
    });
    await Promise.all([service.read(caller()), vi.advanceTimersByTimeAsync(5 * SECOND)]);
    let at = 0;
    const trickle = async () => {
      bodies.at(-1)?.push(CSV.subarray(at, ++at));
      await vi.advanceTimersByTimeAsync(29 * SECOND);
    };
    while (Date.now() + 29 * SECOND < START + 5 * MINUTE) await trickle();
    expect(warning).not.toHaveBeenCalled();
    await trickle();
    expect(warning.mock.calls[0]?.[0]).toBe(
      'Retraction Watch data not read: The download did not end within 300 seconds.',
    );
  });

  it('reads a slow body whole', async () => {
    let body: ReturnType<typeof fedBody> | undefined;
    http.route({
      match: DATA_URL,
      respond: (request) => {
        body = fedBody(request);
        return new Response(body.stream);
      },
    });
    const call = service.read(caller());
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    expect(await call).toBeUndefined();
    for (let at = 0; at < CSV.length; at += 1000) {
      body?.push(CSV.subarray(at, at + 1000));
      await vi.advanceTimersByTimeAsync(20 * SECOND);
    }
    body?.finish('end');
    await settle();
    expect(reasonsOf(await service.read(caller()))).toEqual(REASONS);
    expect(http.calls).toHaveLength(1);
  });
});

describe('closing', () => {
  it.each<[string, (request: Request) => Response | Promise<Response>]>([
    ['before the host answers', hang],
    ['partway through the body', answerData(CSV, { how: 'stall' })],
  ])('ends a download %s, and the calls waiting on it', async (_when, respond) => {
    http.route({ match: DATA_URL, respond });
    const waiting = track(service.read(caller()));
    await vi.advanceTimersByTimeAsync(SECOND);
    await service.close();
    await settle();
    expect(waiting.outcome).toBe('none');
    expect(vi.getTimerCount()).toBe(0);
    // A shutdown is no failure of the data.
    expect(warning).not.toHaveBeenCalled();
  });

  it('starts no download after it, and still answers with what is held', async () => {
    const data = await loaded();
    await service.close();
    await vi.advanceTimersByTimeAsync(48 * HOUR);
    expect(await service.read(caller())).toBe(data);
    expect(http.calls).toHaveLength(1);
  });

  it('is done at once when nothing was asked for', async () => {
    await service.close();
    expect(await service.read(caller())).toBeUndefined();
    expect(http.calls).toHaveLength(0);
  });
});
