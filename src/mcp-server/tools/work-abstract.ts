/**
 * @fileoverview The abstract a work record deposits, as one output field and one projection, so
 * every tool that returns an abstract reads and describes it the same way. Each tool renders it
 * itself: what the Markdown escape has to cover depends on where the line puts it.
 * @module mcp-server/tools/work-abstract
 */

import { z } from '@cyanheads/mcp-ts-core';
import { normalizeAbstract } from '@/services/crossref/markup-text.js';
import type { RawCrossrefWork } from '@/services/crossref/types.js';

/** The abstract output field, spread into a work's output schema. */
export const abstractFields = {
  abstract: z
    .string()
    .optional()
    .describe(
      'Abstract when deposited by the publisher. Many records lack abstracts, and one whose deposit holds no text is omitted the same way. Publishers deposit it as JATS XML, so this is the text of that deposit on one line, with markup removed and character references decoded; each section heading of a structured abstract is followed by a colon ("Objectives: …") unless it already ends in a period, colon, question mark, or exclamation mark, a heading whose section holds no text (a figure-only "Graphical Abstract") is dropped, the "Abstract" heading a deposit opens with is dropped, and the items of one list are joined by "; " unless an item already ends in a period, comma, semicolon, colon, question mark, or exclamation mark; in a table, "||" opens each row and closes the table and "|" separates cells ("|| | Control | Treated || Age | 61 | 64 ||"), an empty cell or a position a spanning cell covers keeping its place before a later value; numeric JATS superscripts retain caret notation (10^{16}, GeV^2), a link keeps its tag only where its href holds an address the text it wraps does not already carry, and each formula appears once — MathML as the TeX annotation it carries, otherwise written out linearly (x_i, A^{−1}, √(m), (a+b)/c), and TeX deposited beside MathML in whichever notation comes first.',
    ),
};

/** The abstract a record deposits as text, or no field when it deposits none or one with no text. */
export function projectAbstract(raw: Pick<RawCrossrefWork, 'abstract'>): { abstract?: string } {
  const abstract = raw.abstract === undefined ? undefined : normalizeAbstract(raw.abstract);
  return abstract !== undefined ? { abstract } : {};
}
