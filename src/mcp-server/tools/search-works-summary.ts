/**
 * @fileoverview One work on a crossref_search_works page: the output schema, the projection of a
 * Crossref record onto it, and its Markdown block. The pieces a row shares with crossref_get_work
 * — titles, dates, locators, update links, funders, licenses, links, trial numbers, assertions,
 * relations — come from the `work-*` modules, so both tools name, describe, and render them alike.
 * Authors and editors are this row's own: names alone, where crossref_get_work adds the ORCID,
 * affiliations, and sequence.
 *
 * The per-work caps are applied in the projection, once, so `structuredContent` and `format()` are
 * handed the same list, and the deposited total rides beside each capped one.
 * @module mcp-server/tools/search-works-summary
 */

import { z } from '@cyanheads/mcp-ts-core';
import { mdText } from '@/mcp-server/tools/markdown-text.js';
import { OPT_IN_SELECTION, type SelectName } from '@/mcp-server/tools/search-works-fields.js';
import { abstractFields, projectAbstract } from '@/mcp-server/tools/work-abstract.js';
import {
  assertionFields,
  assertionSections,
  projectAssertions,
} from '@/mcp-server/tools/work-assertions.js';
import { personName } from '@/mcp-server/tools/work-contributors.js';
import {
  approvedFields,
  approvedLine,
  createdFields,
  createdLine,
  depositedFields,
  depositedLine,
  eventFields,
  eventLine,
  projectApproved,
  projectCreated,
  projectDeposited,
  projectEvent,
} from '@/mcp-server/tools/work-dates.js';
import {
  FunderSchema,
  funderSection,
  LicenseSchema,
  LinkSchema,
  licenseSection,
  linkSection,
  normalizeFunder,
  projectLicenses,
  projectLinks,
} from '@/mcp-server/tools/work-funders-licenses-links.js';
import { locatorFields, locatorLine, projectLocators } from '@/mcp-server/tools/work-locators.js';
import { groupRelations, RelationSchema, relationLine } from '@/mcp-server/tools/work-relations.js';
import {
  furtherTitleLines,
  projectContainerTitles,
  projectSubtitle,
  projectTitles,
  subtitleFields,
  subtitleLine,
  titleFields,
  titleHeading,
} from '@/mcp-server/tools/work-titles.js';
import { projectUpdates, updateFields, updateSections } from '@/mcp-server/tools/work-updates.js';
import { formatDateParts, resolveWorkSummaryDate } from '@/services/crossref/date-parts.js';
import { normalizeNonEmptyText } from '@/services/crossref/markup-text.js';
import type { CrossrefAuthor, RawCrossrefWork } from '@/services/crossref/types.js';

/** An author or editor, by name alone. */
const PersonSchema = z.object({
  given: z.string().optional().describe('Given name'),
  family: z.string().optional().describe('Family name'),
  name: z.string().optional().describe('Name when no given/family split is available'),
});

type Person = z.infer<typeof PersonSchema>;

