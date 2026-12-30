/**
 * @fileoverview The HTTP client every Crossref request goes through: polite-pool User-Agent, a
 * per-attempt timeout inside one deadline per request, retry with exponential backoff, and the
 * classification of every failure onto the contract in `upstream-errors.ts`. A tool call that
 * chains several requests bounds them together, and gives a side request less time and fewer
 * retries, through a `RequestScope`.
 * @module services/crossref/crossref-client
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { type Context, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError, requestCancelled } from '@cyanheads/mcp-ts-core/errors';
import { httpErrorFromResponse, logger, withExtra, withRetry } from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from '@/config/server-config.js';
import {
  readBoundedText,
  SERVER_ERROR_BODY_LIMIT_BYTES,
  SERVER_ERROR_BODY_LIMIT_MS,
} from './bounded-text.js';
import type { CrossrefListMessage } from './types.js';
import {
  MALFORMED_RESPONSE,
  REQUEST_TIMEOUT,
  rateLimitHint,
  UPSTREAM_UNAVAILABLE,
  upstreamEntryForStatus,
  upstreamError,
} from './upstream-errors.js';
import { crossrefRejection, pageTooLarge, readRejected } from './upstream-rejections.js';

/** Resolve package version at init time — avoids hardcoding the version string. */
function readPackageVersion(): string {
  try {
    // dist/services/crossref/ → dist/ → project root
    const pkgPath = fileURLToPath(new URL('../../../package.json', import.meta.url));
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as { version: string };
    return pkg.version;
  } catch {
    return 'unknown';
  }
}

const _packageVersion = readPackageVersion();

const ObjectSchema = z.custom<object>((item) => typeof item === 'object' && item !== null);

/** The body of a single-record route. */
const RecordSchema = z.object({ message: ObjectSchema });

/** The part of a list body every list route shares: a total, and the records themselves. */
const ListSchema = z.object({
  message: z.object({ 'total-results': z.number(), items: z.array(ObjectSchema) }),
});

/** A body that opens as an HTML page, where a route answers with data. */
export const HTML_PAGE = /^\s*<(!DOCTYPE\s+html|html[\s>])/i;

/**
 * The most one Crossref request may take — every attempt, every backoff, every honored
 * `Retry-After` — raised to `CROSSREF_TIMEOUT_MS` when that is longer, so a raised timeout still
 * buys one full attempt. A tool call that chains requests bounds them together as well
 * (`CALL_DEADLINE_MS`), since two of these already come close to the 60 s an MCP client waits.
 */
const REQUEST_DEADLINE_MS = 25_000;

/**
 * The most all the Crossref requests of one tool call may take together, for a call that opens a
 * shared deadline (`CrossrefClient.openCall`), raised to `CROSSREF_TIMEOUT_MS` when that is
 * longer. It leaves 10 s of the 60 s an MCP client waits for the transport and the handler,
 * however many requests the call chains.
 */
const CALL_DEADLINE_MS = 50_000;

/** A deadline several requests share: when it falls, and the whole span it was opened with. */
export type SharedDeadline = {
  /** Epoch milliseconds. */
  readonly endsAt: number;
  readonly limitMs: number;
};

/** How a request runs beside the others of its tool call. Empty, it is a request on its own. */
export type RequestScope = {
  /** Ends the request when less is left of it than of the request's own deadline. */
  readonly deadline?: SharedDeadline | undefined;
  /**
   * A request the answer can do without (`bestEffort`), so it holds that answer up for at most one
   * `CROSSREF_TIMEOUT_MS`, every attempt and wait included. Only a 429 is retried: Crossref sends
   * one at once, and most clear within a second or two. Any other failure ends the request.
   */
  readonly sideRequest?: boolean | undefined;
  /**
   * Stops the request on behalf of the call rather than its caller: a batch another of whose
   * requests has already failed it. What the stopped request throws says nothing about Crossref,
   * and is not logged.
   */
  readonly signal?: AbortSignal | undefined;
};

/** What one request may still take across its attempts, and the error for running out of it. */
type RequestBudget = {
  readonly ms: number;
  timeout(cause?: unknown): McpError;
};

