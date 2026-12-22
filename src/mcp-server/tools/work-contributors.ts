/**
 * @fileoverview The people and organizations a work record names besides its funders — authors,
 * editors, translators, and institutions — as output shapes, projections, and Markdown lines.
 *
 * Authors, editors, and translators are deposited in one entry shape and share one schema and one
 * line. crossref_get_work pages the authors itself; editors and translators are short lists it
 * returns whole. An affiliation and an institution are organizations a publisher may assert
 * through the ROR registry instead of by name, so each is projected with the identifier standing
 * in for the name it lacks, on both surfaces, rather than as a blank entry.
 * @module mcp-server/tools/work-contributors
 */

import { z } from '@cyanheads/mcp-ts-core';
import { mdText } from '@/mcp-server/tools/markdown-text.js';
import { rorId, UNNAMED } from '@/mcp-server/tools/work-funders-licenses-links.js';
import { normalizeNonEmptyTexts, normalizeText } from '@/services/crossref/markup-text.js';
import type {
  CrossrefAffiliation,
  CrossrefAuthor,
  CrossrefInstitution,
  RawCrossrefWork,
} from '@/services/crossref/types.js';

/** An author, editor, or translator entry. */
export const ContributorSchema = z
  .object({
    given: z.string().optional().describe('Given (first) name'),
    family: z.string().optional().describe('Family (last) name'),
    name: z.string().optional().describe('Name when no given/family split is available'),
    orcid: z.string().optional().describe('ORCID identifier URI'),
    affiliation: z
      .array(
        z
          .object({
            name: z
              .string()
              .optional()
              .describe(
                'Affiliation name as deposited. Absent when the publisher asserted the organization by identifier alone, where ror carries it instead.',
              ),
            ror: z
              .string()
              .optional()
              .describe(
                'ROR identifier for the affiliated organization, when the deposit carries one. It is the whole identity of an affiliation deposited without a name.',
              ),
          })
          .describe('Affiliation'),
      )
      .optional()
      .describe('Institutional affiliations'),
    sequence: z.string().optional().describe('Author order role (first, additional)'),
  })
  .describe('Author or contributor');

type Contributor = z.infer<typeof ContributorSchema>;

/**
 * How an affiliation reads inside an author's line. A ROR stands in for a name the deposit does
 * not carry and trails one it does — the same rule the funder line follows, spelled with
 * parentheses because these are joined into a comma-separated run rather than given a line each.
 * The identifier reaches `content[]` either way: a name that hid it would leave a reader of that
 * surface unable to resolve an organization `structuredContent` identifies.
 */
function affiliationLabel(af: { name?: string | undefined; ror?: string | undefined }): string {
  if (af.name === undefined) return af.ror ?? UNNAMED;
  return af.ror ? `${mdText(af.name)} (${af.ror})` : mdText(af.name);
}

/** Project an affiliation. Same shape of absence as a funder, and the same identifier behind it. */
function normalizeAffiliation(af: CrossrefAffiliation) {
  const ror = rorId(af.id);
  return {
    ...(af.name !== undefined && { name: normalizeText(af.name) }),
    ...(ror !== undefined && { ror }),
  };
}

/** The name parts an author, editor, or translator entry deposits, as text. */
export function personName(a: CrossrefAuthor) {
  return {
    ...(a.given && { given: normalizeText(a.given) }),
    ...(a.family && { family: normalizeText(a.family) }),
    ...(a.name && { name: normalizeText(a.name) }),
  };
}

/**
 * Project an author, editor, or translator. Crossref deposits all three in one entry shape, plus a
 * `role` on each that restates which array it sits in, so the role is dropped and the field name
 * says it.
 */
export function normalizeContributor(a: CrossrefAuthor): Contributor {
  return {
    ...personName(a),
    ...(a.ORCID && { orcid: a.ORCID }),
    ...(a.affiliation?.length && {
      affiliation: a.affiliation.map(normalizeAffiliation),
    }),
    ...(a.sequence && { sequence: a.sequence }),
  };
}

/** An author's, editor's, or translator's line in a Markdown list. */
export function contributorLine(a: Contributor): string {
  const nameParts = [a.given, a.family, a.name].filter(Boolean);
  const displayName = nameParts.length ? mdText(nameParts.join(' ')) : '(unknown)';
  const orcidPart = a.orcid ? ` [ORCID: ${a.orcid}]` : '';
  const seqPart = a.sequence ? ` (${a.sequence})` : '';
  const affPart = a.affiliation?.length
    ? ` — ${a.affiliation.map(affiliationLabel).join(', ')}`
    : '';
  return `- ${displayName}${orcidPart}${seqPart}${affPart}`;
}

