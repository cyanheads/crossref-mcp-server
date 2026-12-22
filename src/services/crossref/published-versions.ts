/**
 * @fileoverview The works naming a preprint in `has-preprint`: one more Crossref request after a
 * preprint's record, one attempt in a timeout window of its own.
 * @module services/crossref/published-versions
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError, requestCancelled } from '@cyanheads/mcp-ts-core/errors';
import { logger, withExtra } from '@cyanheads/mcp-ts-core/utils';
import { type CrossrefClient, causeOf, type RequestScope } from './crossref-client.js';

/**
 * How many works the published-version lookup reads. A preprint is named by one article in
 * nearly every case and by two in the rest (1,839 and 65 of 1,904 preprints sampled), so ten
 * covers what Crossref holds; the lookup's total says when it does not.
 */
export const PUBLISHED_VERSION_ROWS = 10;

/**
 * The fields the published-version lookup reads from its works list. The total and each work's
 * `DOI` are what the answer is made of, so a body lacking either is no answer; a `type` or
 * `title` in another shape reads as absent rather than costing the work its place in the list.
 * Unread fields are stripped.
 */
const PublishedVersionsSchema = z.object({
  message: z.object({
    'total-results': z.number().int().nonnegative(),
    items: z.array(
      z.object({
        DOI: z.string(),
        type: z.string().optional().catch(undefined),
        title: z.array(z.string()).optional().catch(undefined),
      }),
    ),
  }),
});

/** One work naming a preprint in `has-preprint`, as the published-version lookup reads it. */
export type PublishedVersion = z.infer<typeof PublishedVersionsSchema>['message']['items'][number];

/**
 * What the published-version lookup found: the works Crossref holds that name the preprint, at
 * most `PUBLISHED_VERSION_ROWS` of them beside the full total — none at all is an answer too —
 * or no readable answer.
 */
export type PublishedVersionsLookup =
  { kind: 'found'; total: number; works: PublishedVersion[] } | { kind: 'failed' };

/**
 * The works whose own records name `dois` as their preprint (`has-preprint`) — the published
 * version a preprint's record can leave out while the article's record still names the
 * preprint. `relation.object` matches case-sensitively, so a caller may pass both Crossref's
 * lowercased `raw.DOI` and a mixed-case caller spelling; all distinct spellings are ORed in
 * one `/works` request.
 *
 * Best effort, as the registry lookup is: one attempt with no retry, inside one
 * `CROSSREF_TIMEOUT_MS` window of its own composed with the caller's signal, so the call ends
 * within its record read plus one window. Any failure to get a readable answer — a timeout, a
 * network error, any 4xx or 5xx, a body that is HTML, empty, not JSON, or not a works list — is
 * `failed`, which is not an empty answer. Two failures are not absorbed: a 429, whose wait is
 * the caller's next move, and the caller's cancellation, which a caller already gone hears
 * without a request being sent. A failure is logged with its URL through the Pino-only
 * `logger`, as `request()` logs one.
 */
export async function getPublishedVersions(
  client: CrossrefClient,
  dois: string | readonly string[],
  ctx: Context,
  scope?: RequestScope,
): Promise<PublishedVersionsLookup> {
  const spellings = typeof dois === 'string' ? [dois] : [...new Set(dois)];
  if (spellings.length === 0) {
    throw new Error('getPublishedVersions requires at least one DOI spelling.');
  }
  const params = new URLSearchParams({
    filter: `relation.type:has-preprint,${spellings.map((d) => `relation.object:${d}`).join(',')}`,
    rows: String(PUBLISHED_VERSION_ROWS),
    select: 'DOI,type,title',
  });
  const url = `${client.baseUrl}/works?${params}`;
  const cancelled = (cause: unknown) =>
    requestCancelled('Crossref published-version lookup cancelled by caller.', undefined, {
      cause,
    });
  if (ctx.signal.aborted) throw cancelled(ctx.signal.reason);

  using deadline = client.openWindow(ctx, scope);
  let body: unknown;
  try {
    body = await client.attempt<unknown>(url, client.userAgent, deadline, ctx);
  } catch (err) {
    if (ctx.signal.aborted) throw cancelled(err);
    logger.warning(
      'Crossref published-version lookup failed',
      withExtra(ctx, { url, cause: causeOf(err) }),
    );
    if (err instanceof McpError && err.code === JsonRpcErrorCode.RateLimited) throw err;
    return { kind: 'failed' };
  }

  const parsed = PublishedVersionsSchema.safeParse(body);
  if (!parsed.success) {
    logger.warning(
      'Crossref published-version lookup failed',
      withExtra(ctx, { url, cause: 'The body is not a works list.' }),
    );
    return { kind: 'failed' };
  }
  return {
    kind: 'found',
    total: parsed.data.message['total-results'],
    works: parsed.data.message.items,
  };
}
