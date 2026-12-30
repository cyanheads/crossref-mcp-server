/**
 * @fileoverview crossref_get_member — a publisher's Crossref member record, by member ID or by name.
 * A name search returns whole member records, so finding one by name costs the one request an ID
 * lookup does. A name that matches several members is refused with the list of them.
 * @module mcp-server/tools/definitions/get-member.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { nonBlank } from '@/mcp-server/tools/blank-input.js';
import { mdText, mdTextInHeading } from '@/mcp-server/tools/markdown-text.js';
import {
  CoverageEntrySchema,
  coverageLines,
  coveredTypes,
  normalizeCoverage,
  TypeCoverageSchema,
  typeCoverage,
  typeCoverageLines,
} from '@/mcp-server/tools/metadata-coverage.js';
import {
  ambiguousMatch,
  nameSearchNotices,
  noMatchNotice,
  renderNotice,
} from '@/mcp-server/tools/name-search-notice.js';
import { getCrossrefService } from '@/services/crossref/crossref-service.js';
import { normalizeText } from '@/services/crossref/markup-text.js';
import { canNameRecord, nameKey } from '@/services/crossref/name-query.js';
import { memberEntry } from '@/services/crossref/name-records.js';
import { identifiesOne } from '@/services/crossref/name-search.js';
import type { RawCrossrefMember } from '@/services/crossref/types.js';
import {
  INVALID_PARAMETER,
  REQUEST_TOO_LONG,
  UPSTREAM_ERROR_CONTRACT,
} from '@/services/crossref/upstream-errors.js';

/** How many of the members a name matches a refusal lists, an exact name past them aside. */
const CANDIDATE_ROWS = 20;

/**
 * Said of a member with no works, whose zeros otherwise read as a publisher that deposits nothing.
 * Crossref keeps the record of one that was sold or merged, with its name and prefixes: Mary Ann
 * Liebert (278) has no works, and its journals are SAGE's.
 */
const NO_WORKS =
  'Crossref has no works under this member now, so its counts and shares of 0 do not describe what it published. Works of a publisher that was sold or merged are under the member that took them over: find one with crossref_search_works and pass the memberId on it as member_id.';

/** The type of the works in a container whose own type a caller can name in their place. */
const PARTS_OF = new Map([
  ['journal', 'journal-article'],
  ['proceedings', 'proceedings-article'],
]);

const CountsSchema = z
  .object({
    totalDois: z
      .number()
      .optional()
      .describe(
        'Works with an issued date (current + backfile). Components such as figures and supplements have none, so worksByType, which counts every record, can add up to far more.',
      ),
    currentDois: z
      .number()
      .optional()
      .describe('Works issued this year or in the two before it, whenever they were registered'),
    backfileDois: z.number().optional().describe('Works issued earlier'),
  })
  .describe(
    'Counts of the works with an issued date the member holds now. A title it sold is counted under the member that took it over.',
  );

const WorkTypeCountSchema = z
  .object({
    type: z
      .string()
      .describe('Crossref work type, e.g. "journal-article", "book-chapter", "posted-content"'),
    count: z.number().describe('Number of works of this type registered by the member'),
  })
  .describe('DOI count for one work type');