/**
 * One `CROSSREF_TIMEOUT_MS` window, combined with the caller's signal, shared by every request
 * made under it. Each Crossref attempt opens its own, inside the request deadline
 * `send` holds across its retries; a DOI's not-found lookup opens one (`openWindow`) for both
 * of its doi.org requests, so the citation request runs on what the registry request left.
 * Disposing it clears the timer.
 */
export type Deadline = Disposable & {
  /** Aborts when the window closes, the request deadline runs out, or the caller cancels. */
  readonly signal: AbortSignal;
  /** Whether the window itself closed, as opposed to the caller cancelling. */
  expired(): boolean;
  /** Whether the request deadline ran out under the window — only ever true for an attempt. */
  cut(): boolean;
  /** The error for a request `cut()` ended. */
  cutError(cause?: unknown): McpError;
  /** How long the window was opened for. */
  readonly windowMs: number;
};

/** Whether a failure is Crossref's 429. */
function isRateLimit(err: unknown): err is McpError {
  return err instanceof McpError && err.code === JsonRpcErrorCode.RateLimited;
}

/** The caller hung up on a Crossref request, before it was sent or while it ran. */
function cancelledByCaller(cause: unknown): McpError {
  return requestCancelled('Crossref request cancelled by caller.', undefined, { cause });
}

/**
 * A side request's answer, or `undefined` when Crossref gave none: any failure of the request, a
 * 429 that did not clear in time included, is absorbed, so the answer it supplements stands
 * without it. The request runs under `RequestScope.sideRequest`, which bounds it. The caller's
 * cancellation is rethrown, as is anything that is not a classified request failure. The failure
 * is already on the operator's log (`CrossrefClient.send`); the caller says in its response
 * what could not be checked.
 */
export async function bestEffort<T>(request: Promise<T>, ctx: Context): Promise<T | undefined> {
  try {
    return await request;
  } catch (err) {
    if (ctx.signal.aborted || !(err instanceof McpError)) throw err;
    return;
  }
}

export class CrossrefClient {
  readonly baseUrl: string;
  readonly timeoutMs: number;
  /** One request's whole retry ladder — see `REQUEST_DEADLINE_MS`. */
  readonly requestDeadlineMs: number;
  readonly userAgent: string;
  /**
   * Whether Crossref requests carry the operator's `mailto`. A 429's hint advises setting
   * `CROSSREF_MAILTO` only when they do not (`rateLimitHint`); the address itself never
   * reaches a hint.
   */
  readonly sendsMailto: boolean;
  /**
   * What the DOI registry is told. The `mailto` is the operator's contact, given for Crossref's
   * polite pool; doi.org is a second party with no pool to admit anyone to, so it hears the
   * server and version and nothing else.
   */
  readonly registryUserAgent = `crossref-mcp-server/${_packageVersion}`;

  constructor() {
    const cfg = getServerConfig();
    this.baseUrl = cfg.baseUrl;
    this.timeoutMs = cfg.timeoutMs;
    this.requestDeadlineMs = Math.max(REQUEST_DEADLINE_MS, cfg.timeoutMs);
    this.sendsMailto = Boolean(cfg.mailto);
    this.userAgent = this.sendsMailto
      ? `${this.registryUserAgent} (mailto:${cfg.mailto})`
      : this.registryUserAgent;
  }

  /**
   * Open the deadline the requests of one tool call share, as the call starts. Passed in each
   * request's scope, it ends whichever request is running when it falls, and one asked for after
   * that fails without being sent.
   */
  openCall(): SharedDeadline {
    const limitMs = Math.max(CALL_DEADLINE_MS, this.timeoutMs);
    return { endsAt: Date.now() + limitMs, limitMs };
  }

  /** One JSON request under `scope` — see `send`. */
  request<T>(path: string, ctx: Context, scope?: RequestScope): Promise<T> {
    return this.send(path, ctx, scope, (url, deadline) =>
      this.attempt<T>(url, this.userAgent, deadline, ctx),
    );
  }

