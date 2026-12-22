/**
 * @fileoverview What a citation batch needs to know of the works it cites and no citation says: the
 * updates Crossref records against each — retractions, corrections, expressions of concern — and
 * its titles, read in one `/works` request for all of them. A side request: the citations stand
 * without it.
 * @module services/crossref/cited-works
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { logger, withExtra } from '@cyanheads/mcp-ts-core/utils';
import { bestEffort, type CrossrefClient, type RequestScope } from './crossref-client.js';
import type { CrossrefUpdate } from './types.js';
import { worksPath, worksSearchParams } from './works-query.js';

/** The list answered with, its rows left for `CitedWorkSchema` to read one at a time. */
const CitedWorkListSchema = z.object({ message: z.object({ items: z.array(z.unknown()) }) });

/** One work's row. A row in another shape leaves its work unread, not the whole batch. */
const CitedWorkSchema = z.object({
  DOI: z.string(),
  title: z.array(z.string()).default([]),
  'original-title': z.array(z.string()).default([]),
  'updated-by': z
    .array(
      z.object({
        DOI: z.string(),
        type: z.string(),
        source: z.string(),
        'record-id': z.string().exactOptional(),
        updated: z
          .object({ 'date-parts': z.array(z.array(z.number().nullable())).exactOptional() })
          .exactOptional(),
      }),
    )
    .default([]),
});

/** One cited work. Either list is empty when Crossref holds none. */
export interface CitedWork {
  /** Titles and original titles, as deposited. */
  readonly titles: readonly string[];
  readonly updates: CrossrefUpdate[];
}

/**
 * Each of `dois` as Crossref records it, keyed by the DOI in lower case, with no entry for one the
 * answer does not cover. `undefined` when there was no readable answer at all.
 *
 * Only a DOI Crossref holds a record under gets a row, so an alias is asked about as its prime
 * DOI. A DOI containing a comma is not asked about: Crossref splits a filter on commas with no
 * escape, and refuses the whole filter over the piece that is left.
 */
export async function readCitedWorks(
  client: CrossrefClient,
  dois: readonly string[],
  ctx: Context,
  scope: RequestScope,
): Promise<ReadonlyMap<string, CitedWork> | undefined> {
  const asked = new Map(
    dois.filter((doi) => !doi.includes(',')).map((doi) => [doi.toLowerCase(), doi]),
  );
  if (asked.size === 0) return new Map();

  const params = worksSearchParams({
    filter: { doi: [...asked.values()].join(',doi:') },
    fields: ['title', 'original-title', 'updated-by'],
    // Crossref's default page of 20 is short of a full batch.
    rows: asked.size,
  });
  const body = await bestEffort(
    client.request<unknown>(worksPath('/works', params), ctx, { ...scope, singleAttempt: true }),
    ctx,
  );
  if (body === undefined) return;

  const list = CitedWorkListSchema.safeParse(body);
  if (!list.success) {
    logger.warning(
      'Crossref read of the cited works failed',
      withExtra(ctx, { cause: 'The body is not a works list.' }),
    );
    return;
  }
  const works = new Map<string, CitedWork>();
  for (const item of list.data.message.items) {
    const row = CitedWorkSchema.safeParse(item);
    if (!row.success) continue;
    const { DOI, title, 'original-title': originalTitle, 'updated-by': updates } = row.data;
    works.set(DOI.toLowerCase(), { titles: [...title, ...originalTitle], updates });
  }
  return works;
}