export const getMemberTool = tool('crossref_get_member', {
  title: 'Get Member',
  description:
    'Returns the Crossref record of a publisher, or any other organization that registers DOIs: its names, DOI prefixes, DOI counts by work type, and metadata coverage: of its works with an issued date, the share deposited with abstracts, references, ORCIDs, funders, licenses, and similar. work_type adds the coverage of one type of work, such as journal-article. Pass member_id or query, not both. For the publisher of a known DOI, pass the memberId crossref_get_work or crossref_search_works returns for it. query finds a publisher by name; when several match, the call fails and lists each with its member ID and DOI count.',
  annotations: { readOnlyHint: true, idempotentHint: true },

  input: z.object({
    member_id: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "Crossref member ID — a positive integer, e.g. 297 (Springer) or 340 (PLOS). A DOI's current member is the memberId crossref_get_work returns for it. Leave out when query is set.",
      ),
    query: z
      .string()
      .optional()
      .describe(
        'Publisher name, e.g. "Public Library of Science". Every word must begin a word of the name the publisher registered with Crossref; its imprints and brands are not searched (Taylor & Francis is registered as "Informa UK Limited"). Accents must match. A name that matches nothing as typed is tried again respelled (apostrophes, symbols such as "&" or the "and" typed for one, dotted initials), and notice names the spelling that matched: check primaryName on the record returned. Leave out when member_id is set.',
      ),
    work_type: z
      .string()
      .optional()
      .describe(
        'Work type to also return coverage for, e.g. "journal-article", "book-chapter", or "posted-content" (preprints). worksByType lists the types a member has. The overall figures mix every type, so a publisher that also runs a preprint server or a book list needs this for its journals.',
      ),
  }),

  output: z.object({
    id: z.number().describe('Crossref member ID'),
    primaryName: z.string().optional().describe('Primary publisher/organization name'),
    names: z
      .array(z.string())
      .optional()
      .describe('Alternate and imprint names registered under this member'),
    location: z.string().optional().describe('Publisher location (city, region, country)'),
    prefixes: z
      .array(z.string())
      .optional()
      .describe('DOI prefixes owned by this member, e.g. "10.1038"'),
    counts: CountsSchema.optional(),
    worksByType: z
      .array(WorkTypeCountSchema)
      .optional()
      .describe(
        'Work counts by type over every record, those with no issued date included, sorted by count descending',
      ),
    coverage: z
      .array(CoverageEntrySchema)
      .optional()
      .describe(
        'Per-category metadata deposit coverage over every work type — each a 0–1 share of the works with an issued date, split into current (recent) and backfile (older) ones. Signals how completely this publisher deposits references, abstracts, ORCIDs, funders, licenses, and similar metadata. A window with no works reports every share as 0, so read each beside currentDois and backfileDois.',
      ),
    typeCoverage: TypeCoverageSchema.optional().describe(
      'Coverage of the type named in work_type. Absent without work_type, and when Crossref reports none of that type for the member, which notice says.',
    ),
    deposits: z
      .boolean()
      .optional()
      .describe('Whether the member deposits any metadata with Crossref'),
    depositsArticles: z
      .boolean()
      .optional()
      .describe('Whether the member deposits journal-article metadata'),
  }),

  enrichment: {
    notice: z
      .string()
      .optional()
      .describe(
        'Which respelling of query found the member, any other spelling Crossref gave no answer for, under which another may be registered, and the registered name when it is not the one searched for. Then that Crossref has no works under the member now, and where those of a sold or merged publisher are. Then why work_type returned no typeCoverage, with the work types Crossref reports for the member, or that the type it named leaves out the articles. Absent when none applies.',
      ),
  },

  enrichmentTrailer: { notice: { render: renderNotice } },

  errors: [
    ...UPSTREAM_ERROR_CONTRACT,
    INVALID_PARAMETER,
    REQUEST_TOO_LONG,
    {
      reason: 'one_input_required',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Neither member_id nor a non-blank query was given, or both were.',
      recovery:
        'Pass member_id to read one member by its ID, or query to find one by name, and leave the other out.',
    },
    {
      reason: 'member_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'No Crossref member has the given ID, or none is registered under the given name.',
      recovery:
        'Verify the member ID, or read the current member of a DOI from the memberId crossref_get_work returns for it.',
    },
    {
      reason: 'ambiguous_member',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The name matched more than one member.',
      recovery:
        'Call again with member_id set to one of the IDs listed in the error message and in the candidates field of the error data. When the publisher you want is not among them, narrow the query, or find one of its works with crossref_search_works and pass the memberId on it: an imprint, a brand, or an abbreviation is often no part of the registered name.',
    },
  ],

  async handler(input, ctx) {
    const { member_id: memberId } = input;
    const query = nonBlank(input.query);
    const workType = nonBlank(input.work_type);
    const svc = getCrossrefService();
    const project = (raw: RawCrossrefMember, searched: readonly string[] = []) => {
      const member = projectMember(raw);
      const ofType = workType && typeCoverage(raw['coverage-type'], workType);
      const notices = [...searched];
      if (member.counts?.totalDois === 0 && !member.worksByType) notices.push(NO_WORKS);
      if (workType && !ofType) {
        const types = coveredTypes(raw['coverage-type']);
        notices.push(
          types.length > 0
            ? `Crossref reports no coverage of "${workType}" for this member. The work types it reports: ${types.join(', ')}.`
            : 'Crossref reports no coverage by work type for this member.',
        );
      }
      const parts = ofType && PARTS_OF.get(ofType.type);
      if (parts) {
        notices.push(
          `The type "${ofType.type}" is the record of each ${ofType.type} as a whole, not of its articles. For those, set work_type to "${parts}".`,
        );
      }
      if (notices.length > 0) ctx.enrich.notice(notices.join(' '));
      return { ...member, ...(ofType && { typeCoverage: ofType }) };
    };

    if (memberId !== undefined && query === undefined) {
      ctx.log.info('Resolving Crossref member', { memberId });
      const raw = await svc.getMember(memberId, ctx);
      if (!raw) {
        throw ctx.fail('member_not_found', `No Crossref member for ID: ${memberId}`, { memberId });
      }
      return project(raw);
    }
    if (query === undefined || memberId !== undefined) {
      throw ctx.fail(
        'one_input_required',
        query === undefined
          ? 'Neither member_id nor query was given, so there is no member to look up.'
          : 'member_id and query were both given, and each looks up a member on its own.',
      );
    }
    if (!canNameRecord(query)) {
      throw ctx.fail(
        'invalid_parameter',
        `query "${query}" has no letter or digit, so it names no member.`,
        {
          rejected: [{ type: 'query-not-valid', value: query }],
          recovery: { hint: 'Pass part of the publisher name as query, or its member_id.' },
        },
      );
    }

    ctx.log.info('Searching Crossref members', { query });
    const found = await svc.searchMembers({ query, rows: CANDIDATE_ROWS }, ctx, {
      deadline: svc.openCall(),
    });
    const [member] = found.items;
    if (!member) {
      throw ctx.fail('member_not_found', noMatchNotice('member', query, found), {
        query,
        recovery: {
          hint: 'Only the name a publisher registered is searched, not its imprints or brands. Find one of its works with crossref_search_works and pass the memberId on it as member_id.',
        },
      });
    }
    if (!identifiesOne(found)) {
      const { message, data } = ambiguousMatch('member', query, found, CANDIDATE_ROWS);
      throw ctx.fail('ambiguous_member', message, data);
    }
    return project(member, [
      ...nameSearchNotices('member', query, found),
      ...otherNameNotice(query, member),
    ]);
  },

  format: (result) => {
    const lines: string[] = [];
    lines.push(
      `## ${result.primaryName ? mdTextInHeading(result.primaryName) : `Member ${result.id}`}`,
    );
    lines.push(`**Member ID:** ${result.id}`);
    if (result.location) lines.push(`**Location:** ${mdText(result.location)}`);

    if (result.counts) {
      const c = result.counts;
      const parts: string[] = [];
      if (c.totalDois !== undefined) parts.push(`${c.totalDois} total`);
      if (c.currentDois !== undefined) parts.push(`${c.currentDois} current`);
      if (c.backfileDois !== undefined) parts.push(`${c.backfileDois} backfile`);
      if (parts.length) lines.push(`**DOIs with an issued date:** ${parts.join(' · ')}`);
    }

    if (result.deposits !== undefined) {
      lines.push(`**Deposits metadata:** ${result.deposits ? 'Yes' : 'No'}`);
    }
    if (result.depositsArticles !== undefined) {
      lines.push(`**Deposits articles:** ${result.depositsArticles ? 'Yes' : 'No'}`);
    }

    if (result.prefixes?.length) lines.push(`**Prefixes:** ${result.prefixes.join(', ')}`);
    if (result.names?.length) lines.push(`**Other names:** ${result.names.map(mdText).join('; ')}`);

    if (result.worksByType?.length) {
      lines.push('');
      lines.push('**Works by type:**');
      for (const w of result.worksByType) {
        lines.push(`- ${w.type}: ${w.count}`);
      }
    }

    if (result.coverage?.length) {
      lines.push('', ...coverageLines(result.coverage));
    }
    if (result.typeCoverage) lines.push('', ...typeCoverageLines(result.typeCoverage));

    return [{ type: 'text', text: lines.join('\n') }];
  },
});