export const WorkSummarySchema = z
  .object({
    doi: z.string().describe('Canonical DOI'),
    ...titleFields,
    ...subtitleFields,
    type: z.string().optional().describe('Work type'),
    authors: z
      .array(PersonSchema.describe('Author'))
      .optional()
      .describe(
        'Author list for this work, capped at authorLimit. Omitted when the record deposits no author field.',
      ),
    authorCount: z
      .number()
      .optional()
      .describe(
        'Total number of authors deposited for this work, before the authorLimit cap. Greater than the length of authors when the cap cut the list; pass the doi of this work to crossref_get_work to page the whole list.',
      ),
    editors: z
      .array(PersonSchema.describe('Editor'))
      .optional()
      .describe(
        'Editors of the work, or of the book or proceedings containing it, capped at authorLimit like the authors. Omitted when the record deposits none.',
      ),
    editorCount: z
      .number()
      .optional()
      .describe(
        'Total number of editors deposited for this work, before the authorLimit cap. Greater than the length of editors when the cap cut the list; raise authorLimit, or pass the doi of this work to crossref_get_work for the whole list.',
      ),
    published: z
      .object({
        year: z.number().optional().describe('Year'),
        month: z.number().optional().describe('Month'),
        day: z.number().optional().describe('Day'),
      })
      .optional()
      .describe(
        'Publication date — the first of published, published-print, and published-online that names one. A component Crossref records as unknown is omitted, and so is every component below it.',
      ),
    ...approvedFields,
    created: createdFields.created.describe(
      `${createdFields.created.description} Present only when fields names created.`,
    ),
    deposited: depositedFields.deposited.describe(
      `${depositedFields.deposited.description} Present only when fields names deposited.`,
    ),
    containerTitle: z
      .string()
      .optional()
      .describe('Journal or container name — the first entry of containerTitles'),
    containerTitles: z
      .array(z.string())
      .optional()
      .describe(
        'Every container title the record deposits, in deposited order. A book chapter or proceedings paper often deposits two: the series, then the book or volume. Omitted when the record deposits none.',
      ),
    ...locatorFields,
    ...eventFields,
    issn: z.array(z.string()).optional().describe('ISSN(s) of the containing journal'),
    isbn: z
      .array(z.string())
      .optional()
      .describe(
        'ISBN(s) as deposited — for a book chapter, those of the containing book. Omitted when the record deposits none.',
      ),
    publisher: z.string().optional().describe('Publisher name'),
    memberId: z
      .number()
      .optional()
      .describe(
        "Crossref member ID of the publisher that holds this DOI now — pass to crossref_get_member for its record. The DOI's prefix names the member that registered the prefix, which for a transferred title is a former publisher. Omitted when the record deposits no member.",
      ),
    ...updateFields,
    relations: z
      .array(RelationSchema)
      .optional()
      .describe(
        "Related identifiers — preprints and published versions, other versions, reviews, supplements, parts — grouped by relation type, identifier type, and asserting party, groups in Crossref's order and ids in deposited order. Returned whole. Present only when fields names relation, and omitted when the record deposits none. A preprint's own record can leave out its published version while the article's record names the preprint: crossref_get_work lists those as publishedVersions.",
      ),
    isReferencedByCount: z.number().optional().describe('Incoming citation count'),
    referencesCount: z
      .number()
      .optional()
      .describe('Number of outgoing references (works cited by this paper)'),
    score: z.number().optional().describe('Relevance score assigned by Crossref'),
    ...abstractFields,
    funders: z
      .array(FunderSchema)
      .optional()
      .describe(
        'Funding acknowledgements, in deposited order, capped at funderLimit. Present only when fields names funder, and omitted when the record deposits none.',
      ),
    funderCount: z
      .number()
      .optional()
      .describe(
        'Total number of funding acknowledgements deposited for this work, before the funderLimit cap. Greater than the length of funders when the cap cut the list; raise funderLimit, or pass the doi of this work to crossref_get_work for the whole list.',
      ),
    clinicalTrialNumbers: assertionFields.clinicalTrialNumbers.describe(
      `${assertionFields.clinicalTrialNumbers.description} Present only when fields names clinical-trial-number.`,
    ),
    assertions: assertionFields.assertions.describe(
      `${assertionFields.assertions.description} Present only when fields names assertion.`,
    ),
    licenses: z
      .array(LicenseSchema)
      .optional()
      .describe(
        'License terms, in deposited order. Present only when fields names license, and omitted when the record deposits none.',
      ),
    links: z
      .array(LinkSchema)
      .optional()
      .describe(
        'Registered full-text links, in deposited order. Present only when fields names link, and omitted when the record deposits none.',
      ),
  })
  .describe('Work summary');

type WorkSummary = z.infer<typeof WorkSummarySchema>;

/**
 * The record as its selection carries it: an opt-in name the caller left out reads as absent
 * whatever the record holds, so no projection below has to ask whether its field was selected.
 */
function cutToSelection(raw: RawCrossrefWork, selection: readonly SelectName[]): RawCrossrefWork {
  const cut = { ...raw };
  for (const name of OPT_IN_SELECTION) if (!selection.includes(name)) delete cut[name];
  return cut;
}

/** The first `limit` of a record's authors or editors, by name. */
function firstPeople(deposited: readonly CrossrefAuthor[], limit: number): Person[] {
  return deposited.slice(0, limit).map(personName);
}

/** Project a Crossref record onto the summary, with its per-work lists cut at their limits. */
export function projectWorkSummary(
  record: RawCrossrefWork,
  opts: { selection: readonly SelectName[]; authorLimit: number; funderLimit: number },
): WorkSummary {
  const raw = cutToSelection(record, opts.selection);
  const published = resolveWorkSummaryDate(raw);
  const publisher = normalizeNonEmptyText(raw.publisher);
  // Crossref sends `relation: {}` on a record that relates to nothing.
  const relations = raw.relation ? groupRelations(raw.relation) : [];
  return {
    doi: raw.DOI,
    ...projectTitles(raw),
    ...projectSubtitle(raw),
    ...(raw.type != null && { type: raw.type }),
    ...(raw.author && {
      authorCount: raw.author.length,
      authors: firstPeople(raw.author, opts.authorLimit),
    }),
    ...(raw.editor?.length && {
      editorCount: raw.editor.length,
      editors: firstPeople(raw.editor, opts.authorLimit),
    }),
    ...(published !== undefined && { published }),
    ...projectApproved(raw),
    ...projectCreated(raw),
    ...projectDeposited(raw),
    ...projectContainerTitles(raw),
    ...projectLocators(raw),
    ...projectEvent(raw),
    ...(raw.ISSN?.length && { issn: raw.ISSN }),
    ...(raw.ISBN?.length && { isbn: raw.ISBN }),
    ...(publisher !== undefined && { publisher }),
    // A digit string (`"311"`) as Crossref deposits it; anything else is no ID to pass on.
    ...(raw.member !== undefined && /^\d+$/.test(raw.member) && { memberId: Number(raw.member) }),
    ...projectUpdates(raw),
    ...(relations.length > 0 && { relations }),
    ...(raw['is-referenced-by-count'] !== undefined && {
      isReferencedByCount: raw['is-referenced-by-count'],
    }),
    ...(raw['references-count'] !== undefined && { referencesCount: raw['references-count'] }),
    ...(raw.score !== undefined && { score: raw.score }),
    ...projectAbstract(raw),
    ...(raw.funder && {
      funderCount: raw.funder.length,
      funders: raw.funder.slice(0, opts.funderLimit).map(normalizeFunder),
    }),
    ...projectAssertions(raw),
    ...projectLicenses(raw),
    ...projectLinks(raw),
  };
}

