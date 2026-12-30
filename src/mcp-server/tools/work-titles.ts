/**
 * @fileoverview The titles a work record deposits — titles, subtitles, original title, and the
 * titles of its container — as output fields, projections, and Markdown text. Every tool that
 * returns a work row or record shares these pieces, so the same deposit is named, described, and
 * headed the same way on each.
 *
 * Publishers deposit a blank title or subtitle in place of none (`"title": [""]`), so blank reads
 * as absent. A record can also deposit its only title as the original one: that title then heads
 * the row, labelled, since the DOI would name nothing and an unlabelled one would pass for a
 * title Crossref records as such.
 *
 * A journal that publishes in several languages deposits a title in each, and often a subtitle in
 * each, in an order that varies within one journal. The first with text is `title` and heads the
 * work; `titles` holds every one, as `subtitles` does for `subtitle`. Either list is present only
 * when it has two or more: an output schema admits no other key, so one on every record would
 * fail each client that validates against a copy of the schema from before the list existed.
 * @module mcp-server/tools/work-titles
 */

import { z } from '@cyanheads/mcp-ts-core';
import { mdText, mdTextInHeading } from '@/mcp-server/tools/markdown-text.js';
import { normalizeMarkupText } from '@/services/crossref/markup-text.js';
import type { RawCrossrefWork } from '@/services/crossref/types.js';

type ParallelTitles = { title?: string | undefined; titles?: string[] | undefined };
type Titles = ParallelTitles & { originalTitle?: string | undefined };
type Subtitles = { subtitle?: string | undefined; subtitles?: string[] | undefined };

/** The title output fields, spread into a work's output schema. */
export const titleFields = {
  title: z
    .string()
    .optional()
    .describe(
      'Work title, the first when the record deposits several (titles). Omitted when the record deposits none or a blank one; originalTitle may then hold the title. A grant deposits none: its project titles are in a field a works list cannot select, and crossref_get_work returns them in projects.',
    ),
  titles: z
    .array(z.string())
    .optional()
    .describe(
      'Every distinct title the record deposits, title first: usually one title in several languages. Present only when there are two or more.',
    ),
  originalTitle: z
    .string()
    .optional()
    .describe(
      'Original title as deposited, usually the title in the language the work was published in, beside a translated title. Omitted when the record deposits none, or when it repeats title.',
    ),
};

/** The subtitle output fields, spread into a work's output schema. */
export const subtitleFields = {
  subtitle: z
    .string()
    .optional()
    .describe(
      'Subtitle, the first when the record deposits several (subtitles). Omitted when the record deposits none or a blank one.',
    ),
  subtitles: z
    .array(z.string())
    .optional()
    .describe(
      'Every distinct subtitle the record deposits, subtitle first: usually one for each of titles, in the same order. Present only when there are two or more.',
    ),
};

/** A deposited title list. A `null` one reads as an absent one: it is no title, not an error. */
type RawTitles = readonly string[] | null | undefined;

/**
 * A deposited title list as text: blank entries dropped, and of entries that read the same once
 * markup and spacing are normalized, the first alone. Entries apart in letter case stay apart.
 */
function titleTexts(raw: RawTitles): string[] {
  return [...new Set(raw?.map(normalizeMarkupText).filter(Boolean))];
}

/** The first entry of a deposited title list that has text, or nothing when none does. */
export function titleText(raw: RawTitles): string | undefined {
  return titleTexts(raw)[0];
}

/** The title a record deposits, and every one when two or more differ. */
export function projectParallelTitles(raw: { title?: RawTitles }): ParallelTitles {
  const titles = titleTexts(raw.title);
  const [title] = titles;
  return { ...(title !== undefined && { title }), ...(titles.length > 1 && { titles }) };
}

/** The titles and the original title a record deposits, the last only where it differs from `title`. */
export function projectTitles(raw: Pick<RawCrossrefWork, 'title' | 'original-title'>): Titles {
  const titles = projectParallelTitles(raw);
  const originalTitle = titleText(raw['original-title']);
  return {
    ...titles,
    ...(originalTitle !== undefined && originalTitle !== titles.title && { originalTitle }),
  };
}

/** The subtitle a record deposits, and every one when two or more differ. */
export function projectSubtitle(raw: Pick<RawCrossrefWork, 'subtitle'>): Subtitles {
  const subtitles = titleTexts(raw.subtitle);
  const [subtitle] = subtitles;
  return {
    ...(subtitle !== undefined && { subtitle }),
    ...(subtitles.length > 1 && { subtitles }),
  };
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

/** Every container name a record carries, each once, for a line of `content[]`. */
export function containerNames(w: {
  containerTitle?: string | undefined;
  containerTitles?: readonly string[] | undefined;
}): string[] {
  const first = w.containerTitle ? [w.containerTitle] : [];
  return [...new Set([...first, ...(w.containerTitles ?? [])])];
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

/** The entries of `all` a line above does not show, `shown` being the one it does. */
function further(all: readonly string[] = [], shown: string | undefined): readonly string[] {
  return all.filter((text) => text !== shown);
}

/**
 * The titles a work's heading leaves out, each on a labelled line of its own: every other title,
 * the original title unless it is the heading, then every subtitle the subtitle line leaves out.
 */
export function furtherTitleLines(w: Titles & Subtitles): string[] {
  return [
    ...further(w.titles, w.title).map((text) => `**Other title:** ${mdText(text)}`),
    ...(w.title && w.originalTitle ? [`**Original title:** ${mdText(w.originalTitle)}`] : []),
    ...further(w.subtitles, w.subtitle).map((text) => `**Other subtitle:** ${mdText(text)}`),
  ];
}

/** The titles a list row's first line leaves out, each on a line under it, as under a heading. */
export function furtherTitleListLines(w: Titles): string[] {
  return [
    ...further(w.titles, w.title).map((text) => `  Other title: ${mdText(text)}`),
    ...(w.title && w.originalTitle ? [`  Original title: ${mdText(w.originalTitle)}`] : []),
  ];
}

/** The subtitle's line, written directly under the heading. */
export function subtitleLine(w: Subtitles): string | undefined {
  return w.subtitle && `*${mdText(w.subtitle)}*`;
}
