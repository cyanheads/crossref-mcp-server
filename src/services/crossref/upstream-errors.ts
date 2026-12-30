/**
 * @fileoverview Error contract for Crossref transport and upstream failures, for Crossref's
 * rejections of caller input, and for a works page or a request too large for Crossref, plus the
 * factory that throws against it. `CrossrefService` is shared by every tool, so the reasons it
 * can raise are declared once here, spread into each tool's `errors[]`, and used as the wire
 * recovery hint at the throw site — one table, so a tool's declared contract and the hint its
 * caller receives cannot drift apart.
 *
 * Each `when` is listed in the output schema of every tool declaring the entry, so it loads into
 * every client session. It says what failed in the caller's terms; the status, the Crossref error
 * name, and the timing behind it belong in the comment above the entry.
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
  when: 'Crossref limited the rate of requests, and the limit did not clear in time to answer.',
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
  when: 'Crossref could not be reached, or failed to serve the request.',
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
  when: 'Crossref answered with a body that is not valid JSON, or in a shape this server does not read.',
  recovery:
    'Do not repeat the call unchanged — the same request returns the same body. Request less (fewer rows, fewer fields, or no facets) so a different response is served, or report the query that reproduces it.',
} as const satisfies ErrorContract;

/**
 * An attempt exceeded `CROSSREF_TIMEOUT_MS`; the request ran out of the deadline that bounds
 * all its retries (25 s, or `CROSSREF_TIMEOUT_MS` when that is longer); the requests of one tool
 * call ran out of the deadline they share (50 s, raised the same way); or Crossref answered
 * 408/504.
 *
 * The entry stays retryable because 408 and 504 arrive at whatever speed the upstream answers,
 * so retrying one costs about what any other transient status costs. The window-expiry throw
 * site is the exception and opts itself out — see `transportError` in `crossref-client.ts`.
 * Both deadlines are final by construction: nothing retries past either.
 */
export const REQUEST_TIMEOUT = {
  reason: 'request_timeout',
  code: JsonRpcErrorCode.Timeout,
  thrownBy: 'service',
  when: 'Crossref did not answer in time, or a call that needs several lookups ran out of time before the last one answered.',
  recovery:
    'On a search, ask for less per call: lower rows, name fewer fields, or narrow the query. A lookup of one record has nothing to lower, so send it again in a minute.',
} as const satisfies ErrorContract;

/**
 * Spread into every tool's `errors[]`. Each tool reaches Crossref through the shared
 * service, so each can raise all four; a contract listing only the tool's own
 * input-shape failures under-reports what a caller has to handle.
 *
 * Every entry carries `thrownBy: 'service'`, which is simply where these are raised — no
 * handler names one in a `ctx.fail`, because the service throws them before any handler
 * sees a result. The marker is read by `error-contract-unthrown`, which scans a handler
 * body for the literal throw; without it the rule reports all four against every tool.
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
  when: 'Crossref does not recognize a filter key.',
  recovery: `Use Crossref's hyphenated filter keys — has-abstract, from-pub-date, has-full-text, has-references — taking the key the error message suggests when it names one. Crossref has no open-access flag; for openly licensed content filter on license.url with a Creative Commons license URL. It matches a URL exactly as the publisher deposited it, https or http, with or without the final slash, so repeat the key for each spelling: {"license.url":"https://creativecommons.org/licenses/by/4.0/,license.url:http://creativecommons.org/licenses/by/4.0/"}.`,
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
  when: 'Crossref did not recognize the cursor token.',
  recovery:
    'Restart the walk by passing "*" as cursor (works_cursor on the journal and funder works lists), then chain only the continuation token each response returns (nextCursor, or nextWorksCursor on those lists), passed back unmodified.',
} as const satisfies ErrorContract;

/**
 * Every other Crossref rejection of a request parameter — a filter value of the wrong type or
 * form (`type-not-valid`, `boolean-not-valid`, `date-not-valid`, …) — plus a 400 whose body does
 * not parse, and what this server refuses before the request: an `issn` filter value Crossref
 * cannot read, and a journal or funder `query` with no letter or digit, which Crossref would
 * answer with its whole index.
 */
export const INVALID_PARAMETER = {
  reason: 'invalid_parameter',
  code: JsonRpcErrorCode.ValidationError,
  thrownBy: 'service',
  when: 'A value was refused: a filter value of the wrong type or form, or a journal, funder, or publisher query with no letter or digit. Also when Crossref refused the request without a readable reason.',
  recovery:
    'Correct the value the error message names to the form it states — a type from the listed values, true or false for a has- flag, a yyyy-mm-dd date — then reissue the call.',
} as const satisfies ErrorContract;

/**
 * The recovery when Crossref refuses a request whose filter holds a comma inside a value. Crossref
 * splits a filter on commas with no escape, so it answers for the piece left behind — a malformed
 * pair, or an unknown key when a colon follows — and neither `INVALID_PARAMETER`'s recovery nor
 * `UNKNOWN_FILTER`'s names the comma. `withCommaRecovery` puts it on the rejection, whose reason
 * and message stay what Crossref's answer makes them.
 */
export const COMMA_IN_FILTER_RECOVERY =
  'A comma ends a filter value and starts the next filter, so no value can contain one. For a journal whose title has a comma, filter on issn or pass queryContainerTitle instead. To match either of two values, repeat the key right after the comma: {"type":"journal-article,type:book"}.';

