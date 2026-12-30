/**
 * @fileoverview One work on a crossref_search_works page: the output schema, the projection of a
 * Crossref record onto it, and its Markdown block. The pieces a row shares with crossref_get_work
 * — titles, dates, locators, update links, funders, licenses, links, trial numbers, assertions,
 * relations — come from the `work-*` modules, so both tools name, describe, and render them alike.
 * People are named alone, a contributor with its roles; with `authorDetails` each carries what
 * crossref_get_work returns but the author order.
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
import {
  contributorEntries,
  contributorLine,
  fullName,
  type Person,
  PersonSchema,
  personName,
  projectPerson,
  projectRoles,
} from '@/mcp-server/tools/work-contributors.js';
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
  containerNames,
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
        'Author list for this work, capped at authorLimit: names, and with authorDetails the orcid, affiliation, and roles deposited for each. Omitted when the record deposits no author field.',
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
        'Editors of the work, or of the book or proceedings containing it, capped at authorLimit and detailed by authorDetails like the authors. Omitted when the record deposits none.',
      ),
    editorCount: z
      .number()
      .optional()
      .describe(
        'Total number of editors deposited for this work, before the authorLimit cap. Greater than the length of editors when the cap cut the list; raise authorLimit, or pass the doi of this work to crossref_get_work for the whole list.',
      ),
    contributors: z
      .array(PersonSchema.describe('Contributor'))
      .optional()
      .describe(
        'People credited in any other role: the reviewer of a peer review, the readers, supervisors, and chairs of a thesis, the chairs of a conference. Translators are the exception: crossref_get_work alone returns them. Roles are always returned; authorLimit caps the list and authorDetails adds orcid and affiliation, as for the authors. Omitted when the record names none.',
      ),
    contributorCount: z
      .number()
      .optional()
      .describe(
        'Total number of contributors, before the authorLimit cap; crossref_get_work returns them all.',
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

/** What a page asks of each row. */
type SummaryOptions = {
  selection: readonly SelectName[];
  authorLimit: number;
  authorDetails: boolean;
  funderLimit: number;
};

/** The first `authorLimit` of a record's authors or editors: whole with `authorDetails`, else by name. */
function firstPeople(
  deposited: readonly CrossrefAuthor[],
  list: 'author' | 'editor',
  { authorLimit, authorDetails }: SummaryOptions,
): Person[] {
  return deposited
    .slice(0, authorLimit)
    .map((entry) => (authorDetails ? projectPerson(entry, list) : personName(entry)));
}

/** Project a Crossref record onto the summary, with its per-work lists cut at their limits. */
export function projectWorkSummary(record: RawCrossrefWork, opts: SummaryOptions): WorkSummary {
  const raw = cutToSelection(record, opts.selection);
  const published = resolveWorkSummaryDate(raw);
  const publisher = normalizeNonEmptyText(raw.publisher);
  // Crossref sends `relation: {}` on a record that relates to nothing.
  const relations = raw.relation ? groupRelations(raw.relation) : [];
  const contributors = contributorEntries(raw);
  return {
    doi: raw.DOI,
    ...projectTitles(raw),
    ...projectSubtitle(raw),
    ...(raw.type != null && { type: raw.type }),
    ...(raw.author && {
      authorCount: raw.author.length,
      authors: firstPeople(raw.author, 'author', opts),
    }),
    ...(raw.editor?.length && {
      editorCount: raw.editor.length,
      editors: firstPeople(raw.editor, 'editor', opts),
    }),
    ...(contributors.length > 0 && {
      contributorCount: contributors.length,
      contributors: contributors
        .slice(0, opts.authorLimit)
        .map(({ entry, list }) =>
          opts.authorDetails
            ? projectPerson(entry, list)
            : { ...personName(entry), ...projectRoles(entry, list) },
        ),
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

/** A person inside a line of people: the name, then any roles; nothing for an author with neither. */
function personLabel(p: Person): string {
  const name = mdText(fullName(p));
  return p.roles ? `${name || '(unknown)'} (${p.roles.map(mdText).join(', ')})` : name;
}

/**
 * Whether a page carries what only `authorDetails` returns: an ORCID or affiliation on anyone, or
 * roles on an author or editor. `format()` is handed the result and never the input, so the layout
 * is read off the page. One that asked and found nothing deposited holds the same data as one that
 * did not ask, and reads the same.
 */
export function carriesAuthorDetails(works: readonly WorkSummary[]): boolean {
  const isLocated = (p: Person) => p.orcid !== undefined || p.affiliation !== undefined;
  return works.some(
    (w) =>
      [w.authors, w.editors].some((people) =>
        people?.some((p) => isLocated(p) || p.roles !== undefined),
      ) || w.contributors?.some(isLocated),
  );
}

/**
 * A work's authors, editors, and contributors, each list saying how to get the rest when it was
 * cut. Names alone share a line; `onePerLine` gives each person crossref_get_work's line, in lists
 * opened and closed by a blank line so the next field is never read into the last bullet.
 */
function peopleLines(w: WorkSummary, onePerLine: boolean): string[] {
  const lines: string[] = [];
  for (const { label, people, count, route } of [
    { label: 'Authors', people: w.authors, count: w.authorCount, route: 'to page the rest' },
    { label: 'Editors', people: w.editors, count: w.editorCount, route: 'for the whole list' },
    {
      label: 'Contributors',
      people: w.contributors,
      count: w.contributorCount,
      route: 'for the whole list',
    },
  ]) {
    if (!people?.length) continue;
    const total = count ?? people.length;
    const cut =
      total > people.length
        ? `showing ${people.length} of ${total}; call crossref_get_work with doi ${w.doi} ${route}`
        : '';
    if (onePerLine) {
      lines.push('', `**${label}:**${cut && ` ${cut}`}`, ...people.map(contributorLine));
    } else {
      const names = people.map(personLabel).filter(Boolean).join(', ');
      lines.push(`**${label}:** ${names}${cut && ` — ${cut}`}`);
    }
  }
  if (onePerLine && lines.length > 0) lines.push('');
  return lines;
}

/**
 * A work's Markdown block, closed by the blank line that ends its last list. `onePersonPerLine` is
 * `carriesAuthorDetails` for the page the work is on.
 */
export function workSummaryLines(w: WorkSummary, onePersonPerLine: boolean): string[] {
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
  const containers = containerNames(w);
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
  lines.push(...peopleLines(w, onePersonPerLine));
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
