/**
 * @fileoverview Error contract for Crossref transport and upstream failures, for Crossref's
 * rejections of caller input, and for a works page too large for Crossref to assemble, plus the
 * factory that throws against it. `CrossrefService` is shared by every tool, so the reasons it
 * can raise are declared once here, spread into each tool's `errors[]`, and used as the wire
 * recovery hint at the throw site — one table, so a tool's declared contract and the hint its
 * caller receives cannot drift apart.
 * @module services/crossref/upstream-errors
 */

import type { ErrorContract } from '@cyanheads/mcp-ts-core/errors';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';

/**
 * HTTP 429 that the retry budget could not clear — the retries were spent; the upstream asked
 * for a wait longer than the budget, or than what was left of the request deadline, and
 * `withRetry` failed fast; or the deadline ran out on the attempt after it.
 *
 * Every 429 carries the hint {@link rateLimitHint} builds at the throw site. This `recovery` is
 * its text when the 429 carried no `Retry-After` header, so it names no interval and no
 * `retryAfter` field — neither exists in this case. It stays a literal independent of
 * configuration: the polite-pool sentence the hint adds when the server sends no `mailto` is
 * the throw site's to add, since the entry is evaluated at import, before the config is read.
 */
export const RATE_LIMITED = {
  reason: 'rate_limited',
  code: JsonRpcErrorCode.RateLimited,
  thrownBy: 'service',
  when: 'Crossref answered HTTP 429 and the limit did not clear inside the retry budget, or answered it to the single-attempt published-version lookup on a preprint.',
  recovery:
    'Crossref named no wait interval, so back off at least a minute before reissuing the same call, and lower the request rate.',
} as const satisfies ErrorContract;

/**
 * Crossref unreachable or failing: a network-level error, a 5xx other than the 500 that is
 * `page_too_large`, or an HTML error page served in place of JSON. One reason rather than
 * three, because the caller's move is the same for all of them — the request was fine, the
 * upstream was not.
 */
export const UPSTREAM_UNAVAILABLE = {
  reason: 'upstream_unavailable',
  code: JsonRpcErrorCode.ServiceUnavailable,
  thrownBy: 'service',
  when: 'Crossref was unreachable, returned a 5xx status, or served an HTML error page instead of JSON.',
  recovery:
    'The request was accepted as well-formed and Crossref failed to serve it — retry the same call in a minute rather than rewriting the query, and check https://status.crossref.org if it keeps failing.',
} as const satisfies ErrorContract;

/**
 * HTTP 200 whose body is non-empty and not JSON, or whose facet counts are not in the shape
 * Crossref documents. `retryable: false` because the body read completed and produced
 * content — a stream that died mid-transfer rejects in `Response.text()`, and an empty body
 * is caught before the parser; both classify as unavailable instead. So reaching the parser
 * with bytes that will not parse, or a facets block that will not read, means the upstream
 * serialized something broken and an identical GET will serialize it again.
 */
export const MALFORMED_RESPONSE = {
  reason: 'malformed_response',
  code: JsonRpcErrorCode.SerializationError,
  thrownBy: 'service',
  retryable: false,
  when: 'Crossref returned HTTP 200 with a body that is not valid JSON, or with facet counts in a shape this server does not read.',
  recovery:
    'Do not repeat the call unchanged — the same request returns the same body. Request less (fewer rows, a narrower select, or no facets) so a different response is served, or report the query that reproduces it.',
} as const satisfies ErrorContract;

/**
 * An attempt exceeded `CROSSREF_TIMEOUT_MS`, the request ran out of the deadline that bounds
 * all its retries (25 s, or `CROSSREF_TIMEOUT_MS` when that is longer), or Crossref answered
 * 408/504.
 *
 * The entry stays retryable because 408 and 504 arrive at whatever speed the upstream answers,
 * so retrying one costs about what any other transient status costs. The window-expiry throw
 * site is the exception and opts itself out — see `transportError` in `crossref-service.ts`.
 * The request deadline is final by construction: nothing retries past it.
 */
