/**
 * @fileoverview Crossref's own statements of why it refused a request, read from the response body
 * and turned into the declared reasons of `upstream-errors.ts`: a rejected parameter (400, or a 404
 * naming `cursor-invalid`), and a works page too large to assemble (500).
 * @module services/crossref/upstream-rejections
 */

import { type ErrorContract, McpError } from '@cyanheads/mcp-ts-core/errors';
import { collapseWhitespace } from './markup-text.js';
import {
  COMMA_IN_FILTER_RECOVERY,
  INVALID_CURSOR,
  INVALID_PARAMETER,
  PAGE_TOO_LARGE,
  SORT_CURSOR_CONFLICT,
  UNKNOWN_FILTER,
  upstreamError,
} from './upstream-errors.js';

/** One input Crossref named in a rejection: its own `type` for the failure, and the value. */
type RejectedInput = { type: string; value: string; message: string };

/**
 * The entries of a Crossref rejection body — `{"message": [{type, value, message}, …]}`, the
 * shape both the 400 `validation-failure` and the 404 `resource-failure` bodies take — or
 * `undefined` when the body is anything else. Consumes the response body. `value` is the
 * rejected input as sent, or a parameter name (`"sort"`) when the rejection is about a
 * combination; the offset rejections carry it as a number.
 */
export async function readRejected(response: Response): Promise<RejectedInput[] | undefined> {
  let body: unknown;
  try {
    body = JSON.parse(await response.text());
  } catch {
    return;
  }
  const entries = (body as { message?: unknown } | null)?.message;
  if (!Array.isArray(entries)) return;
  return entries.map((entry: { type?: unknown; value?: unknown; message?: unknown }) => ({
    type: String(entry?.type ?? ''),
    value: entry?.value == null ? '' : String(entry.value),
    message: typeof entry?.message === 'string' ? entry.message : '',
  }));
}

/**
 * The two sizes a `ContentTooLongException` message names: `entity content is too long [N] for the
 * configured buffer limit [M]`. Up to 15 digits each — any page size fits — so nothing longer
 * from the body reaches the message.
 */
const CONTENT_TOO_LONG_SIZES = /\[(\d{1,15})\][^[\]]*\[(\d{1,15})\]/;

/**
 * Crossref's refusal of a page too large to assemble, read from a 500's body, or `undefined` for
 * any other body. Crossref names the failure in `message.name`; the error's message carries the
 * two integers its `message.message` gives, the page's size and the limit, and nothing else of
 * the body, so neither its stack nor its exception text reaches the caller or the log.
 */
export function pageTooLarge(body: string): McpError | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return;
  }
  const message = (parsed as { message?: { name?: unknown; message?: unknown } } | null)?.message;
  if (typeof message?.name !== 'string' || !message.name.includes('ContentTooLongException')) {
    return;
  }
  const sizes =
    typeof message.message === 'string' ? CONTENT_TOO_LONG_SIZES.exec(message.message) : null;
  return upstreamError(
    PAGE_TOO_LARGE,
    sizes
      ? `Crossref could not serve this page (HTTP 500): it reported the page's content at ${sizes[1]} bytes, over its ${sizes[2]}-byte buffer limit.`
      : "Crossref could not serve this page (HTTP 500): it reported the page's content as over its buffer limit.",
  );
}

/** The reason each Crossref rejection `type` is declared under; anything else is `invalid_parameter`. */
const REJECTION_REASONS = new Map<string, ErrorContract>([
  ['filter-not-available', UNKNOWN_FILTER],
  ['sort-criteria-incompatible-with-cursor', SORT_CURSOR_CONFLICT],
  ['cursor-invalid', INVALID_CURSOR],
]);

/**
 * The hyphenated spelling of an underscored filter key, when Crossref lists it as a valid
 * filter for the route. The list rides the `filter-not-available` message; a key that only
 * hyphenates into another unknown key (`is_open_access`) gets no suggestion, since offering
 * one would send the caller to a second rejection.
 */
function filterSuggestion(rejected: RejectedInput): string | undefined {
  if (!rejected.value.includes('_')) return;
  const candidate = rejected.value.replace(/_/g, '-');
  const listed = /Valid filters for this route are:(.*)$/s.exec(rejected.message)?.[1];
  const valid = listed?.split(',').map((key) => key.trim());
  return valid?.includes(candidate) ? candidate : undefined;
}

/**
 * One rejected input, as a phrase: the value quoted, then Crossref's own statement of the form it
 * takes. An unknown filter drops Crossref's sentence, which is ninety-odd valid keys long, for the
 * suggestion that matters. No rejection here quotes a blank filter value — `crossref_search_works`
 * drops a blank value before the request is built.
 */
function describeRejected(rejected: RejectedInput): string {
  if (rejected.type === 'filter-not-available') {
    const suggestion = filterSuggestion(rejected);
    return `filter key "${rejected.value}" is not a Crossref filter${suggestion ? ` — did you mean "${suggestion}"?` : ''}`;
  }
  const subject = `"${rejected.value}"`;
  const detail = collapseWhitespace(rejected.message);
  return detail ? `${subject} — ${detail}` : subject;
}

/**
 * Crossref's rejection of the request as a declared reason. The reason follows the first
 * entry, `data.rejected` lists every one as `{type, value}`, and the message renders each in
 * turn. Nothing of the upstream response — body, status, URL — goes on `data`: the parsed
 * entries are the part a caller can act on. A body that did not parse is still the caller's
 * rejection, and lands on `invalid_parameter` with an empty `rejected`. Every key the message
 * suggests in place of a rejected one is declared a literal, the value the caller sends back.
 */
export function crossrefRejection(rejected: RejectedInput[] | undefined): McpError {
  const first = rejected?.[0];
  if (!first) {
    return upstreamError(
      INVALID_PARAMETER,
      'Crossref rejected the request with HTTP 400 and no reason it could parse. Check that filter keys are hyphenated and that each filter value has the form its key takes.',
      { data: { rejected: [] } },
    );
  }
  const entry = REJECTION_REASONS.get(first.type) ?? INVALID_PARAMETER;
  const suggestion = first.type === 'filter-not-available' ? filterSuggestion(first) : undefined;
  const suggested = rejected
    .filter((input) => input.type === 'filter-not-available')
    .map(filterSuggestion)
    .filter((key) => key !== undefined);
  return upstreamError(
    entry,
    `Crossref rejected the request: ${rejected.map(describeRejected).join('; ')}`,
    {
      data: {
        rejected: rejected.map(({ type, value }) => ({ type, value })),
        ...(suggestion !== undefined && { suggestion }),
      },
      literals: suggested,
    },
  );
}

/**
 * A works search's failure, for a search whose filter holds a comma inside a value: the refusal
 * Crossref answers such a filter with carries `COMMA_IN_FILTER_RECOVERY` in place of its reason's
 * own recovery, everything else on it unchanged. Any other failure is returned as it is — a cursor
 * token Crossref does not recognize included, the one rejection that is no 400.
 */
export function withCommaRecovery(failure: unknown): unknown {
  if (
    !(failure instanceof McpError) ||
    failure.data?.rejected === undefined ||
    failure.data.reason === INVALID_CURSOR.reason
  ) {
    return failure;
  }
  return new McpError(
    failure.code,
    failure.message,
    { ...failure.data, recovery: { hint: COMMA_IN_FILTER_RECOVERY } },
    { cause: failure, ...(failure.literals !== undefined && { literals: failure.literals }) },
  );
}
