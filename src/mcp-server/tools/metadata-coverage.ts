/**
 * @fileoverview Per-category metadata deposit coverage, shared by the member and journal tools so
 * both project and render Crossref's `coverage` map the same way. Member and journal records carry
 * the same flat `<category>-current` / `<category>-backfile` → 0–1 fraction shape. A member record
 * also carries the split by work type, in a shape of its own.
 * @module mcp-server/tools/metadata-coverage
 */

import { z } from '@cyanheads/mcp-ts-core';
import { mdText } from '@/mcp-server/tools/markdown-text.js';
import type { CoverageWindow, RawCrossrefMember } from '@/services/crossref/types.js';

/** The fields an entry has in either shape. Every one of these works has an issued date. */
const coverageEntryFields = {
  category: z
    .string()
    .describe(
      'Metadata deposit category, e.g. "references", "abstracts", "orcids", "funders", "licenses", "affiliations"',
    ),
  current: z
    .number()
    .optional()
    .describe('Share (0–1) of the works issued this year or in the two before it'),
  backfile: z.number().optional().describe('Share (0–1) of the works issued earlier'),
};

export const CoverageEntrySchema = z
  .object(coverageEntryFields)
  .describe('Metadata deposit coverage for one category');

export type CoverageEntry = z.infer<typeof CoverageEntrySchema>;

/**
 * Collapse the flat `coverage` map (`<category>-current` / `<category>-backfile` → fraction)
 * into per-category `{ current, backfile }` entries, sorted by category name. Keys without either
 * suffix are skipped.
 */
export function normalizeCoverage(coverage?: Record<string, number>): CoverageEntry[] | undefined {
  if (!coverage) return;
  const byCategory = new Map<string, { current?: number; backfile?: number }>();
  for (const [key, value] of Object.entries(coverage)) {
    let category: string;
    let bucket: 'current' | 'backfile';
    if (key.endsWith('-current')) {
      category = key.slice(0, -'-current'.length);
      bucket = 'current';
    } else if (key.endsWith('-backfile')) {
      category = key.slice(0, -'-backfile'.length);
      bucket = 'backfile';
    } else {
      continue;
    }
    const entry = byCategory.get(category) ?? {};
    entry[bucket] = value;
    byCategory.set(category, entry);
  }
  return [...byCategory.entries()]
    .map(([category, v]) => ({
      category,
      ...(v.current !== undefined && { current: v.current }),
      ...(v.backfile !== undefined && { backfile: v.backfile }),
    }))
    .sort((a, b) => a.category.localeCompare(b.category));
}

/** A deposited fraction as a line shows it, unscaled and unrounded; `n/a` for a window without one. */
const shareText = (share: number | undefined) => (share === undefined ? 'n/a' : String(share));

/** Markdown lines for a coverage list: a heading line, then one `- category: current / backfile` per entry. */
export function coverageLines(coverage: CoverageEntry[]): string[] {
  return [
    '**Metadata coverage (0–1 fractions, current / backfile):**',
    ...coverage.map((c) => `- ${c.category}: ${shareText(c.current)} / ${shareText(c.backfile)}`),
  ];
}

/** The coverage of one work type, as crossref_get_member returns it. */
export const TypeCoverageSchema = z
  .object({
    type: z.string().describe('Crossref work type the shares are for, e.g. "journal-article"'),
    coverage: z
      .array(
        z
          .object({
            ...coverageEntryFields,
            all: z
              .number()
              .optional()
              .describe(
                'Share (0–1) of every work of the type, those with no issued date included',
              ),
          })
          .describe('Metadata deposit coverage for one category'),
      )
      .describe('One entry per category, sorted by category name'),
  })
  .describe('Metadata deposit coverage for one work type');

type TypeCoverage = z.infer<typeof TypeCoverageSchema>;

/** The windows in the order a line gives them. */
const WINDOWS = ['all', 'current', 'backfile'] as const satisfies readonly CoverageWindow[];

/** The timestamp Crossref files among the categories of each type. */
const CHECK_TIME = 'last-status-check-time';

/** The work types a member has coverage for in any window, sorted. */
export function coveredTypes(byWindow: RawCrossrefMember['coverage-type']): string[] {
  const types = WINDOWS.flatMap((window) => Object.keys(byWindow?.[window] ?? {}));
  return [...new Set(types)].sort();
}

/**
 * The coverage of the type a caller named, each category with the windows Crossref reports it in.
 * The name is read whatever its case and with spaces or underscores for hyphens. `undefined` when no
 * window has the type: Crossref leaves out a type the member has no works of.
 */
export function typeCoverage(
  byWindow: RawCrossrefMember['coverage-type'],
  named: string,
): TypeCoverage | undefined {
  const type = named
    .trim()
    .toLowerCase()
    .replaceAll(/[\s_]+/g, '-');
  if (!coveredTypes(byWindow).includes(type)) return;
  const byCategory = new Map<string, Partial<Record<CoverageWindow, number>>>();
  for (const window of WINDOWS) {
    const ofWindow = byWindow?.[window];
    if (!ofWindow || !Object.hasOwn(ofWindow, type)) continue;
    for (const [category, share] of Object.entries(ofWindow[type] ?? {})) {
      if (category === CHECK_TIME) continue;
      byCategory.set(category, { ...byCategory.get(category), [window]: share });
    }
  }
  const coverage = [...byCategory]
    .map(([category, shares]) => ({ category, ...shares }))
    .sort((a, b) => a.category.localeCompare(b.category));
  return { type, coverage };
}

/** Markdown lines for one type's coverage, in the form `coverageLines` gives the overall one. */
export function typeCoverageLines({ type, coverage }: TypeCoverage): string[] {
  return [
    `**Metadata coverage of ${mdText(type)} (0–1 fractions, all / current / backfile):**`,
    ...coverage.map(
      (entry) =>
        `- ${entry.category}: ${WINDOWS.map((window) => shareText(entry[window])).join(' / ')}`,
    ),
  ];
}
