/**
 * @fileoverview What crossref_search_journals and crossref_search_funders say about how a name
 * search went: the respelling that matched, the records bearing the exact name below the page, what
 * the other spellings of the name's apostrophe hold, the search that matched nothing, and the
 * refusal to pick one record of several. crossref_get_member says the same of its own name search.
 * Worded once, so the tools say the same thing the same way. Also the `content[]`
 * rendering of the `notice` these sentences share with the tools' own.
 * @module mcp-server/tools/name-search-notice
 */

import { mdText, mdTextAtLineStart } from '@/mcp-server/tools/markdown-text.js';
import { collapseWhitespace } from '@/services/crossref/markup-text.js';
import type { ExactMatch, OtherSpelling } from '@/services/crossref/name-checks.js';
import { hasApostrophe } from '@/services/crossref/name-query.js';
import {
  funderEntry,
  journalEntry,
  memberEntry,
  type NameEntry,
} from '@/services/crossref/name-records.js';
import type { ListSearchResult } from '@/services/crossref/name-search.js';

/** The records with a works list, which the two search tools find by name. */
export type NamedKind = 'journal' | 'funder';

/** Every kind of record found by name. */
type SearchedKind = NamedKind | 'member';

/** What a refusal shows of a record. */
type Listed = Pick<NameEntry, 'name' | 'id' | 'totalDois'>;

type Candidate = { name: string; id: string | undefined; totalDois?: number | undefined };

/** What each kind of record is called in a sentence, and the input that looks one up. */
const WORDS = {
  journal: {
    many: 'journals',
    name: 'title',
    names: 'Titles',
    written: 'write "Journal", not "J"',
    named: 'titled',
    unnamed: '(untitled)',
    idInput: 'issn',
    idLabel: 'ISSN ',
    ids: 'ISSNs',
    noId: 'no ISSN registered',
    noneHasId:
      'None of those has an ISSN registered, so none has a works list to fetch: narrow the query, or call crossref_search_works with queryContainerTitle set to the journal title.',
    needsOne: 'include_works requires an unambiguous journal. ',
    purpose: 'to fetch its works',
    entry: journalEntry,
    candidate: ({ name, id }: Candidate) => ({
      title: name,
      ...(id !== undefined && { issn: id }),
    }),
  },
  funder: {
    many: 'funders',
    name: 'name',
    names: 'Names',
    written: 'write "National", not "Natl"',
    named: 'named',
    unnamed: '(unnamed)',
    idInput: 'funder_doi',
    idLabel: '',
    ids: 'registry IDs',
    noId: 'no registry ID',
    noneHasId: 'None of those has a registry ID to re-run with: narrow the query.',
    needsOne: 'include_works requires an unambiguous funder. ',
    purpose: 'to fetch its funded works',
    entry: funderEntry,
    candidate: ({ name, id }: Candidate) => ({
      name,
      ...(id !== undefined && { id }),
    }),
  },
  member: {
    many: 'members',
    name: 'name',
    names: 'Names',
    written: 'write "University", not "Univ"',
    named: 'named',
    unnamed: '(unnamed)',
    idInput: 'member_id',
    idLabel: '',
    ids: 'member IDs',
    noId: 'no member ID',
    noneHasId: 'None of those has a member ID to re-run with: narrow the query.',
    needsOne: '',
    purpose: 'to read its record',
    entry: memberEntry,
    candidate: ({ name, id, totalDois }: Candidate) => ({
      ...(id !== undefined && { id: Number(id) }),
      name,
      ...(totalDois !== undefined && { totalDois }),
    }),
  },
} as const;

/** One spelling Crossref answered for. */
type ReadSpelling = Extract<OtherSpelling, { kind: 'read' }>;

/** A name or query inside a sentence, on one line whatever the caller typed. */
const quoted = (text: string) => `"${collapseWhitespace(text)}"`;

const AND = new Intl.ListFormat('en', { type: 'conjunction' });
const OR = new Intl.ListFormat('en', { type: 'disjunction' });