// --- Helpers ---

/**
 * What to check when the one member a query matches bears another name. The words of a brand can
 * begin those of an unrelated firm: "Lancet" finds one in Ukraine, and never Elsevier.
 */
function otherNameNotice(query: string, member: RawCrossrefMember): string[] {
  const { name, alternateNames } = memberEntry(member);
  if (name === undefined) return [];
  // Many registered names end in their own abbreviation: `American Physical Society (APS)`.
  const held = [name, name.replace(/\s*\([^()]*\)$/, ''), ...alternateNames];
  if (held.some((bearing) => nameKey(bearing) === nameKey(query))) return [];
  return [
    `The one member the query matched is registered as "${name}". Brands and imprints are not searched, so check that this is the publisher you mean.`,
  ];
}

/** Project the raw member record into the curated output shape. */
function projectMember(raw: RawCrossrefMember) {
  /**
   * Normalize before the primary-name dedupe, not after. Crossref members carry the same
   * imprint name twice — once escaped, once not — so comparing raw strings passes the escaped
   * copy through as an "alternate" name that decodes to exactly the primary name.
   */
  const primaryName =
    raw['primary-name'] !== undefined ? normalizeText(raw['primary-name']) : undefined;
  const names = [...new Set((raw.names ?? []).filter(Boolean).map(normalizeText))].filter(
    (n) => n !== primaryName,
  );
  const prefixes = raw.prefixes ?? [];

  const counts = raw.counts
    ? {
        ...(raw.counts['total-dois'] !== undefined && { totalDois: raw.counts['total-dois'] }),
        ...(raw.counts['current-dois'] !== undefined && {
          currentDois: raw.counts['current-dois'],
        }),
        ...(raw.counts['backfile-dois'] !== undefined && {
          backfileDois: raw.counts['backfile-dois'],
        }),
      }
    : undefined;

  const worksByType = normalizeWorksByType(raw['counts-type']?.all);
  const coverage = normalizeCoverage(raw.coverage);

  return {
    id: raw.id,
    ...(primaryName !== undefined && { primaryName }),
    ...(names.length > 0 && { names }),
    ...(raw.location !== undefined && { location: normalizeText(raw.location) }),
    ...(prefixes.length > 0 && { prefixes }),
    ...(counts && Object.keys(counts).length > 0 && { counts }),
    ...(worksByType && worksByType.length > 0 && { worksByType }),
    ...(coverage && coverage.length > 0 && { coverage }),
    ...(raw.flags?.deposits !== undefined && { deposits: raw.flags.deposits }),
    ...(raw.flags?.['deposits-articles'] !== undefined && {
      depositsArticles: raw.flags['deposits-articles'],
    }),
  };
}

/** Turn the `counts-type.all` map into a work-type/count list, dropping zeros, sorted by count. */
function normalizeWorksByType(all?: Record<string, number>) {
  if (!all) return;
  return Object.entries(all)
    .filter(([, count]) => count > 0)
    .map(([type, count]) => ({ type, count }))
    .sort((a, b) => b.count - a.count);
}