  /**
   * Request one record. Crossref writes a field the record lacks as `null` here, where a list route
   * leaves the key out, so the `null` keys are dropped and both read as absent. A `null` deeper in
   * the record is the deposit's own (an unknown year, an amount with no currency) and stays. A body
   * that holds no record is `malformed_response`.
   */
  async requestRecord<T>(path: string, ctx: Context, scope?: RequestScope): Promise<T> {
    const envelope = await this.request<unknown>(path, ctx, scope);
    const parsed = RecordSchema.safeParse(envelope);
    if (!parsed.success) throw this.malformedBody(path, 'a record', ctx);
    const present = Object.entries(parsed.data.message).filter(([, value]) => value !== null);
    return Object.fromEntries(present) as T;
  }

  /** Request one page of a list of records. A body that holds no such list is `malformed_response`. */
  async requestList<T>(
    path: string,
    ctx: Context,
    scope?: RequestScope,
  ): Promise<CrossrefListMessage<T>['message']> {
    const envelope = await this.request<CrossrefListMessage<T>>(path, ctx, scope);
    if (!ListSchema.safeParse(envelope).success) {
      throw this.malformedBody(path, 'a list of records', ctx);
    }
    return envelope.message;
  }

  /** The failure for a 200 whose JSON is not `expected`, logged with the URL that answered. */
  private malformedBody(path: string, expected: string, ctx: Context): McpError {
    logger.warning(
      'Crossref request failed',
      withExtra(ctx, {
        url: `${this.baseUrl}${path}`,
        cause: `The body is not ${expected}.`,
      }),
    );
    return upstreamError(
      MALFORMED_RESPONSE,
      `Crossref returned HTTP 200 with a body that is not ${expected}.`,
    );
  }

  /**
   * Retry boundary for a Crossref call. The default transient predicate is left in
   * place deliberately — the fix for "retries burned on a failure that can never
   * succeed" belongs one layer down, in `attempt`, which returns every failure as an
   * `McpError` so the predicate classifies by error code. A custom predicate would only
   * re-sort the same unclassified exceptions by shape at the wrong layer. A side request
   * narrows it by that code, to a 429 alone. `attempt` is the caller's own because a citation
   * is not JSON; it reaches Crossref through the window it is handed.
   *
   * Retry *cost* is bounded here, by one deadline across every attempt, backoff, and honored
   * `Retry-After` (`requestDeadlineMs`). The retry count and the per-attempt window alone let
   * one call outlast the 60 s an MCP client waits — three honored 30 s waits, or slow 5xx
   * answers each landing near the window — so the client gave up before any answer or error
   * arrived. Each attempt carries the deadline's signal, so none outlives what is left, and an
   * attempt that would start with 1 ms or less left sends nothing. When the deadline runs out,
   * the caller hears the 429 the last completed attempt returned, if it was one — the wait it
   * names is still the caller's next move — and otherwise the failure the deadline left no
   * room to retry, or `request_timeout` naming the deadline when it cut an attempt short.
   * `withRetry`'s own `retry_deadline_exceeded` stops here, so no tool declares it.
   *
   * It is also where the request URL is recorded, which is why the whole retried call is
   * wrapped rather than returned straight through. The URL is both the field a Crossref
   * failure cannot be debugged without and the field that must not reach the caller:
   * `error.data` is forwarded as `structuredContent.error.data`, and `CROSSREF_BASE_URL`
   * is operator-configurable, so a deployment pointed at a private mirror would hand that
   * hostname — plus every query string this server builds — to every caller on every
   * failure. `ctx.log` is no refuge either, being dual-sink: a line written there ships to
   * the client as `notifications/message`. Only the Pino-only `logger` keeps the URL where
   * an operator can read it and a caller cannot.
   *
   * One line per failed call, after the retries rather than inside them, and none at all
   * for a caller cancellation — the caller hung up, which is nobody's upstream fault. A
   * cancellation during a backoff arrives as the caller's raw abort reason, so it is turned
   * into the same `RequestCancelled` one during an attempt raises. A caller already gone when the
   * request is asked for hears it too, with nothing sent.
   *
   * `scope` narrows the deadline to what is left of the tool call's, holds a side request to its
   * own bounds, or stops the request with its batch — see `RequestScope`.
   */
  async send<T>(
    path: string,
    ctx: Context,
    scope: RequestScope = {},
    attempt: (url: string, deadline: Deadline) => Promise<T>,
  ): Promise<T> {
    if (ctx.signal.aborted) throw cancelledByCaller(ctx.signal.reason);
    const url = `${this.baseUrl}${path}`;
    const budget = this.requestBudget(scope);
    /**
     * The 429 the last completed attempt answered with. An attempt the deadline cut tells
     * nothing new about the upstream and leaves it as it was; any other outcome replaces it.
     */
    let rateLimit: McpError | undefined;
    try {
      return await withRetry(
        async ({ signal, remainingMs }) => {
          if (remainingMs <= 1) {
            // No request can be sent and answered in what is left — let the deadline close.
            if (!signal.aborted) {
              await new Promise<void>((resolve) =>
                signal.addEventListener('abort', () => resolve(), { once: true }),
              );
            }
            throw budget.timeout();
          }
          using deadline = this.openDeadline(ctx, signal, this.timeoutMs, budget);
          try {
            return await attempt(url, deadline);
          } catch (err) {
            if (!deadline.cut()) rateLimit = isRateLimit(err) ? err : undefined;
            throw err;
          }
        },
        {
          // Caller-visible: an exhausted error carries it as `data.operation`.
          operation: 'Crossref request',
          baseDelayMs: 1_000,
          signal: scope.signal ? AbortSignal.any([ctx.signal, scope.signal]) : ctx.signal,
          deadlineMs: budget.ms,
          ...(scope.sideRequest && { isTransient: isRateLimit }),
        },
      );
    } catch (err) {
      if (ctx.signal.aborted) {
        throw err instanceof McpError && err.code === JsonRpcErrorCode.RequestCancelled
          ? err
          : cancelledByCaller(err);
      }
      if (scope.signal?.aborted) throw err;
      let failure = err;
      if (err instanceof McpError && err.data?.reason === 'retry_deadline_exceeded') {
        failure =
          rateLimit ?? (err.cause instanceof McpError ? err.cause : budget.timeout(err.cause));
      }
      logger.warning('Crossref request failed', withExtra(ctx, { url, cause: causeOf(failure) }));
      throw failure;
    }
  }

