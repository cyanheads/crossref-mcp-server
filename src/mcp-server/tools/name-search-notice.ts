/**
 * @fileoverview What crossref_search_journals and crossref_search_funders say about how a name
 * search went: the respelling that matched, the records bearing the exact name below the page, the
 * search that matched nothing, and the refusal to pick one record of several. Worded once, so the
 * two tools say the same thing the same way. Also the `content[]` rendering of the `notice` these
 * sentences share with the tools' own.
 * @module mcp-server/tools/name-search-notice
 */

import { mdText, mdTextAtLineStart } from '@/mcp-server/tools/markdown-text.js';
import { collapseWhitespace } from '@/services/crossref/markup-text.js';
import {
  type ExactMatch,
  funderEntry,
  journalEntry,
  type ListSearchResult,
  type NameEntry,
  type Respelling,
} from '@/services/crossref/name-search.js';

/** What the two tools search by name. */
export type NamedKind = 'journal' | 'funder';

/** What each kind of record is called in a sentence, and the input that looks one up. */
const WORDS = {
  journal: {
    many: 'journals',
    name: 'title',
    written: 'write "Journal", not "J"',
    named: 'titled',
    unnamed: '(untitled)',
    idInput: 'issn',
    idLabel: 'ISSN ',
    ids: 'ISSNs',
    noId: 'no ISSN registered',
    works: 'its works',
    entry: journalEntry,
    candidate: (name: string, id: string | undefined) => ({
      title: name,
      ...(id !== undefined && { issn: id }),
    }),
  },
  funder: {
    many: 'funders',
    name: 'name',
    written: 'write "National", not "Natl"',
    named: 'named',
    unnamed: '(unnamed)',
    idInput: 'funder_doi',
    idLabel: '',
    ids: 'registry IDs',
    noId: 'no registry ID',
    works: 'its funded works',
    entry: funderEntry,
    candidate: (name: string, id: string | undefined) => ({
      name,
      ...(id !== undefined && { id }),
    }),
  },
} as const;

/** A name or query inside a sentence, on one line whatever the caller typed. */
const quoted = (text: string) => `"${collapseWhitespace(text)}"`;

/**
 * The sentences a page owes to the search behind it: the respelling that matched, then the records
 * bearing the exact name. None for an ID lookup, an unfiltered listing, or a page that answers the
 * query as typed on its own.
 */
export function nameSearchNotices(
  kind: NamedKind,
  query: string | undefined,
  { totalResults, respelling, exact }: ListSearchResult<unknown>,
): string[] {
  if (query === undefined) return [];
  const { many, named, idInput } = WORDS[kind];
  const notices: string[] = [];
  if (respelling?.kind === 'matched') notices.push(respellingSentence(kind, query, respelling));
  if (exact?.kind === 'none') {
    notices.push(
      `None of the ${totalResults} ${many} that matched is ${named} exactly ${quoted(query)}.`,
    );
  }
  if (exact?.kind === 'found') {
    const reachable = exact.matches.filter((match) => match.id !== undefined);
    const unreachable = exact.matches.filter((match) => match.id === undefined);
    if (reachable.length > 0) {
      notices.push(
        `${exactList(kind, reachable)} — pass ${idInput} to read ${reachable.length === 1 ? 'it' : 'one'}.`,
      );
    }
    if (unreachable.length > 0) notices.push(`${exactList(kind, unreachable)}.`);
  }
  return notices;
}

/**
 * Notice text for a name search whose total is 0: what was searched, and what a match needs. A word
 * matches the beginnings of other words, but Crossref tries only some of the words a short one
 * begins (`J` misses "Journal", `Inter` misses "International"), so an abbreviated name can miss.
 */
export function noMatchNotice(kind: NamedKind, { respelling }: ListSearchResult<unknown>): string {
  const { many, name, written } = WORDS[kind];
  const sentences = [`No ${many} matched the query.`];
  if (respelling && respelling.kind !== 'matched' && respelling.tried.length > 0) {
    sentences.push(`${respelling.tried.map(quoted).join(' and ')} matched nothing either.`);
  }
  sentences.push(
    respelling?.kind === 'unchecked'
      ? `${quoted(respelling.query)}, the same ${name} respelled, could not be checked because Crossref did not answer, so it may still match. Call again to check it.`
      : `Accents and apostrophes must match the registered ${name}, and an abbreviation may not match the word it stands for: ${written}. A shorter ${name} matches more ${many}.`,
  );
  return sentences.join(' ');
}