export const REQUEST_TIMEOUT = {
  reason: 'request_timeout',
  code: JsonRpcErrorCode.Timeout,
  thrownBy: 'service',
  when: 'Crossref did not respond within CROSSREF_TIMEOUT_MS, did not answer before the 25 s request deadline (CROSSREF_TIMEOUT_MS when longer) that bounds every retry, or answered HTTP 408/504.',
  recovery:
    'Ask for less work per call — lower rows, drop select fields, or split a broad query — or raise CROSSREF_TIMEOUT_MS on the server, then retry.',
} as const satisfies ErrorContract;

/**
 * Spread into every tool's `errors[]`. Each tool reaches Crossref through the shared
 * service, so each can raise all four; a contract listing only the tool's own
 * input-shape failures under-reports what a caller has to handle.
 *
 * Every entry carries `thrownBy: 'service'`, which is simply where these are raised — no
 * handler names one in a `ctx.fail`, because the service throws them before any handler
 * sees a result. The marker is read by `error-contract-unthrown`, which scans a handler
 * body for the literal throw; without it the rule reports all four against all seven tools.
 * It is lint-only metadata: each entry stays advertised, typed, and thrown exactly as it
 * was, and stays in the `ctx.fail` / `ctx.recoveryFor` reason union.
 */
export const UPSTREAM_ERROR_CONTRACT = [
  RATE_LIMITED,
  UPSTREAM_UNAVAILABLE,
  MALFORMED_RESPONSE,
  REQUEST_TIMEOUT,
] as const;

/**
 * Crossref refused a filter key it does not recognize (`filter-not-available`). The hyphenated
 * form of an underscored key is suggested only when Crossref lists it as valid for the route —
 * `is_open_access` hyphenates to a key that does not exist either, which is why the recovery
 * names an open-access route that does. That route is `license.url` rather than
 * `directory:DOAJ`: Crossref accepts the directory filter and then answers every request that
 * carries it with HTTP 500, so pointing a caller there hands them an outage.
 */
export const UNKNOWN_FILTER = {
  reason: 'unknown_filter',
  code: JsonRpcErrorCode.ValidationError,
  thrownBy: 'service',
  when: 'Crossref rejected a filter key it does not recognize (filter-not-available).',
  recovery:
    "Use Crossref's hyphenated filter keys — has-abstract, from-pub-date, has-full-text, has-references — taking the key the error message suggests when it names one. Crossref has no open-access flag; for openly licensed content filter on license.url with a Creative Commons license URL, e.g. http://creativecommons.org/licenses/by/4.0/.",
} as const satisfies ErrorContract;

/**
 * Crossref refuses to walk a publication-date sort by cursor
 * (`sort-criteria-incompatible-with-cursor`). Mapped from the rejection rather than guarded
 * ahead of the call: the refused set is Crossref's to define and has changed before.
 */
export const SORT_CURSOR_CONFLICT = {
  reason: 'sort_cursor_conflict',
  code: JsonRpcErrorCode.ValidationError,
  thrownBy: 'service',
  when: 'A publication-date sort (published, published-print, published-online) was combined with cursor paging, which Crossref refuses.',
  recovery:
    'Drop sort, or switch to one Crossref walks by cursor — created, deposited, indexed, updated, score, is-referenced-by-count, or references-count — or page with offset instead of cursor to keep the publication-date sort.',
} as const satisfies ErrorContract;

/**
 * Crossref did not recognize a cursor token. It answers HTTP 404 with a `cursor-invalid`
 * entry, and the service reads that body before a 404 is left to the handlers as a not-found:
 * the token is malformed caller input, not a missing record.
 */
export const INVALID_CURSOR = {
  reason: 'invalid_cursor',
  code: JsonRpcErrorCode.ValidationError,
  thrownBy: 'service',
  when: 'Crossref did not recognize the cursor token (HTTP 404 cursor-invalid).',
  recovery:
    'Restart the walk by passing "*" as cursor (works_cursor on the journal and funder works lists), then chain only the continuation token each response returns (nextCursor, or nextWorksCursor on those lists), passed back unmodified.',
} as const satisfies ErrorContract;