/** The authors or editors on one line, saying how to get the rest of a list that was cut. */
function peopleLine(label: string, people: readonly Person[], total: number, rest: string): string {
  const names = people
    .map((p) => [p.given, p.family, p.name].filter(Boolean).join(' '))
    .filter(Boolean)
    .map(mdText)
    .join(', ');
  const cut = total > people.length ? ` — showing ${people.length} of ${total}; ${rest}` : '';
  return `**${label}:** ${names}${cut}`;
}

/** A work's Markdown block, closed by the blank line that ends its last list. */
export function workSummaryLines(w: WorkSummary): string[] {
  const lines = [`### ${titleHeading(w)}`];
  for (const line of [
    subtitleLine(w),
    ...furtherTitleLines(w),
    `**DOI:** ${w.doi}${w.type ? ` | **Type:** ${w.type}` : ''}`,
    w.published?.year && `**Published:** ${formatDateParts(w.published)}`,
    approvedLine(w),
    createdLine(w),
    depositedLine(w),
  ]) {
    if (line) lines.push(line);
  }
  const containers = w.containerTitles?.length
    ? w.containerTitle && !w.containerTitles.includes(w.containerTitle)
      ? [w.containerTitle, ...w.containerTitles]
      : w.containerTitles
    : w.containerTitle
      ? [w.containerTitle]
      : [];
  if (containers.length) lines.push(`**Journal:** ${containers.map(mdText).join(' | ')}`);
  const locators = locatorLine(w);
  if (locators) lines.push(locators);
  const event = eventLine(w);
  if (event) lines.push(event);
  if (w.issn?.length) lines.push(`**ISSN:** ${w.issn.join(', ')}`);
  if (w.isbn?.length) lines.push(`**ISBN:** ${w.isbn.join(', ')}`);
  if (w.publisher) lines.push(`**Publisher:** ${mdText(w.publisher)}`);
  if (w.memberId !== undefined) lines.push(`**Member ID:** ${w.memberId}`);
  /**
   * Update links and relations render ahead of the author line and abstract, so a retraction is
   * seen before either. Each is a list of its own, opened and closed by a blank line so a
   * CommonMark reader never folds the next field into the last bullet.
   */
  const leading = updateSections(w);
  if (w.relations?.length) leading.push(['**Relations:**', ...w.relations.map(relationLine)]);
  if (leading.length > 0) {
    for (const section of leading) lines.push('', ...section);
    lines.push('');
  }
  const fetchWork = `call crossref_get_work with doi ${w.doi}`;
  if (w.authors?.length) {
    const total = w.authorCount ?? w.authors.length;
    lines.push(peopleLine('Authors', w.authors, total, `${fetchWork} to page the rest`));
  }
  if (w.editors?.length) {
    const total = w.editorCount ?? w.editors.length;
    lines.push(peopleLine('Editors', w.editors, total, `${fetchWork} for the whole list`));
  }
  if (w.isReferencedByCount !== undefined) lines.push(`**Cited by:** ${w.isReferencedByCount}`);
  if (w.referencesCount !== undefined) lines.push(`**References:** ${w.referencesCount}`);
  if (w.score !== undefined) lines.push(`**Score:** ${w.score}`);
  if (w.abstract) lines.push(`**Abstract:** ${mdText(w.abstract)}`);
  /**
   * The remaining lists close the block in the order crossref_get_work renders them, each opened
   * by a blank line; the blank line that ends the block closes the last, so the next work's
   * heading is never read into its final bullet.
   */
  for (const section of [
    funderSection(w),
    ...assertionSections(w),
    licenseSection(w),
    linkSection(w),
  ]) {
    if (section) lines.push('', ...section);
  }
  lines.push('');
  return lines;
}
