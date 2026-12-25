/**
 * @fileoverview The works naming a preprint in `has-preprint`: a side request after the
 * preprint's record, which stands without it.
 * @module services/crossref/published-versions
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { logger, withExtra } from '@cyanheads/mcp-ts-core/utils';
import { bestEffort, type CrossrefClient, type RequestScope } from './crossref-client.js';
import { worksPath } from './works-query.js';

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
 * A side request (`RequestScope.sideRequest`), so the call ends within its record read plus one
 * `CROSSREF_TIMEOUT_MS`. Any failure to get a readable answer — a timeout, a network error, any 4xx
 * or 5xx, a 429 that does not clear in time, a body that is HTML, empty, not JSON, or not a works
 * list — is `failed`, which is not an empty answer. The caller's cancellation is thrown.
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
  const path = worksPath('/works', params);
  const body = await bestEffort(
    client.request<unknown>(path, ctx, { ...scope, sideRequest: true }),
    ctx,
  );
  if (body === undefined) return { kind: 'failed' };

  const parsed = PublishedVersionsSchema.safeParse(body);
  if (!parsed.success) {
    logger.warning(
      'Crossref published-version lookup failed',
      withExtra(ctx, { url: `${client.baseUrl}${path}`, cause: 'The body is not a works list.' }),
    );
    return { kind: 'failed' };
  }
  return {
    kind: 'found',
    total: parsed.data.message['total-results'],
    works: parsed.data.message.items,
  };
}
