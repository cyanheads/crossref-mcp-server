/**
 * @fileoverview The names crossref_search_works `fields` takes, the output field each fills, and
 * the `rows` cap a selection gets. A name is one entry in one of the two tables below; the input
 * enum, the default selection, the tier, and every list of names in a description or a notice are
 * read from them.
 * @module mcp-server/tools/search-works-fields
 */

import { ROWS_CEILING, SEARCH_WORKS_ROWS_CAP } from '@/mcp-server/tools/page-size.js';
import type { RawCrossrefWork } from '@/services/crossref/types.js';

/**
 * Names a page carries when `fields` names none, each with the output it fills. A raw key
 * the summary's projection starts reading joins this table or the opt-in one in the same change:
 * absent from both, the key reads as absent on every record.
 */
const DEFAULT_FIELDS = {
  DOI: 'doi',
  title: 'title and titles',
  subtitle: 'subtitle and subtitles',
  'original-title': 'originalTitle',
  type: 'type',
  author: 'authors and authorCount',
  editor: 'editors and editorCount',
  contributor: 'contributors and contributorCount',
  chair: 'contributors and contributorCount',
  published: 'published',
  'published-print': 'published',
  'published-online': 'published',
  approved: 'approved',
  'container-title': 'containerTitle and containerTitles',
  event: 'event',
  publisher: 'publisher',
  member: 'memberId',
  'is-referenced-by-count': 'isReferencedByCount',
  'references-count': 'referencesCount',
  score: 'score',
  abstract: 'abstract',
  volume: 'volume',
  issue: 'issue',
  page: 'page',
  'article-number': 'articleNumber',
  ISSN: 'issn',
  ISBN: 'isbn',
  'updated-by': 'updatedBy',
  'update-to': 'updateTo',
} as const satisfies Partial<Record<keyof RawCrossrefWork, string>>;

/**
 * Names a page carries only when `fields` names them, so a page that never asked for them keeps
 * its size. `holds` is the phrase the tool description lists the name under.
 */
const OPT_IN_FIELDS = {
  funder: {
    fills: 'funders and funderCount',
    holds: 'funding acknowledgements with their award numbers',
  },
  license: { fills: 'licenses', holds: 'license terms' },
  link: { fills: 'links', holds: 'registered full-text links' },
  'clinical-trial-number': {
    fills: 'clinicalTrialNumbers',
    holds: 'clinical trial registrations',
  },
  assertion: {
    fills: 'assertions',
    holds: 'Crossmark assertions such as article history and ethics statements',
  },
  relation: {
    fills: 'relations',
    holds: 'related identifiers such as preprints, versions, and reviews',
  },
  created: { fills: 'created', holds: 'registration times' },
  deposited: { fills: 'deposited', holds: 'last-deposit times' },
} as const satisfies Partial<Record<keyof RawCrossrefWork, { fills: string; holds: string }>>;

type OptInName = keyof typeof OPT_IN_FIELDS;
export type SelectName = keyof typeof DEFAULT_FIELDS | OptInName;

/** The selection of a page whose `fields` is omitted or empty. */
const DEFAULT_SELECTION = Object.keys(DEFAULT_FIELDS) as readonly SelectName[];
/** The names returned only when named. */
export const OPT_IN_SELECTION = Object.keys(OPT_IN_FIELDS) as readonly OptInName[];
/**
 * Every name `fields` accepts. Crossref lists 59 select names on `/works`; one outside this set
 * would be fetched and then dropped by the projection, which no response surface could report.
 */
export const SELECTABLE_FIELDS: readonly SelectName[] = [...DEFAULT_SELECTION, ...OPT_IN_SELECTION];

/**
 * The names that hold a selection to `SEARCH_WORKS_ROWS_CAP`: free text a record can deposit at
 * any length, with no per-work limit. Every other list that runs long is cut per work (the people
 * and `funder`) or stays short, so any other selection takes Crossref's full page.
 */
export const FREE_TEXT_FIELDS: readonly SelectName[] = ['abstract', 'assertion'];

/**
 * The two names that fill `contributors`. Either one selects both: a record can hold people in only
 * one of them, and a page that read one alone would count its people as all there are.
 */
const CONTRIBUTOR_FIELDS = ['contributor', 'chair'] as const satisfies readonly SelectName[];

/** The names a page carries for this `fields`, and the most `rows` it takes. */
export function resolveSelection(fields: readonly SelectName[] | undefined): {
  names: readonly SelectName[];
  rowsCap: number;
} {
  const asked = fields?.length ? fields : DEFAULT_SELECTION;
  const names = CONTRIBUTOR_FIELDS.some((name) => asked.includes(name))
    ? [...asked, ...CONTRIBUTOR_FIELDS.filter((name) => !asked.includes(name))]
    : asked;
  const freeText = FREE_TEXT_FIELDS.some((name) => names.includes(name));
  return { names, rowsCap: freeText ? SEARCH_WORKS_ROWS_CAP : ROWS_CEILING };
}

/** `a`, `a and b`, `a, b, and c`. */
export function listOf(names: readonly string[], conjunction: 'and' | 'or' = 'and'): string {
  if (names.length < 3) return names.join(` ${conjunction} `);
  return `${names.slice(0, -1).join(', ')}, ${conjunction} ${names.at(-1)}`;
}

/** `DOI → doi, title → title and titles, …`; names filling the same output share an entry. */
export const FIELD_OUTPUTS = (() => {
  const outputs = [
    ...Object.entries(DEFAULT_FIELDS),
    ...Object.entries(OPT_IN_FIELDS).map(([name, { fills }]) => [name, fills] as const),
  ];
  const namesByOutput = new Map<string, string[]>();
  for (const [name, output] of outputs) {
    namesByOutput.set(output, [...(namesByOutput.get(output) ?? []), name]);
  }
  return [...namesByOutput].map(([output, names]) => `${names.join(' / ')} → ${output}`).join(', ');
})();

/** What each opt-in name returns: `license terms (license), …`. */
export const OPT_IN_HOLDINGS = listOf(
  Object.entries(OPT_IN_FIELDS).map(([name, { holds }]) => `${holds} (${name})`),
);