/**
 * Crossref's web server refused the request for its length: 414 for the request line alone, 431
 * for the line and headers together, so the limit moves with the length of the headers. `/works`
 * serves a path and query of 8,000 characters and refuses 8,075.
 *
 * Declared on the three search tools and crossref_get_member, whose queries, filters, and cursors
 * have no length limit of their own, and outside `UPSTREAM_ERROR_CONTRACT`: only a DOI no publisher registered is long
 * enough to draw it from the others. Not checked ahead of the request, since the limit is
 * Crossref's to move. `retryable: false`: the same request is refused on every send.
 */
export const REQUEST_TOO_LONG = {
  reason: 'request_too_long',
  code: JsonRpcErrorCode.ValidationError,
  thrownBy: 'service',
  retryable: false,
  when: 'The request was too long for Crossref to accept, as one with a very long query or a filter listing many values can be.',
  recovery:
    'Shorten the query, or split the values a filter lists across several calls. The same request is refused every time.',
} as const satisfies ErrorContract;

/** Whether `err` is Crossref's refusal of a request for its length. */
export function isRequestTooLong(err: unknown): boolean {
  return err instanceof McpError && err.data?.reason === REQUEST_TOO_LONG.reason;
}

/**
 * Crossref could not assemble a works page: it answers HTTP 500 with a body naming
 * `ContentTooLongException` when the page's content passes its buffer limit. Classified on that
 * body in `CrossrefClient.responseError`, which puts the two sizes Crossref's message gives in
 * the error's message; every other 500 stays `upstream_unavailable`.
 *
 * A `ValidationError` with `retryable: false` rather than an upstream reason, because the refusal
 * is deterministic — the same request is refused on every send — so the narrowing is
 * the caller's next move, not a retry. The recovery names a ratio rather than a row count: the
 * sizes Crossref reports are not proportional to `rows` (on one filter their ratio said 194 of 200
 * rows fit, and 190 was refused three times while 180 was served), so neither they nor the
 * request predict the row count that fits. A page of 1,000 collaboration papers was refused again
 * at 500 and at 250 and served at 125, so the recovery puts no number on the halvings. It names
 * every list of people because Crossref reads all of a work's to serve any: a page refused with
 * `author` selected is refused, at the same size, with `editor`, `contributor`, or `chair` alone,
 * and every page measured was served without the four. It is declared on `crossref_search_works`
 * alone, since the journal and funder works lists select no one, and outside
 * `UPSTREAM_ERROR_CONTRACT`, since
 * lowering `rows` means nothing on the single-record tools.
 */
export const PAGE_TOO_LARGE = {
  reason: 'page_too_large',
  code: JsonRpcErrorCode.ValidationError,
  thrownBy: 'service',
  retryable: false,
  when: 'The page was too large for Crossref to assemble, which a page within the rows cap can be when its works carry long author lists.',
  recovery:
    'Halve rows until the page is served, or pass fields without author, editor, contributor, and chair — an omitted fields selects all four, and lists of people are what fill a page this large. Trimming rows by a few can be refused again, and reissuing the same call always is.',
} as const satisfies ErrorContract;

/**
 * Crossref rejected the CSL style ID requested on `/works/{doi}/transform`: it answers HTTP 406
 * with `content-type: text/x-bibliography` and a JSON body naming `style-not-found`. Classified
 * in `citation-batch.ts` without retrying, and aborts the whole citation batch because the style
 * applies to every DOI in the call. Every recovery style listed below was verified live against
 * `/works/{doi}/transform` (`vancouver` and `chicago-note-bibliography` are rejected by Crossref).
 */
export const STYLE_NOT_FOUND = {
  reason: 'style_not_found',
  code: JsonRpcErrorCode.ValidationError,
  thrownBy: 'service',
  retryable: false,
  when: 'Crossref does not recognize the requested CSL style ID.',
  recovery:
    'Use a supported Crossref CSL style ID such as apa, ieee, chicago-author-date, elsevier-vancouver, nature, or modern-language-association, or omit style to default to apa.',
} as const satisfies ErrorContract;

/**
 * The options an error takes when its recovery quotes the `*` that starts a cursor walk, so
 * `content[]` renders it as a code span: escaped, it reads `\*`, which a caller would send back
 * with the backslash. `ctx.fail` takes it as its last argument.
 */
export const CURSOR_START = { literals: ['*'] } as const;

/**
 * Values an entry's `recovery` quotes for the caller to send back as written. Whenever
 * `upstreamError` puts that recovery on the wire, it declares them as the error's `literals`.
 */
const RECOVERY_LITERALS = new Map<ErrorContract, readonly string[]>([
  [INVALID_CURSOR, CURSOR_START.literals],
]);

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
 * a 400 is Crossref rejecting the request, which `crossrefRejection` maps onto the rejection
 * reasons above from Crossref's own `type`; a 404 is either the same kind of rejection
 * (`cursor-invalid`, read from the body) or a missing record the tool handlers turn into their
 * own typed reasons (`doi_not_found`, `issn_not_found`). Re-classifying either here would bury
 * those. 414 and 431 are the caller's too, but the web server ahead of Crossref's API sends them,
 * with no rejection body to read a reason from.
 */
export function upstreamEntryForStatus(status: number): ErrorContract | undefined {
  if (status === 414 || status === 431) return REQUEST_TOO_LONG;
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