  /**
   * One attempt at a Crossref request. Every failure leaves here as an `McpError` with a
   * classified code and a recovery hint. `withRetry`'s default predicate treats any
   * non-`McpError` throw as transient and the framework's classifier reads the outer
   * error's constructor name, so an unwrapped throw is wrong twice over: a `SyntaxError`
   * from `JSON.parse` is retried to exhaustion and then surfaces as a caller
   * `ValidationError`, and a `TypeError` from `fetch` surfaces as an `InternalError`
   * — an upstream outage reported as a bug in this server.
   *
   * `userAgent` is passed rather than read off the instance because the requests that leave
   * Crossref must not carry the polite-pool `mailto` — see `registryUserAgent`. The window is
   * passed in for the same kind of reason: the registry lookup shares its window with the
   * citation request after it, while every Crossref attempt gets one of its own.
   */
  async attempt<T>(url: string, userAgent: string, deadline: Deadline, ctx: Context): Promise<T> {
    let response: Response;
    try {
      response = await fetch(url, {
        signal: deadline.signal,
        headers: { 'User-Agent': userAgent },
      });
    } catch (err) {
      throw this.transportError(err, deadline, ctx);
    }

    if (!response.ok) throw await this.responseError(response);

    let text: string;
    try {
      // The window still covers the body read — a stalled stream is a timeout too.
      text = await response.text();
    } catch (err) {
      throw this.transportError(err, deadline, ctx);
    }

    if (HTML_PAGE.test(text)) {
      throw upstreamError(
        UPSTREAM_UNAVAILABLE,
        'Crossref returned HTML instead of JSON — likely rate-limited or under maintenance.',
      );
    }

    // A 200 with nothing in it is a truncated or dropped response, not a corrupt
    // serialization: retrying can succeed, and `malformed_response`'s advice to ask
    // for a smaller record has nothing to act on. Tested with a scan rather than
    // `trim()`, which copies the whole body on every successful request to answer.
    if (!/\S/.test(text)) {
      throw upstreamError(UPSTREAM_UNAVAILABLE, 'Crossref returned HTTP 200 with an empty body.');
    }

    try {
      return JSON.parse(text) as T;
    } catch (err) {
      throw upstreamError(
        MALFORMED_RESPONSE,
        'Crossref returned HTTP 200 with a body that is not valid JSON.',
        { cause: err },
      );
    }
  }

