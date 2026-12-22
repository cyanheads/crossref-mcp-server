/**
 * @fileoverview The titles a work record deposits — title, subtitle, original title, and the
 * titles of its container — as output fields, projections, and Markdown text. Every tool that returns a work row or record
 * shares these pieces, so the same deposit is named, described, and headed the same way on each.
 *
 * Publishers deposit a blank title or subtitle in place of none (`"title": [""]`), so blank reads
 * as absent. A record can also deposit its only title as the original one: that title then heads
 * the row, labelled, since the DOI would name nothing and an unlabelled one would pass for a
 * title Crossref records as such.
 *
 * Each field reads the first deposited entry. A later title is the same title in another
 * language, and the first subtitle is the one that belongs to the first title.
 * @module mcp-server/tools/work-titles
 */

import { z } from '@cyanheads/mcp-ts-core';
import { mdText, mdTextInHeading } from '@/mcp-server/tools/markdown-text.js';
import { normalizeMarkupText } from '@/services/crossref/markup-text.js';
import type { RawCrossrefWork } from '@/services/crossref/types.js';

type Titles = { title?: string | undefined; originalTitle?: string | undefined };

/** The title output fields, spread into a work's output schema. */
export const titleFields = {
  title: z
    .string()
    .optional()
    .describe(
      'Work title. Omitted when the record deposits none or a blank one; originalTitle may then hold the title. A grant deposits none: its project titles are in a field a works list cannot select, and crossref_get_work returns them in projects.',
    ),
  originalTitle: z
    .string()
    .optional()
    .describe(
      'Original title as deposited, usually the title in the language the work was published in, beside a translated title. Omitted when the record deposits none, or when it repeats title.',
    ),
};

/** The subtitle output field, spread into a work's output schema. */
export const subtitleFields = {
  subtitle: z
    .string()
    .optional()
    .describe('Subtitle. Omitted when the record deposits none or a blank one.'),
};

/** The first entry of a deposited title list as text, or nothing when it is absent or blank. */
export function titleText(raw: readonly string[] | undefined): string | undefined {
  return (raw?.[0] !== undefined && normalizeMarkupText(raw[0])) || undefined;
}

/** The title and original title a record deposits, the second only where it differs. */
export function projectTitles(raw: Pick<RawCrossrefWork, 'title' | 'original-title'>): Titles {
  const title = titleText(raw.title);
  const originalTitle = titleText(raw['original-title']);
  return {
    ...(title !== undefined && { title }),
    ...(originalTitle !== undefined && originalTitle !== title && { originalTitle }),
  };
}

/** The subtitle a record deposits. */
export function projectSubtitle(raw: Pick<RawCrossrefWork, 'subtitle'>): { subtitle?: string } {
  const subtitle = titleText(raw.subtitle);
  return subtitle !== undefined ? { subtitle } : {};
}

/**
 * Every container title a record deposits, and the first of them, or neither when none has text.
 * A blank entry beside a real one is dropped: it names no container.
 */
export function projectContainerTitles(raw: Pick<RawCrossrefWork, 'container-title'>): {
  containerTitle?: string;
  containerTitles?: string[];
} {
  const containerTitles = raw['container-title']?.map(normalizeMarkupText).filter(Boolean);
  const containerTitle = containerTitles?.[0];
  return containerTitles && containerTitle !== undefined ? { containerTitle, containerTitles } : {};
}

/** An original title standing in for the title a record lacks, labelled as what it is. */
function labelled(originalTitle: string): string {
  return `${mdText(originalTitle)} (original title)`;
}

/**
 * The text of a work's heading line: its title, else its original title with a label, else its
 * DOI. The label ends the line, so a `#` run before it closes no heading and needs no escape.
 */
export function titleHeading(w: Titles & { doi: string }): string {
  if (w.title) return mdTextInHeading(w.title);
  return w.originalTitle ? labelled(w.originalTitle) : w.doi;
}

/** What a works-list line names a work by, chosen as its heading is. */
export function titleInList(w: Titles & { doi: string }): string {
  if (w.title) return mdText(w.title);
  return w.originalTitle ? labelled(w.originalTitle) : w.doi;
}

/** The original title's own line, or nothing when there is none or it already heads the work. */
export function originalTitleLine(w: Titles): string | undefined {
  return w.title && w.originalTitle && `**Original title:** ${mdText(w.originalTitle)}`;
}

/** The original title under a works-list row, on the terms `originalTitleLine` has. */
export function originalTitleListLine(w: Titles): string | undefined {
  return w.title && w.originalTitle && `  Original title: ${mdText(w.originalTitle)}`;
}

/** The subtitle's line, written directly under the heading. */
export function subtitleLine(w: { subtitle?: string | undefined }): string | undefined {
  return w.subtitle && `*${mdText(w.subtitle)}*`;
}