/**
 * Every other Crossref rejection of a request parameter — a filter value of the wrong type or
 * form (`type-not-valid`, `boolean-not-valid`, `date-not-valid`, …) — plus a 400 whose body does
 * not parse, and the `issn` filter values the service refuses before the request.
 */
export const INVALID_PARAMETER = {
  reason: 'invalid_parameter',
  code: JsonRpcErrorCode.ValidationError,
  thrownBy: 'service',
  when: 'Crossref rejected a parameter value (a filter value of the wrong type or form), or answered HTTP 400 with a body that did not parse.',
  recovery:
    'Correct the value the error message names to the form it states — a type from the listed values, true or false for a has- flag, a yyyy-mm-dd date — then reissue the call.',
} as const satisfies ErrorContract;

/**
 * Crossref could not assemble a works page: it answers HTTP 500 with a body naming
 * `ContentTooLongException` when the page's content passes its buffer limit. Classified on that
 * body in `CrossrefService.responseError`, which puts the two sizes Crossref's message gives in
 * the error's message; every other 500 stays `upstream_unavailable`.
 *
 * A `ValidationError` with `retryable: false` rather than an upstream reason, because the refusal
 * is deterministic — the same request is refused on every send — so the narrowing is
 * the caller's next move, not a retry. The recovery names a ratio rather than a row count: the
 * sizes Crossref reports are not proportional to `rows` (on one filter their ratio said 194 of 200
 * rows fit, and 190 was refused three times while 180 was served), so neither they nor the
 * request predict the row count that fits. Half the rows was served on every page measured, but
 * a filter matching fewer works than `rows` can leave a halved page almost unchanged, hence the
 * second halving; leaving out `author` served every page measured at the cap. It is declared on
 * `crossref_search_works` alone, since the journal and funder works lists select no author lists,
 * and outside `UPSTREAM_ERROR_CONTRACT`, since lowering `rows` means nothing on the single-record
 * tools.
 */
export const PAGE_TOO_LARGE = {
  reason: 'page_too_large',
  code: JsonRpcErrorCode.ValidationError,
  thrownBy: 'service',
  retryable: false,
  when: 'Crossref answered HTTP 500 naming ContentTooLongException: the page was too large for it to assemble, which a page under either rows cap can be when its works carry long author lists.',
  recovery:
    'Halve rows, and halve again if that page is refused too, or pass fields without author — an omitted fields selects author, and author lists are what fill a page this large. Trimming rows by a few can be refused again, and reissuing the same call always is.',
} as const satisfies ErrorContract;

/**
 * Crossref rejected the CSL style ID requested on `/works/{doi}/transform`: it answers HTTP 406
 * with `content-type: text/x-bibliography` and a JSON body naming `style-not-found`. Classified
 * in `CrossrefService` without retrying, and aborts the whole citation batch because the style
 * applies to every DOI in the call. Every recovery style listed below was verified live against
 * `/works/{doi}/transform` (`vancouver` and `chicago-note-bibliography` are rejected by Crossref).
 */
export const STYLE_NOT_FOUND = {
  reason: 'style_not_found',
  code: JsonRpcErrorCode.ValidationError,
  thrownBy: 'service',
  retryable: false,
  when: 'Crossref rejected the requested CSL style ID on /works/{doi}/transform with HTTP 406 (style-not-found).',
  recovery:
    'Use a supported Crossref CSL style ID such as apa, ieee, chicago-author-date, elsevier-vancouver, nature, or modern-language-association, or omit style to default to apa.',
} as const satisfies ErrorContract;

/**
 * Values an entry's `recovery` quotes for the caller to send back as written. Whenever
 * `upstreamError` puts that recovery on the wire, it declares them as the error's `literals`,
 * so `content[]` renders each as a code span — escaped, the `*` that restarts a cursor walk
 * reads `\*`, which is no cursor Crossref accepts.
 */