/** The editor and translator output fields, spread into a work's output schema. */
export const editorFields = {
  editors: z
    .array(ContributorSchema)
    .optional()
    .describe(
      'Editors of the work, or of the book or proceedings containing it, in the entry shape authors use. Returned whole — never paged by offset and limit, and never counted in authorCount. Omitted when the record deposits none.',
    ),
  translators: z
    .array(ContributorSchema)
    .optional()
    .describe(
      'Translators of the work, in the entry shape authors use. Returned whole, as editors are. Omitted when the record deposits none.',
    ),
};

type Editors = {
  editors?: Contributor[] | undefined;
  translators?: Contributor[] | undefined;
};

/** The editors and translators a record deposits, each list whole. */
export function projectEditors(raw: Pick<RawCrossrefWork, 'editor' | 'translator'>): Editors {
  return {
    ...(raw.editor?.length && { editors: raw.editor.map(normalizeContributor) }),
    ...(raw.translator?.length && { translators: raw.translator.map(normalizeContributor) }),
  };
}

/** The editors, then the translators, each as a labelled list. */
export function editorSections(w: Editors): string[][] {
  return [
    w.editors && ['**Editors:**', ...w.editors.map(contributorLine)],
    w.translators && ['**Translators:**', ...w.translators.map(contributorLine)],
  ].filter((section) => section !== undefined);
}

const InstitutionSchema = z
  .object({
    name: z
      .string()
      .optional()
      .describe(
        'Institution name as deposited. Absent when the deposit identifies the institution by identifier alone, where ror carries it when that identifier is a ROR.',
      ),
    ror: z
      .string()
      .optional()
      .describe(
        'ROR identifier for the institution, when the deposit carries one. It is the whole identity of an institution deposited without a name.',
      ),
    place: z.array(z.string()).optional().describe('Places as deposited, such as a city'),
    department: z
      .array(z.string())
      .optional()
      .describe('Departments, faculties, or schools as deposited'),
    acronym: z.array(z.string()).optional().describe('Acronyms as deposited'),
  })
  .describe('Institution');

type Institution = z.infer<typeof InstitutionSchema>;

/** The institutions output field, spread into a work's output schema. */
export const institutionFields = {
  institutions: z
    .array(InstitutionSchema)
    .optional()
    .describe(
      'Institutions the record names, in deposited order — the awarding institution of a thesis, the server a preprint was posted to, the laboratories behind a report — read wherever deposited, whatever the work type. Distinct from publisher, which for many theses names a library or repository and for many preprints the platform company. Omitted when the record deposits none.',
    ),
};

/**
 * Project an institution: an affiliation's name and ROR, plus the place, department, and acronym
 * lists Crossref deposits beside them, each omitted when absent or deposited empty. An entry
 * carrying none of these stays in the list, as an affiliation does, so the deposited count and
 * order survive.
 */
function normalizeInstitution(inst: CrossrefInstitution) {
  const place = normalizeNonEmptyTexts(inst.place);
  const department = normalizeNonEmptyTexts(inst.department);
  const acronym = normalizeNonEmptyTexts(inst.acronym);
  return {
    ...normalizeAffiliation(inst),
    ...(place !== undefined && { place }),
    ...(department !== undefined && { department }),
    ...(acronym !== undefined && { acronym }),
  };
}

/** Every institution a record names, in deposited order. */
export function projectInstitutions(raw: Pick<RawCrossrefWork, 'institution'>): {
  institutions?: Institution[];
} {
  return raw.institution?.length ? { institutions: raw.institution.map(normalizeInstitution) } : {};
}

/**
 * An institution's line: its name, or the ROR or absence that stands in for one, the way an
 * affiliation reads — then each list it deposits, labelled, since a bare place and a bare
 * department are not told apart by a reader.
 */
export function institutionLine(inst: Institution): string {
  const details = [
    inst.place && `place: ${inst.place.map(mdText).join(', ')}`,
    inst.department && `department: ${inst.department.map(mdText).join(', ')}`,
    inst.acronym && `acronym: ${inst.acronym.map(mdText).join(', ')}`,
  ].filter((detail) => detail !== undefined);
  const tail = details.length > 0 ? ` — ${details.join('; ')}` : '';
  return `**Institution:** ${affiliationLabel(inst)}${tail}`;
}
