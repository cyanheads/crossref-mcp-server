/**
 * @fileoverview What a work record deposits to say what it is, beyond its type: the description
 * a dataset, database, or component carries where an article carries an abstract, the version a
 * preprint record stands for, and the body behind a standard. Each has its output field, its
 * projection, and its Markdown lines here; only crossref_get_work returns them, since Crossref's
 * `select` refuses `description` and `version` on a works list.
 * @module mcp-server/tools/work-description-version-standards
 */

import { z } from '@cyanheads/mcp-ts-core';
import { mdText, mdTextAtLineStart } from '@/mcp-server/tools/markdown-text.js';
import { normalizeMarkupText, normalizeNonEmptyText } from '@/services/crossref/markup-text.js';
import type { RawCrossrefWork } from '@/services/crossref/types.js';

/** The description output field, spread into a work's output schema. */
export const descriptionFields = {
  description: z
    .string()
    .optional()
    .describe(
      'What the record describes, in the depositor’s words. Datasets, databases, and components (supplementary files, figures) deposit it where an article deposits an abstract, and it is never copied into abstract. One line of text, with markup removed and character references decoded. Omitted when the record deposits none.',
    ),
};

/** The version output field, spread into a work's output schema. */
export const versionFields = {
  version: z
    .object({
      version: z.string().optional().describe('Version as deposited, e.g. "2" or "v1"'),
      language: z.string().optional().describe('Language code deposited with the version'),
    })
    .optional()
    .describe(
      'Which version of a work this record is, deposited mainly on preprints. Omitted when the record deposits none; relations names the other versions where they are deposited.',
    ),
};

/** The standards-body output field, spread into a work's output schema. */
export const standardsBodyFields = {
  standardsBody: z
    .object({
      name: z.string().optional().describe('Name of the organization or committee'),
      acronym: z.string().optional().describe('Its acronym, e.g. "ASTM"'),
    })
    .optional()
    .describe(
      'Organization or committee behind a standard, which can differ from its publisher. Omitted when the record deposits none.',
    ),
};

type Version = { version?: string | undefined; language?: string | undefined };
type StandardsBody = { name?: string | undefined; acronym?: string | undefined };

/** The description as text, or no field when the record deposits none or one with no text. */
export function projectDescription(raw: Pick<RawCrossrefWork, 'description'>): {
  description?: string;
} {
  const description = raw.description === undefined ? '' : normalizeMarkupText(raw.description);
  return description === '' ? {} : { description };
}

/** The version with each blank part left out, or no field when no part remains. */
export function projectVersion(raw: Pick<RawCrossrefWork, 'version'>): { version?: Version } {
  const version = normalizeNonEmptyText(raw.version?.version);
  const language = normalizeNonEmptyText(raw.version?.language);
  if (version === undefined && language === undefined) return {};
  return {
    version: {
      ...(version !== undefined && { version }),
      ...(language !== undefined && { language }),
    },
  };
}

/** The standards body with each blank part left out, or no field when no part remains. */
export function projectStandardsBody(raw: Pick<RawCrossrefWork, 'standards-body'>): {
  standardsBody?: StandardsBody;
} {
  const name = normalizeNonEmptyText(raw['standards-body']?.name);
  const acronym = normalizeNonEmptyText(raw['standards-body']?.acronym);
  if (name === undefined && acronym === undefined) return {};
  return {
    standardsBody: {
      ...(name !== undefined && { name }),
      ...(acronym !== undefined && { acronym }),
    },
  };
}

/** The description's own section, or nothing. Its text opens a line, so a block marker is escaped. */
export function descriptionSection(work: {
  description?: string | undefined;
}): string[] | undefined {
  return work.description === undefined
    ? undefined
    : ['**Description:**', mdTextAtLineStart(work.description)];
}

/** The version and its language on one line, each under its own label, or nothing. */
export function versionLine(work: { version?: Version | undefined }): string | undefined {
  if (!work.version) return;
  const { version, language } = work.version;
  return [
    version !== undefined && `**Version:** ${mdText(version)}`,
    language !== undefined && `**Version language:** ${mdText(language)}`,
  ]
    .filter((part) => part !== false)
    .join(' | ');
}

/** The standards body as `name (acronym)`, or whichever of the two it has. */
export function standardsBodyLine(work: {
  standardsBody?: StandardsBody | undefined;
}): string | undefined {
  if (!work.standardsBody) return;
  const { name, acronym } = work.standardsBody;
  const text =
    name !== undefined && acronym !== undefined
      ? `${mdText(name)} (${mdText(acronym)})`
      : mdText(name ?? acronym ?? '');
  return `**Standards body:** ${text}`;
}
