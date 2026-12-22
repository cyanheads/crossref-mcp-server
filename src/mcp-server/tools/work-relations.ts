/**
 * @fileoverview The related identifiers a work record deposits, grouped by relation type,
 * identifier type, and asserting party: one schema, one projection, and one Markdown line, shared
 * by the tools that return them.
 * @module mcp-server/tools/work-relations
 */

import { z } from '@cyanheads/mcp-ts-core';
import { mdText } from '@/mcp-server/tools/markdown-text.js';
import type { CrossrefRelation } from '@/services/crossref/types.js';

export const RelationSchema = z
  .object({
    type: z
      .string()
      .describe(
        'Relation type as deposited, read from this work toward ids: is-preprint-of, has-preprint, is-version-of, has-version, has-review, is-supplemented-by, references, has-part, and others',
      ),
    idType: z
      .string()
      .describe('Identifier scheme of ids: doi, uri, pmid, arxiv, accession, issn, isbn, or other'),
    assertedBy: z
      .string()
      .describe(
        "Whose deposit asserts the relation: subject (this work's depositor) or object (the related record's depositor, whose assertion Crossref shows here inverted)",
      ),
    ids: z
      .array(z.string())
      .describe(
        'Related identifiers in deposited order. A DOI resolves through crossref_get_work only when Crossref registered it; one registered with another agency, such as DataCite, returns doi_not_found there.',
      ),
  })
  .describe('Related identifiers sharing one relation type, identifier type, and asserting party');

type Relation = z.infer<typeof RelationSchema>;

/**
 * Group a record's relations by type, identifier type, and asserting party, keeping Crossref's
 * key order and each key's deposited id order. Grouping is what keeps a long version chain
 * affordable to return whole: a 199-entry chain adds 14.4 KB to the tool result grouped, against
 * about 36 KB as one object per entry, the difference being the three values every entry would
 * otherwise repeat on both surfaces. It never merges across asserting parties — the same id
 * asserted by both sides stays in both groups, since each is a separate deposit.
 */
export function groupRelations(relation: Record<string, CrossrefRelation[]>): Relation[] {
  const groups: Relation[] = [];
  for (const [type, entries] of Object.entries(relation)) {
    const byScheme = new Map<string, Relation>();
    for (const entry of entries) {
      const key = `${entry['id-type']} ${entry['asserted-by']}`;
      let group = byScheme.get(key);
      if (!group) {
        group = { type, idType: entry['id-type'], assertedBy: entry['asserted-by'], ids: [] };
        byScheme.set(key, group);
        groups.push(group);
      }
      group.ids.push(entry.id);
    }
  }
  return groups;
}

/** A relation group's line: what the relation is and whose, then every id it holds. */
export function relationLine(r: Relation): string {
  return `- ${mdText(r.type)} (${mdText(r.idType)}, asserted by ${mdText(r.assertedBy)}): ${r.ids.join(', ')}`;
}