/**
 * The refusal to choose among several matches, for `ambiguous_journal` and `ambiguous_funder`: the
 * page's records and every record bearing the exact name, each with the ID to call again with, in
 * the message and in the error data alike. A client reading only `content[]` sees the message
 * alone. In the data, `match` marks a candidate bearing the exact name and gives its position.
 */
export function ambiguousMatch(
  kind: NamedKind,
  query: string | undefined,
  { items, totalResults, respelling, exact }: ListSearchResult<unknown>,
): { message: string; data: { candidates: Record<string, unknown>[]; matchedTotal: number } } {
  const { many, name: label, ids, idInput, noId, unnamed, works, entry, candidate } = WORDS[kind];
  const bearing = new Map(
    exact?.kind === 'found' ? exact.matches.map((match) => [match.position, match]) : [],
  );
  const toCandidate = ({ name = unnamed, id }: Pick<NameEntry, 'name' | 'id'>, at: number) => {
    const match = bearing.get(at);
    return {
      ...candidate(name, id),
      ...(match && { match: at }),
      ...(match?.alternateName !== undefined && { alternateName: match.alternateName }),
    };
  };
  const page = items.map(entry);
  const belowPage = [...bearing.values()].filter((match) => match.position > page.length);
  // The page is one part of the matches: giving its length as the number matched would hide that
  // the record the caller wants may not be listed.
  const partial = page.length < totalResults;
  const listed = page.map(({ name = unnamed, id }) => `"${name}" (${id ?? noId})`).join(', ');
  const sentences = [
    ...(query !== undefined && respelling?.kind === 'matched'
      ? [respellingSentence(kind, query, respelling)]
      : []),
    `include_works requires an unambiguous ${kind}. The query matched ${totalResults} ${many}${partial ? `; this page lists ${page.length}` : ''}: ${listed}.`,
    ...(bearing.size > 0 ? [`Exact ${label}: ${exactList(kind, [...bearing.values()])}.`] : []),
    `Re-run with ${idInput} set to one of those ${ids}${partial ? `, or narrow the query if the ${kind} you want is not among them,` : ''} to fetch ${works}.`,
  ];
  return {
    message: sentences.join(' '),
    data: {
      candidates: [
        ...page.map((record, i) => toCandidate(record, i + 1)),
        ...belowPage.map((match) => toCandidate(match, match.position)),
      ],
      matchedTotal: totalResults,
    },
  };
}

/**
 * The whole `notice` as `content[]` carries it, for both definitions' `enrichmentTrailer`. The
 * framework quotes a notice as live Markdown, where the asterisks of a deposited title such as
 * `Radiation Oncology*Biology*Physics` are consumed as emphasis, so the text is escaped here and
 * reaches `structuredContent` as it is. The `"*"` that starts a cursor walk is a value to send
 * back, and is shown as a code span because an escaped one would be copied with its backslash.
 */
export function renderNotice(notice: string): string {
  return notice
    .split(/\r\n|\r|\n/)
    .map((line) => {
      const [start = '', ...rest] = line.split('"*"');
      return start === '' && rest.length === 0
        ? '>'
        : `> ${[mdTextAtLineStart(start), ...rest.map(mdText)].join('"`*`"')}`;
    })
    .join('\n');
}

/** Which respelling answered, and the spellings whose records it leaves out. */
function respellingSentence(
  kind: NamedKind,
  query: string,
  respelling: Extract<Respelling, { kind: 'matched' }>,
): string {
  const searched = `${quoted(query)} matched nothing as typed, so ${quoted(respelling.query)} was searched.`;
  if (respelling.apart.length === 0) return searched;
  const names = { journal: 'Titles', funder: 'Names' }[kind];
  return `${searched} ${names} registered as ${respelling.apart.map(quoted).join(' or ')} are listed separately.`;
}

/** Each record bearing the exact name, with the ID that looks it up and where it ranks. */
function exactList(kind: NamedKind, matches: readonly ExactMatch[]): string {
  const { idLabel, noId, unnamed } = WORDS[kind];
  return matches
    .map(({ name = unnamed, id, position, alternateName }) => {
      const known = id === undefined ? noId : `${idLabel}${id}`;
      const alternate = alternateName === undefined ? '' : `, alternate name "${alternateName}"`;
      return `"${name}" (${known}${alternate}) is match ${position}`;
    })
    .join(', ');
}