  /** A request's own deadline, or what is left of the call's when that is less. */
  private requestBudget({ deadline, sideRequest }: RequestScope): RequestBudget {
    const ownMs = sideRequest ? this.timeoutMs : this.requestDeadlineMs;
    const left = deadline ? deadline.endsAt - Date.now() : Number.POSITIVE_INFINITY;
    if (deadline === undefined || left >= ownMs) {
      return {
        ms: ownMs,
        timeout: (cause) => this.requestTimeout(ownMs, 'request deadline', cause),
      };
    }
    return {
      ms: Math.max(left, 0),
      timeout: (cause) => this.sharedTimeout(deadline, cause),
    };
  }

  /** The deadline the requests of a call share ran out on one of them, sent or not. */
  sharedTimeout(deadline: SharedDeadline, cause?: unknown): McpError {
    return this.requestTimeout(deadline.limitMs, "deadline this call's requests share", cause);
  }

  /** Crossref had not answered when a deadline ran out: an attempt cut short, or none sent. */
  requestTimeout(limitMs: number, name: string, cause?: unknown): McpError {
    return upstreamError(
      REQUEST_TIMEOUT,
      `Crossref did not answer within the ${limitMs}ms ${name}.`,
      { data: { deadlineMs: limitMs }, cause },
    );
  }

  /**
   * A window of its own under the caller's signal, for requests made outside `request()`: one
   * `CROSSREF_TIMEOUT_MS`, or what is left of the call's deadline when that is less.
   */
  openWindow(ctx: Context, { deadline }: RequestScope = {}): Deadline {
    const left = deadline ? deadline.endsAt - Date.now() : Number.POSITIVE_INFINITY;
    return this.openDeadline(ctx, ctx.signal, Math.max(Math.min(this.timeoutMs, left), 0), {
      // Never read: the caller's signal is the only one over this window.
      timeout: (cause) => this.requestTimeout(this.timeoutMs, 'request window', cause),
    });
  }

  /** Open one timeout window, for the requests that are to share it — see `Deadline`. */
  private openDeadline(
    ctx: Context,
    requestSignal: AbortSignal,
    windowMs: number,
    budget: Pick<RequestBudget, 'timeout'>,
  ): Deadline {
    /**
     * An `AbortController` aborted with a `TimeoutError` DOMException rather than
     * `AbortSignal.timeout()`: the reason is then recognizable by identity in `expired`,
     * instead of by matching "timed out" in a message the runtime owns.
     */
    const timeout = new AbortController();
    const timeoutReason = new DOMException(
      `Crossref request timed out after ${windowMs}ms.`,
      'TimeoutError',
    );
    const timer = setTimeout(() => timeout.abort(timeoutReason), windowMs);
    return {
      signal: AbortSignal.any([requestSignal, timeout.signal]),
      windowMs,
      expired: () => timeout.signal.reason === timeoutReason,
      cut: () => requestSignal.aborted && !ctx.signal.aborted,
      cutError: (cause) => budget.timeout(cause),
      [Symbol.dispose]: () => clearTimeout(timer),
    };
  }

  /**
   * Classify a raw transport rejection. Which clock ended the request is decided by which
   * signal fired, not by the rejection value: `fetch` rejects with the abort *reason*, which
   * may be any value. The network path rejects with a `TypeError` whose message ("fetch
   * failed") says nothing — the real reason sits on `.cause`, which the framework's
   * classifier never reads.
   */
  transportError(err: unknown, deadline: Deadline, ctx: Context): unknown {
    // Checked before the window: the request deadline, not this attempt, ran out of time.
    if (deadline.cut()) return deadline.cutError(err);
    if (deadline.expired()) {
      /**
       * Opted out of retry at the throw site rather than on the contract entry. A window
       * expiry is the one transient failure whose cost is set by this server's own clock
       * instead of by how fast the upstream answers: each retry spends another full
       * `CROSSREF_TIMEOUT_MS`, so at the default the ladder would run on to the request
       * deadline before the caller read the recovery hint, against an upstream that has just
       * failed to answer in that time. 408 and 504 keep the full budget: they carry the same
       * reason but arrive at upstream speed, so retrying one costs nothing near the window.
       * The quantity that decides is which clock bounded the failure, not the code.
       */
      return upstreamError(
        REQUEST_TIMEOUT,
        `Crossref did not respond within ${deadline.windowMs}ms.`,
        {
          data: { timeoutMs: deadline.windowMs },
          retryable: false,
          cause: err,
        },
      );
    }
    // Caller cancellation, not an upstream failure — withRetry exits on an aborted signal.
    if (ctx.signal.aborted) return cancelledByCaller(err);
    return upstreamError(UPSTREAM_UNAVAILABLE, `Crossref could not be reached: ${causeOf(err)}`, {
      cause: err,
    });
  }

