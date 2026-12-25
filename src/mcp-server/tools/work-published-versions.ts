/**
 * @fileoverview The published versions of a preprint — the works whose own records name it in
 * `has-preprint` — as an output field, a projection, a Markdown section, and the notice text the
 * lookup behind them adds. A preprint's own record can leave its published version out, so
 * crossref_get_work reads these from the other side of the link.
 * @module mcp-server/tools/work-published-versions
 */

import { z } from '@cyanheads/mcp-ts-core';
import { mdText } from '@/mcp-server/tools/markdown-text.js';
import {
  furtherTitleListLines,
  projectParallelTitles,
  titleFields,
} from '@/mcp-server/tools/work-titles.js';
import {
  PUBLISHED_VERSION_ROWS,
  type PublishedVersionsLookup,
  type PublishedVersion as RawPublishedVersion,
} from '@/services/crossref/published-versions.js';

const PublishedVersionSchema = z
  .object({
    doi: z
      .string()
      .describe(
        'DOI of the work, as Crossref records it — pass to crossref_get_work for its record',
      ),
    type: z
      .string()
      .optional()
      .describe(
        'Work type as deposited, e.g. journal-article. Omitted when the record deposits none.',
      ),
    title: z
      .string()
      .optional()
      .describe(
        "Work title, with markup removed as this record's own title is. Omitted when the record deposits none.",
      ),
    titles: titleFields.titles,
  })
  .describe('A work whose own record names this preprint in has-preprint');

type PublishedVersion = z.infer<typeof PublishedVersionSchema>;

/** The published-versions output field, spread into a work's output schema. */
export const publishedVersionFields = {
  publishedVersions: z
    .array(PublishedVersionSchema)
    .optional()
    .describe(
      `On a posted-content record of subtype preprint, the works whose own records name it in has-preprint — its published version, usually one article. At most ${PUBLISHED_VERSION_ROWS}: when more name it, notice gives the total and the crossref_search_works filter that lists every one. An empty list means no match for the DOI as Crossref records it or as the caller spelled it — Crossref matches relation.object case-sensitively, so a deposit spelling the preprint DOI in another letter case is not found, which notice states. Omitted on every other record, and when the lookup failed, which notice then says — an absent list never means no published version. A work here can also appear in relations, which reads this record's own deposit; the two lists are separate deposits and neither is deduplicated against the other.`,
    ),
};

/** Project a work the published-version lookup found; its titles read as a record's own do. */
function normalizePublishedVersion(work: RawPublishedVersion): PublishedVersion {
  return {
    doi: work.DOI,
    ...(work.type !== undefined && { type: work.type }),
    ...projectParallelTitles(work),
  };
}

/** The works a lookup found, or no field when none was made or it failed. */
export function projectPublishedVersions(lookup: PublishedVersionsLookup | undefined): {
  publishedVersions?: PublishedVersion[];
} {
  return lookup?.kind === 'found'
    ? { publishedVersions: lookup.works.map(normalizePublishedVersion) }
    : {};
}

/**
 * The published versions as a labelled list — the DOI a reader copies first, then its type and
 * title, with any further title on a line under it. An empty list is an answer and gets a line
 * saying so, which an absent one never does.
 */
export function publishedVersionsSection(versions: PublishedVersion[]): string[] {
  if (versions.length === 0) {
    return ['**Published versions:** none found'];
  }
  return [
    '**Published versions:**',
    ...versions.flatMap((v) => {
      const type = v.type !== undefined ? ` (${mdText(v.type)})` : '';
      const title = v.title !== undefined ? ` — ${mdText(v.title)}` : '';
      return [`- ${v.doi}${type}${title}`, ...furtherTitleListLines(v)];
    }),
  ];
}

/**
 * The notice text the published-version lookup adds: that it failed, that more works name the
 * preprint than it returned — each with the crossref_search_works filter that runs the same
 * lookup, which pages past the cap — or that no match was found for the searched spelling(s)
 * under Crossref's case-sensitive relation.object filter. Nothing when at least one work was
 * found within the cap.
 */
export function publishedVersionsNotice(
  lookup: PublishedVersionsLookup,
  spellings: readonly string[],
): string | undefined {
  const filter = JSON.stringify({
    'relation.type': 'has-preprint',
    'relation.object': spellings.join(',relation.object:'),
  });
  if (lookup.kind === 'failed') {
    return `The lookup for this preprint's published versions failed, so publishedVersions is omitted — which does not mean it has none. crossref_search_works with filter ${filter} runs the same lookup.`;
  }
  if (lookup.total > lookup.works.length) {
    return `${lookup.total} works name this preprint in has-preprint; publishedVersions holds the first ${lookup.works.length}. crossref_search_works with filter ${filter} lists every one.`;
  }
  if (lookup.works.length === 0) {
    return `No published version was found matching relation.object ${spellings.join(' or ')}; Crossref's relation.object filter matches case-sensitively, so a deposit spelling the preprint DOI in another letter case is not found.`;
  }
  return undefined;
}