const counted = (kind: SearchedKind, count: number) =>
  `${count} ${count === 1 ? kind : WORDS[kind].many}`;

/**
 * The sentences a page owes to the search behind it: the respelling that matched, the records
 * bearing the exact name, then what the other spellings of the name hold and which of them went
 * unread. None for an ID lookup, an unfiltered listing, or a page that answers the query as typed
 * on its own.
 */
export function nameSearchNotices(
  kind: SearchedKind,
  query: string | undefined,
  { totalResults, respelling, exact, spellings = [] }: ListSearchResult<unknown>,
): string[] {
  if (query === undefined) return [];
  const { named } = WORDS[kind];
  const notices: string[] = [];
  let matched = query;
  if (respelling?.kind === 'matched') {
    matched = respelling.query;
    notices.push(respelledSentence(query, matched));
  }
  if (exact?.kind === 'none') {
    // Where another spelling can hold more records, the claim covers the one that was searched.
    const searched =
      spellings.length === 0
        ? `that matched is ${named} exactly ${quoted(query)}`
        : `that ${quoted(matched)} matched is ${named} exactly ${matched === query ? 'that' : quoted(query)}`;
    notices.push(`None of the ${counted(kind, totalResults)} ${searched}.`);
  }
  if (exact?.kind === 'found') notices.push(...exactSentences(kind, exact.matches));
  return [
    ...notices,
    ...spellings.filter(addsRecords).flatMap((other) => heldSentences(kind, other)),
    ...uncheckedSentences(kind, spellings),
    ...unreadSentences(kind, spellings),
  ];
}

/**
 * Notice text for a name search whose total is 0: what was searched, and what a match needs. A word
 * matches the beginnings of other words, but Crossref tries only some of the words a short one
 * begins (`J` misses "Journal", `Inter` misses "International"), so an abbreviated name can miss.
 * An apostrophe is only worth advice when the query has none: one it has was tried every way.
 */
export function noMatchNotice(
  kind: SearchedKind,
  query: string | undefined,
  { respelling }: ListSearchResult<unknown>,
): string {
  const { many, name, written } = WORDS[kind];
  const sentences = [`No ${many} matched the query.`];
  if (respelling && respelling.kind !== 'matched' && respelling.tried.length > 0) {
    sentences.push(`${AND.format(respelling.tried.map(quoted))} matched nothing either.`);
  }
  if (respelling?.kind === 'unchecked') {
    const { query: form, untried } = respelling;
    sentences.push(
      untried.length === 0
        ? `${quoted(form)}, the same ${name} respelled, could not be checked because Crossref gave no usable answer in time, so it may still match. Call again to check it.`
        : `${quoted(form)}, the same ${name} respelled, could not be checked because Crossref gave no usable answer in time, and ${AND.format(untried.map(quoted))} ${untried.length === 1 ? 'was' : 'were'} not tried after it, so one of them may still match. Call again to check them.`,
    );
  } else {
    const exacting =
      query !== undefined && hasApostrophe(query) ? 'Accents' : 'Accents and apostrophes';
    sentences.push(
      `${exacting} must match the registered ${name}, and an abbreviation may not match the word it stands for: ${written}. A shorter ${name} matches more ${many}.`,
    );
  }
  return sentences.join(' ');
}

/**
 * The refusal to choose among several matches, for `ambiguous_journal`, `ambiguous_funder`, and
 * `ambiguous_member`: the page's records, those another spelling of the name holds when the query
 * matched one alone, and every record bearing the exact name, each with the ID to call again with,
 * in the message and in the error data alike. A client reading only `content[]` sees the message
 * alone. Another spelling's list is held to the caller's `rows`, as the page is, and to the exact
 * names past them.
 * In the data, `match` marks a candidate bearing the exact name and gives its position, and `query`
 * the other spelling whose list holds the candidate.
 */
