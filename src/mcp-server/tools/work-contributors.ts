/**
 * @fileoverview The people and organizations a work record names besides its funders — authors,
 * editors, translators, other contributors, and institutions — as output shapes, projections, and
 * Markdown lines.
 *
 * Every person is deposited in one entry shape and shares one schema and one line, and
 * `projectRoles` is the one reading of the roles an entry carries. crossref_get_work pages the
 * authors itself; the other lists are short and it returns them whole. crossref_search_works cuts
 * its lists and names each person alone unless asked for `authorDetails`, when a row carries
 * `projectPerson`. An affiliation and an institution are organizations a publisher may assert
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

/** An entry of any list of people. */
export const ContributorSchema = z
  .object({
    given: z.string().optional().describe('Given (first) name'),
    family: z.string().optional().describe('Family (last) name'),
    suffix: z.string().optional().describe('Name suffix as deposited, e.g. "Jr." or "III"'),
    name: z.string().optional().describe('Name when no given/family split is available'),
    orcid: z.string().optional().describe('ORCID identifier URI'),
    affiliation: z
      .array(
        z
          .object({
            name: z
              .string()
              .optional()
              .describe('Name as deposited. Absent when an identifier was deposited alone.'),
            ror: z.string().optional().describe('ROR identifier, when one was deposited'),
          })
          .describe('Affiliation'),
      )
      .optional()
      .describe('Institutional affiliations'),
    roles: z
      .array(z.string())
      .optional()
      .describe(
        'Role codes as deposited, e.g. "reviewer", "corresponding-author", or the CRediT code "formal-analysis". One that only names this list, such as "author", is left out.',
      ),
    sequence: z.string().optional().describe('Author order role (first, additional)'),
  })
  .describe('Author or contributor');

type Contributor = z.infer<typeof ContributorSchema>;

/** A person without the author order, which a crossref_search_works row does not return. */
export const PersonSchema = ContributorSchema.omit({ sequence: true });

export type Person = z.infer<typeof PersonSchema>;

/** The key of a list of people on a record. */
type PeopleList = 'author' | 'editor' | 'translator' | 'contributor' | 'chair';

/** The lists whose own code repeats the output key an entry is returned under. */
const NAMED_BY_OUTPUT: readonly PeopleList[] = ['author', 'editor', 'translator'];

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

/** The name parts a person's entry deposits, as text. */
export function personName(a: CrossrefAuthor) {
  return {
    ...(a.given && { given: normalizeText(a.given) }),
    ...(a.family && { family: normalizeText(a.family) }),
    ...(a.suffix && { suffix: normalizeText(a.suffix) }),
    ...(a.name && { name: normalizeText(a.name) }),
  };
}

/** A person's name parts as one name, `Harry Y. McSween Jr.`; empty when the entry has none. */
export function fullName(p: Pick<Contributor, 'given' | 'family' | 'suffix' | 'name'>): string {
  return [p.given, p.family, p.suffix, p.name].filter(Boolean).join(' ');
}

/**
 * The roles an entry says beyond the output key it is returned under: the deposited codes in
 * order, each once, less any `null` or blank. `author`, `editor`, and `translator` say nothing on
 * the list each names. `contributors` holds people of several kinds, so every code stays there,
 * and an entry of `chair` says `chair` even when its own `role` does not.
 */
export function projectRoles(a: CrossrefAuthor, list: PeopleList): { roles?: string[] } {
  const codes = (a.role ?? []).flatMap((entry) => (entry?.role?.trim() ? [entry.role] : []));
  if (list === 'chair' && !codes.includes('chair')) codes.unshift('chair');
  const roles = new Set(codes);
  if (NAMED_BY_OUTPUT.includes(list)) roles.delete(list);
  return roles.size > 0 ? { roles: [...roles] } : {};
}

/** Project a person deposited on `list`, author order aside. */
export function projectPerson(a: CrossrefAuthor, list: PeopleList): Person {
  return {
    ...personName(a),
    ...(a.ORCID && { orcid: a.ORCID }),
    ...(a.affiliation?.length && {
      affiliation: a.affiliation.map(normalizeAffiliation),
    }),
    ...projectRoles(a, list),
  };
}

/** Project a person deposited on `list`. Crossref deposits every list in one entry shape. */
export function normalizeContributor(a: CrossrefAuthor, list: PeopleList): Contributor {
  return { ...projectPerson(a, list), ...(a.sequence && { sequence: a.sequence }) };
}

/** An entry of `contributor` or `chair`, with the list it sits in. */
type ContributorEntry = { entry: CrossrefAuthor; list: 'contributor' | 'chair' };

/**
 * The entries `contributors` is made of: those of `contributor`, then those of `chair`. Crossref
 * gives many theses one `contributor` entry holding `role: [null]` and nobody, so an entry with no
 * name, ORCID, affiliation, or role is left out; one with a role and no name is an anonymous
 * reviewer, and stays.
 */
export function contributorEntries(
  raw: Pick<RawCrossrefWork, 'contributor' | 'chair'>,
): ContributorEntry[] {
  return (['contributor', 'chair'] as const)
    .flatMap((list) => (raw[list] ?? []).map((entry) => ({ entry, list })))
    .filter(({ entry, list }) => {
      const { orcid, affiliation, roles, ...name } = projectPerson(entry, list);
      return Boolean(orcid ?? affiliation ?? roles) || fullName(name) !== '';
    });
}

/** A person's line in a Markdown list. */
export function contributorLine(a: Contributor): string {
  const displayName = mdText(fullName(a)) || '(unknown)';
  const orcidPart = a.orcid ? ` [ORCID: ${a.orcid}]` : '';
  const seqPart = a.sequence ? ` (${a.sequence})` : '';
  const rolePart = a.roles ? ` [roles: ${a.roles.map(mdText).join(', ')}]` : '';
  const affPart = a.affiliation?.length
    ? ` — ${a.affiliation.map(affiliationLabel).join(', ')}`
    : '';
  return `- ${displayName}${orcidPart}${seqPart}${rolePart}${affPart}`;
}

/** The output fields of everyone but the authors, spread into a work's output schema. */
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
  contributors: z
    .array(ContributorSchema)
    .optional()
    .describe(
      'People credited in any other role: the reviewer of a peer review, the readers, supervisors, and chairs of a thesis. In the entry shape authors use, with roles saying which. Returned whole and never counted in authorCount. Omitted when the record names none.',
    ),
};

type Editors = {
  editors?: Contributor[] | undefined;
  translators?: Contributor[] | undefined;
  contributors?: Contributor[] | undefined;
};

/** The editors, translators, and other contributors a record deposits, each list whole. */
export function projectEditors(
  raw: Pick<RawCrossrefWork, 'editor' | 'translator' | 'contributor' | 'chair'>,
): Editors {
  const contributors = contributorEntries(raw);
  return {
    ...(raw.editor?.length && {
      editors: raw.editor.map((e) => normalizeContributor(e, 'editor')),
    }),
    ...(raw.translator?.length && {
      translators: raw.translator.map((t) => normalizeContributor(t, 'translator')),
    }),
    ...(contributors.length > 0 && {
      contributors: contributors.map(({ entry, list }) => normalizeContributor(entry, list)),
    }),
  };
}

/** The editors, the translators, then the other contributors, each as a labelled list. */
export function editorSections(w: Editors): string[][] {
  return [
    w.editors && ['**Editors:**', ...w.editors.map(contributorLine)],
    w.translators && ['**Translators:**', ...w.translators.map(contributorLine)],
    w.contributors && ['**Contributors:**', ...w.contributors.map(contributorLine)],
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