  /**
   * Convert a non-2xx response into a classified error carrying recovery.
   *
   * Crossref rejecting the request is the caller's to fix, and becomes a declared rejection
   * reason keyed on Crossref's own `type`: every 400, and the one 404 that is a rejection
   * rather than a missing record — a `cursor-invalid` body. Any other 404 passes through as
   * `httpErrorFromResponse` classified it, for the tool handlers to turn into their own typed
   * not-found reasons; the upstream statuses are re-classified onto the upstream contract.
   *
   * One 5xx is classified by its body: a 500 naming `ContentTooLongException` is Crossref
   * refusing a page too large to assemble (`pageTooLarge`), which no retry can change. The body
   * is read only to classify it, best effort, under `SERVER_ERROR_BODY_LIMIT_BYTES` and
   * `SERVER_ERROR_BODY_LIMIT_MS`; a body that does not arrive whole within them, or names anything
   * else, leaves the 500 as `upstream_unavailable`, retried like any 500.
   */
  private async responseError(response: Response): Promise<McpError> {
    if (response.status === 400) return crossrefRejection(await readRejected(response));
    if (response.status === 404) {
      const rejected = await readRejected(response);
      if (rejected?.some((entry) => entry.type === 'cursor-invalid')) {
        return crossrefRejection(rejected);
      }
    }
    if (response.status === 500) {
      const body = await readBoundedText(
        response,
        SERVER_ERROR_BODY_LIMIT_BYTES,
        SERVER_ERROR_BODY_LIMIT_MS,
      );
      const tooLarge = body === undefined ? undefined : pageTooLarge(body);
      if (tooLarge) return tooLarge;
    }

    return this.classifyUpstreamStatus(response);
  }

  /**
   * Map a non-2xx Crossref response whose status was not already handled as a structured
   * rejection onto the upstream contract.
   *
   * Neither the URL nor the body reaches `error.data`, which is forwarded to the caller.
   * `includeUrl` is left at its default, which keeps `response.url` out, since this server's
   * base URL is operator-set. `captureBody` is turned off: a
   * Crossref 5xx body is a Java exception with a stack excerpt, which tells the caller
   * nothing to do, and the status and message already say what failed. A 500 or 406 body may
   * already have been read before this runs; with `captureBody` off the status, status text, and
   * `Retry-After` are all this reads. `request()` and the citation batch log the URL on the sink
   * an operator reads.
   */
  async classifyUpstreamStatus(response: Response): Promise<McpError> {
    const retryAfter = response.headers.get('retry-after');
    const error = await httpErrorFromResponse(response, {
      service: 'Crossref',
      captureBody: false,
    });
    const entry = upstreamEntryForStatus(response.status);
    if (!entry) return error;

    return upstreamError(entry, error.message, {
      data: error.data,
      /**
       * The one 429 throw site: the deadline's report of a 429 and the citation batch both
       * rethrow this error, hint included. The concrete wait is only reachable from content[]
       * through the hint — error.data.retryAfter never reaches a content-only client.
       */
      hint:
        entry.code === JsonRpcErrorCode.RateLimited
          ? rateLimitHint(retryAfter, this.sendsMailto)
          : undefined,
    });
  }
}

/**
 * The most specific message available for a transport rejection. `fetch` wraps the real
 * failure — ECONNRESET, ENOTFOUND — in a `TypeError` whose own message is the useless
 * "fetch failed", so the cause is what a caller can act on.
 */
export function causeOf(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  return err.cause instanceof Error ? err.cause.message : err.message;
}