export function ambiguousMatch(
  kind: SearchedKind,
  query: string | undefined,
  { items, totalResults, respelling, exact, spellings = [] }: ListSearchResult<unknown>,
  rows: number,
): {
  message: string;
  data: {
    candidates: Record<string, unknown>[];
    matchedTotal: number;
    recovery?: { hint: string };
  };
} {
  const {
    name: label,
    ids,
    idInput,
    noId,
    noneHasId,
    unnamed,
    needsOne,
    purpose,
    entry,
    candidate,
  } = WORDS[kind];
  const toCandidate = (
    { name = unnamed, id, totalDois }: Listed,
    exactMatch: ExactMatch | undefined,
    spelling?: string,
  ) => ({
    ...candidate({ name, id, totalDois }),
    ...(exactMatch && { match: exactMatch.position }),
    ...(exactMatch?.alternateName !== undefined && { alternateName: exactMatch.alternateName }),
    ...(spelling !== undefined && { query: spelling }),
  });
  const listOf = (records: readonly Listed[]) =>
    records
      .map(({ name = unnamed, id, totalDois }) => {
        const size =
          totalDois === undefined ? '' : `, ${totalDois} ${totalDois === 1 ? 'DOI' : 'DOIs'}`;
        return `"${name}" (${id ?? noId}${size})`;
      })
      .join(', ');

  const page = items.map(entry);
  const exactInList = exact?.kind === 'found' ? exact.matches : [];
  const isPartialPage = page.length < totalResults;
  /**
   * A lone match is refused because of what the other spellings hold, so their records are listed.
   * A query that matched several has its page to choose from, and theirs are counted.
   */
  const listsOthers = totalResults === 1;
  const others = spellings.filter(addsRecords).map((other) => {
    const first = listsOthers ? other.records.slice(0, rows) : [];
    const listed = new Set(first.map(({ position }) => position));
    return {
      ...other,
      shown: [...first, ...other.exact.filter(({ position }) => !listed.has(position))],
    };
  });
  const exactElsewhere = others.flatMap((other) => exactList(kind, other.exact, other.query));
  const exactNames = [...exactList(kind, exactInList), ...exactElsewhere];
  // A length given as the number matched would hide that the record the caller wants may not be
  // listed.
  const isPartial =
    isPartialPage ||
    others.some((other) => other.repeats + other.shown.length < other.totalResults) ||
    spellings.some((other) => other.kind === 'unanswered');

  /** Whether a record this lists can be called again for: a journal can have no ISSN registered. */
  const everyListed = [...page, ...exactInList, ...others.flatMap(({ shown }) => shown)];
  const isReachable = everyListed.some(({ id }) => id !== undefined);

  const sentences = [
    ...(query !== undefined && respelling?.kind === 'matched'
      ? [respelledSentence(query, respelling.query)]
      : []),
    `${needsOne}The query matched ${counted(kind, totalResults)}${isPartialPage ? `; this page lists ${page.length}` : ''}: ${listOf(page)}.`,
    ...others.map((other) =>
      listsOthers
        ? `${heldClause(kind, other)}${other.shown.length < other.totalResults ? `; this lists ${other.shown.length} of them` : ''}: ${listOf(other.shown)}.`
        : `${heldClause(kind, other)}, listed separately.`,
    ),
    ...(exactNames.length > 0 ? [`Exact ${label}: ${exactNames.join(', ')}.`] : []),
    ...uncheckedSentences(kind, spellings),
    ...(exactNames.length > 0 ? [] : unreadSentences(kind, spellings)),
    ...(everyListed.some(({ totalDois }) => totalDois !== undefined)
      ? ['The counts cover only works with an issued date.']
      : []),
    isReachable
      ? `Re-run with ${idInput} set to one of those ${ids}${isPartial ? `, or narrow the query if the ${kind} you want is not among them,` : ''} ${purpose}.`
      : noneHasId,
  ];
  return {
    message: sentences.join(' '),
    data: {
      candidates: [
        ...page.map((record, i) =>
          toCandidate(
            record,
            exactInList.find((match) => match.position === i + 1),
          ),
        ),
        ...exactInList
          .filter((match) => match.position > page.length)
          .map((match) => toCandidate(match, match)),
        ...others.flatMap(({ query: spelling, shown, exact: matches }) =>
          shown.map((record) =>
            toCandidate(
              record,
              matches.find((match) => match.position === record.position),
              spelling,
            ),
          ),
        ),
      ],
      matchedTotal: others.reduce(
        (total, other) => total + other.totalResults - other.repeats,
        totalResults,
      ),
      ...(!isReachable && { recovery: { hint: noneHasId } }),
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

/** Which respelling answered. */
const respelledSentence = (query: string, matched: string) =>
  `${quoted(query)} matched nothing as typed, so ${quoted(matched)} was searched.`;

/** Whether a spelling matches records the answer does not hold. */
const addsRecords = (other: OtherSpelling): other is ReadSpelling =>
  other.kind === 'read' && other.totalResults > other.repeats;

const heldClause = (kind: SearchedKind, { query, totalResults }: ReadSpelling) =>
  `${quoted(query)} matches ${counted(kind, totalResults)}`;

/** What another spelling holds, for a page of the list that leaves it out. */
function heldSentences(kind: SearchedKind, other: ReadSpelling): string[] {
  const held = `${heldClause(kind, other)}, listed separately`;
  if (other.exact.length > 0) {
    const [first = '', ...rest] = exactSentences(kind, other.exact);
    return [`${held}: ${first}`, ...rest];
  }
  const read = other.repeats + other.records.length;
  const none = read < other.totalResults ? `none of the first ${read} is` : 'none is';
  return [
    `${held}; ${other.totalResults === 1 ? 'it is not' : none} ${WORDS[kind].named} exactly that.`,
  ];
}

/** The spellings Crossref did not answer for, which leave open whether another record exists. */
function uncheckedSentences(kind: SearchedKind, spellings: readonly OtherSpelling[]): string[] {
  const names = queriesOf(spellings, 'unanswered');
  if (names.length === 0) return [];
  return [
    `${AND.format(names)} could not be checked because Crossref gave no usable answer in time, so another ${kind} may be registered under ${names.length === 1 ? 'that spelling' : 'one of those spellings'}.`,
  ];
}

/** The spellings nothing asked for, whose records the answer leaves out. */
function unreadSentences(kind: SearchedKind, spellings: readonly OtherSpelling[]): string[] {
  const names = queriesOf(spellings, 'unread');
  return names.length === 0
    ? []
    : [`${WORDS[kind].names} registered as ${OR.format(names)} were not searched.`];
}

const queriesOf = (spellings: readonly OtherSpelling[], state: OtherSpelling['kind']) =>
  spellings.filter((other) => other.kind === state).map((other) => quoted(other.query));

/** The records bearing the exact name, the ones an ID reads apart from the ones none does. */
function exactSentences(kind: SearchedKind, matches: readonly ExactMatch[]): string[] {
  const reachable = exactList(
    kind,
    matches.filter((match) => match.id !== undefined),
  );
  const unreachable = exactList(
    kind,
    matches.filter((match) => match.id === undefined),
  );
  return [
    ...(reachable.length > 0
      ? [
          `${reachable.join(', ')} — pass ${WORDS[kind].idInput} to read ${reachable.length === 1 ? 'it' : 'one'}.`,
        ]
      : []),
    ...(unreachable.length > 0 ? [`${unreachable.join(', ')}.`] : []),
  ];
}

/**
 * Each record bearing the exact name, with the ID that looks it up and where it ranks: in the
 * answer's own list, or in that of the spelling given.
 */
function exactList(
  kind: SearchedKind,
  matches: readonly ExactMatch[],
  spelling?: string,
): string[] {
  const { idLabel, noId, unnamed } = WORDS[kind];
  return matches.map(({ name = unnamed, id, position, alternateName }) => {
    const known = id === undefined ? noId : `${idLabel}${id}`;
    const alternate = alternateName === undefined ? '' : `, alternate name "${alternateName}"`;
    const list = spelling === undefined ? '' : ` for ${quoted(spelling)}`;
    return `"${name}" (${known}${alternate}) is match ${position}${list}`;
  });
}