const RECOVERY_LITERALS = new Map<ErrorContract, readonly string[]>([[INVALID_CURSOR, ['*']]]);

/**
 * Build an `McpError` against a contract entry, mirroring what `ctx.fail` does inside a
 * handler, with the entry's `recovery` set on the error itself. The framework fills a
 * declared hint onto a failure that carries none, but it resolves the reason against the
 * calling tool's `errors[]` — and the service throws from outside any one tool's contract,
 * so a reason the calling tool has not declared would reach the wire with no hint at all.
 *
 * `hint` overrides the contract's static `recovery` text when the throw site has
 * specifics worth carrying (the concrete `Retry-After` value, for instance). The
 * override lands on `data.recovery.hint`, which is the only surface a content-only
 * client sees — `error.data` itself never reaches it.
 *
 * `retryable` overrides the entry's own value for a throw site whose retry cost differs
 * from the rest of the reason. `withRetry`'s default predicate reads `data.retryable`,
 * so a `false` here fails the call on its first attempt.
 *
 * `literals` names the values the message quotes for the caller to send back verbatim, such
 * as a suggested filter key; those the entry's own recovery quotes are added whenever it is
 * the hint (`RECOVERY_LITERALS`). Only the rendering of `content[]` reads them.
 */
export function upstreamError(
  entry: ErrorContract,
  message: string,
  options: {
    data?: Record<string, unknown> | undefined;
    hint?: string | undefined;
    retryable?: boolean | undefined;
    literals?: readonly string[] | undefined;
    cause?: unknown;
  } = {},
): McpError {
  const { data, hint, retryable, literals = [], cause } = options;
  const effectiveRetryable = retryable ?? entry.retryable;
  const declared = [
    ...literals,
    ...(hint === undefined ? (RECOVERY_LITERALS.get(entry) ?? []) : []),
  ];
  return new McpError(
    entry.code,
    message,
    {
      ...data,
      ...(effectiveRetryable !== undefined && { retryable: effectiveRetryable }),
      reason: entry.reason,
      recovery: { hint: hint ?? entry.recovery },
    },
    {
      ...(cause !== undefined && { cause }),
      ...(declared.length > 0 && { literals: declared }),
    },
  );
}

/**
 * The contract entry an HTTP status maps to, or `undefined` when the status is the
 * caller's to act on rather than the upstream's. 404 and 400 are deliberately absent:
 * a 400 is Crossref rejecting the request, which `CrossrefService` maps onto the rejection
 * reasons above from Crossref's own `type`; a 404 is either the same kind of rejection
 * (`cursor-invalid`, read from the body) or a missing record the tool handlers turn into their
 * own typed reasons (`doi_not_found`, `issn_not_found`). Re-classifying either here would bury
 * those.
 */
export function upstreamEntryForStatus(status: number): ErrorContract | undefined {
  if (status === 429) return RATE_LIMITED;
  if (status === 408 || status === 504) return REQUEST_TIMEOUT;
  if (status >= 500) return UPSTREAM_UNAVAILABLE;
  return;
}

/**
 * The recovery a 429 carries: the upstream's own `Retry-After` when it sent one, else
 * `RATE_LIMITED.recovery`, then the polite-pool sentence only when `sendsMailto` is false. The
 * header value is quoted rather than described in seconds because RFC 9110 allows both
 * delta-seconds and an HTTP-date, and only the raw value is correct for both. The polite-pool
 * sentence is conditional because it is true only of a server sending no `mailto` — with one
 * set, the 429 came from the polite pool already, and advice to set it would read as a fault
 * in the server's configuration.
 */
export function rateLimitHint(retryAfter: string | null, sendsMailto: boolean): string {
  const wait = retryAfter
    ? `Crossref returned Retry-After: ${retryAfter} — wait that long before reissuing the same call.`
    : RATE_LIMITED.recovery;
  return sendsMailto
    ? wait
    : `${wait} Setting CROSSREF_MAILTO on the server moves requests into the polite pool, which has higher limits.`;
}
