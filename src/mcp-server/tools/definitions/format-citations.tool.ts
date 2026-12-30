/**
 * @fileoverview crossref_format_citations — BibTeX, RIS, or CSL-styled plain text for a list of
 * Crossref DOIs, each citation beside the updates Crossref records against its work. Reads the DOIs
 * as pasted, drops duplicates, formats the first 25 distinct ones, and hands the rest back. What
 * one DOI fails on stays with that DOI; `notice` carries every caveat about the batch. Renders
 * `bibtex` and `ris` in code fences sized to their content and `text` through `mdTextAtLineStart`,
 * so both surfaces read the same through CommonMark.
 * @module mcp-server/tools/definitions/format-citations.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { nonBlank } from '@/mcp-server/tools/blank-input.js';
import {
  DOI_RETRY_TEXT,
  doiFormsText,
  doiSchema,
  RESPELLED_DOI_NOTICE_TEXT,
  readDoi,
  respelledDoiNotice,
} from '@/mcp-server/tools/doi-input.js';
import { LINE_ENDING, mdText, mdTextAtLineStart } from '@/mcp-server/tools/markdown-text.js';
import { clampPageSize, isClampLimitsEnabled } from '@/mcp-server/tools/page-size.js';
import { addRetractionReasons, SUPPLIES_REASONS } from '@/mcp-server/tools/retraction-reasons.js';
import { projectUpdates, updateFields, updateSections } from '@/mcp-server/tools/work-updates.js';
import {
  type CitationBatch,
  type CitationItemResult,
  DEFAULT_CITATION_STYLE,
} from '@/services/crossref/citation-batch.js';
import { getCrossrefService } from '@/services/crossref/crossref-service.js';
import type { DoiReading } from '@/services/crossref/doi.js';
import { STYLE_NOT_FOUND, UPSTREAM_ERROR_CONTRACT } from '@/services/crossref/upstream-errors.js';

/** Distinct DOIs one call formats: what fits the time a batch may take at one request at a time. */
export const MAX_CITATION_DOIS = 25;

/** Entries `dois` accepts while those past `MAX_CITATION_DOIS` are handed back, not rejected. */
const MAX_DOI_ENTRIES = 500;

const clampLimits = isClampLimitsEnabled();

/**
 * The update types `notice` names a work for, as Crossref records them: those that take a work
 * back or put it in doubt. Every other type stays in `updatedBy`, or a long bibliography would
 * open on a list of its corrections and new versions.
 */
const NAMED_UPDATE_TYPES = new Set([
  'retraction',
  'partial_retraction',
  'withdrawal',
  'removal',
  'expression_of_concern',
]);

/**
 * Whether `notice` names a work for an update of this type. A few publishers deposit a spelling of
 * their own (`Retraction`, `expression-of-concern`).
 */
const isNamedUpdateType = (type: string) =>
  NAMED_UPDATE_TYPES.has(type.toLowerCase().replaceAll('-', '_'));

/**
 * Valid CSL style identifier: ASCII letters, digits, and hyphens starting with a letter or
 * digit. Blocks header-parameter injection (`;`, CRLF, whitespace) while admitting numeric
 * style IDs such as `iso690-author-date-en` and `apa-6th-edition`. Anchored and linear.
 */
export const STYLE_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/i;

const ResultDoiSchema = z
  .string()
  .describe(
    'DOI out of whatever link, label, or brackets it was given in, or the cleaned-up spelling Crossref found it under, which notice names',
  );

const CitationOkItemSchema = z
  .object({
    doi: ResultDoiSchema,
    status: z.literal('ok').describe('Citation was formatted successfully'),
    citation: z
      .string()
      .describe(
        'Formatted citation, with the tags, MathML, and character references of its deposited values converted to text',
      ),
    updatedBy: updateFields.updatedBy,
  })
  .describe('Formatted citation for a DOI');

const CitationErrorItemSchema = z
  .object({
    doi: ResultDoiSchema,
    status: z.literal('error').describe('Citation could not be formatted for this DOI'),
    reason: z
      .enum(['doi_not_found', 'format_unavailable', 'request_timeout', 'upstream_unavailable'])
      .describe(
        'Why this DOI has no citation: doi_not_found (Crossref has no record of it), format_unavailable (Crossref has a record it cannot format, such as a grant), or request_timeout and upstream_unavailable (Crossref did not answer, so the DOI is worth sending again)',
      ),
    message: z.string().describe('Human-readable error explanation for this DOI'),
  })
  .describe('Per-DOI citation failure');

const CitationResultItemSchema = z
  .discriminatedUnion('status', [CitationOkItemSchema, CitationErrorItemSchema])
  .describe('Per-DOI citation result in deduplicated input order');

/**
 * Length of the longest contiguous run of backticks in `value`, in a single linear scan.
 */
export function longestBacktickRun(value: string): number {
  let longest = 0;
  let current = 0;
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) === 96) {
      current++;
      if (current > longest) longest = current;
    } else {
      current = 0;
    }
  }
  return longest;
}

/** `value` in a code block, its fence longer than any run of backticks inside. */
function fenced(value: string, info = ''): string {
  const fence = '`'.repeat(Math.max(3, longestBacktickRun(value) + 1));
  return `${fence}${info}\n${value}\n${fence}`;
}

/**
 * Escape a plain-text citation line by line so column-zero Markdown block openers (`1. `,
 * `# `, `> `, `- `, `[1]: `) and inline markup survive CommonMark rendering verbatim on every
 * line, including continuation lines. Leading spaces and tabs are stripped rather than kept:
 * CommonMark drops 1–3 leading spaces on paragraph lines anyway, and 4+ spaces or a tab after a
 * blank line would open an indented code block where backslash escapes render literally.
 */
function formatTextCitationLines(citation: string): string {
  return citation
    .split(LINE_ENDING)
    .map((piece, index) => {
      if (index % 2 === 1) return piece;
      return mdTextAtLineStart(piece.replace(/^[ \t]+/, ''));
    })
    .join('');
}

/**
 * What `notice` says when no title could be read to tell a style's label from a title that opens
 * with a 1 of its own, in which case each citation keeps the 1 Crossref prints on every one.
 */
const NUMBERS_NOT_SET =
  "The numbers of these citations were not set, because the titles that tell a style's number from a title starting with 1 could not be read. If the style is a numbered one, number them by their position in results.";

/** How `notice` counts the works it is about. */
const citedWorks = (n: number) => `${n} cited ${n === 1 ? 'work' : 'works'}`;

/**
 * What `notice` says of the updates recorded against the works cited: each work with a type in
 * `NAMED_UPDATE_TYPES`, then whatever the check did not cover. The recorded types are quoted, every
 * one of a named work's, with no verdict of its own: entries for one work can disagree.
 */
function updateNotices({ results, updateCheckFailed }: CitationBatch): string[] {
  if (updateCheckFailed) {
    return [
      'The check for updates did not run, so no citation here carries updatedBy. Call crossref_get_work for the updates recorded for one work.',
    ];
  }
  const cited = results.filter((item) => item.status === 'ok');
  const named = cited.flatMap(({ doi, updates = [] }) => {
    const types = [...new Set(updates.map((u) => u.type))];
    return types.some(isNamedUpdateType) ? [`${doi} (${types.join(', ')})`] : [];
  });
  const unchecked = cited.filter((item) => item.updates === undefined).map((item) => item.doi);
  return [
    ...(named.length > 0
      ? [
          `Crossref records updates to ${citedWorks(named.length)}: ${named.join('; ')}. updatedBy lists each notice.`,
        ]
      : []),
    ...(unchecked.length > 0
      ? [
          `The check for updates did not cover ${citedWorks(unchecked.length)}: ${unchecked.join('; ')}. Call crossref_get_work for the updates recorded for one.`,
        ]
      : []),
  ];
}

/** One DOI's outcome as the tool returns it. */
function projectResult(item: CitationItemResult): z.input<typeof CitationResultItemSchema> {
  if (item.status === 'error') {
    const { doi, status, reason, message } = item;
    return { doi, status, reason, message };
  }
  const { doi, status, citation, updates } = item;
  const { updatedBy } = projectUpdates(updates ? { 'updated-by': updates } : {});
  return { doi, status, citation, ...(updatedBy && { updatedBy }) };
}

export const formatCitationsTool = tool('crossref_format_citations', {
  title: 'Format Citations',
  description: `Formats citations for Crossref DOIs as BibTeX (bibtex), RIS (ris), or CSL-styled plain bibliography text (text). ${
    clampLimits
      ? `One call formats the first ${MAX_CITATION_DOIS} distinct DOIs and returns the rest in remainingDois, to pass as dois on the next call.`
      : `One call takes up to ${MAX_CITATION_DOIS} DOIs.`
  } For format "text", style selects a Crossref-supported CSL style ID (defaults to "apa"; verified examples include apa, ieee, chicago-author-date, elsevier-vancouver, nature, and modern-language-association), and the citations of a numbered style are numbered in result order. A citation carries updatedBy when Crossref records corrections, retractions, or other updates to its work, and notice names the works with a retraction, withdrawal, removal, or expression of concern. Covers Crossref-registered DOIs only: a DOI Crossref has no record of comes back as doi_not_found, and one whose record it cannot format, such as a grant, as format_unavailable, each beside the rest of the batch. Structured metadata (CSL-JSON fields) stays with crossref_get_work. A rejected style (style_not_found) or a rate limit (rate_limited) fails the whole call; an outage stays with the DOIs it hit, unless it hit every one.`,
  annotations: { readOnlyHint: true, idempotentHint: true },

  input: z.object({
    dois: z
      .array(doiSchema())
      .min(1)
      .max(clampLimits ? MAX_DOI_ENTRIES : MAX_CITATION_DOIS)
      .describe(
        `List of 1–${clampLimits ? MAX_DOI_ENTRIES : MAX_CITATION_DOIS} DOIs to format, e.g. ["10.1038/171737a0"]. ${doiFormsText()} ${DOI_RETRY_TEXT} Duplicates are removed case-insensitively in first-seen order.${clampLimits ? ` The first ${MAX_CITATION_DOIS} distinct DOIs are formatted; the rest come back in remainingDois.` : ''}`,
      ),
    format: z
      .enum(['bibtex', 'ris', 'text'])
      .describe(
        'Output citation format: "bibtex" (BibTeX entry), "ris" (RIS record), or "text" (formatted bibliography text using a CSL style).',
      ),
    style: z
      .union([
        z.literal(''),
        z
          .string()
          .regex(STYLE_ID_PATTERN, {
            message:
              'CSL style ID must contain only ASCII letters, digits, and hyphens, starting with a letter or digit (e.g. "apa", "ieee", "chicago-author-date").',
          })
          .describe(
            'CSL style ID matching [a-z0-9][a-z0-9-]* (case-insensitive, lowercased before sending to Crossref), e.g. "apa", "ieee", "chicago-author-date", "elsevier-vancouver", "nature", "modern-language-association".',
          ),
      ])
      .optional()
      .describe(
        'Citation Style Language (CSL) style ID for format "text" (defaults to "apa" when omitted or blank). The citations of a numbered style, such as ieee, elsevier-vancouver, or nature, are numbered in result order, from 1 in each call. Ignored with a notice for "bibtex" and "ris".',
      ),
  }),

  output: z.object({
    format: z.enum(['bibtex', 'ris', 'text']).describe('Citation format rendered for this batch'),
    style: z
      .string()
      .optional()
      .describe('Lowercased CSL style ID applied; present only when format is "text"'),
    results: z
      .array(CitationResultItemSchema)
      .describe('Formatted citations and per-DOI errors in deduplicated input order'),
    remainingDois: z
      .array(z.string().describe('DOI as given in dois'))
      .optional()
      .describe(
        `Distinct DOIs past the first ${MAX_CITATION_DOIS}, not yet requested, as given and in input order: pass them as dois on the next call. Omitted when none remain.`,
      ),
  }),

  enrichment: {
    notice: z
      .string()
      .optional()
      .describe(
        `Each cited work Crossref records a retraction, partial retraction, withdrawal, removal, or expression of concern against, with the update types recorded for it; then the cited works the check for updates did not cover, or that it did not run.${SUPPLIES_REASONS ? ' Then where the reasons on retraction-watch entries come from and when they were read, why an entry carries none, and any record Retraction Watch files as something other than the type of its entry, such as a reinstatement.' : ''} Then, when no title could be read to tell a style's number from a title starting with 1, that the citations were not numbered.${clampLimits ? ' Then, when DOIs remain, how many were processed and how many are in remainingDois.' : ''} ${RESPELLED_DOI_NOTICE_TEXT} Then how many duplicate DOIs were removed, and any style value ignored because format is "bibtex" or "ris". All share this one string when more than one applies. Absent when none does.`,
      ),
  },

  errors: [...UPSTREAM_ERROR_CONTRACT, STYLE_NOT_FOUND],

  async handler(input, ctx) {
    const caller = { tool: 'crossref_format_citations', log: ctx.log } as const;
    /** Each distinct DOI under its lower-cased form, with the first spelling that named it. */
    const byKey = new Map<string, { raw: string; reading: DoiReading }>();
    for (const raw of input.dois) {
      const reading = readDoi('dois', raw, caller);
      const key = reading.doi.toLowerCase();
      if (!byKey.has(key)) byKey.set(key, { raw, reading });
    }
    const distinct = [...byKey.values()];
    const { value: taken } = clampPageSize('dois', distinct.length, MAX_CITATION_DOIS, caller);
    const requested = distinct.slice(0, taken);
    // As typed, since a link says more about its DOI than the bare form does.
    const remainingDois = distinct.slice(taken).map(({ raw }) => raw);

    const rawStyle = nonBlank(input.style);
    const style =
      input.format === 'text' ? (rawStyle ?? DEFAULT_CITATION_STYLE).toLowerCase() : undefined;

    ctx.log.info('Formatting citations', {
      count: requested.length,
      format: input.format,
      ...(style !== undefined && { style }),
    });

    const batch = await getCrossrefService().formatCitations(
      requested.map(({ reading }) => reading),
      { format: input.format, style },
      ctx,
    );

    const results = batch.results.map(projectResult);
    const formatted = results.filter((item) => item.status === 'ok');
    const notices = [...updateNotices(batch), ...(await addRetractionReasons(formatted, ctx))];
    if (batch.numbering === 'undecided') notices.push(NUMBERS_NOT_SET);
    if (remainingDois.length > 0) {
      notices.push(
        `Processed the first ${taken} of ${distinct.length} distinct DOIs; pass the ${remainingDois.length} in remainingDois as dois on the next call.${batch.numbering === 'set' ? ' Numbering starts at 1 again in each call.' : ''}`,
      );
    }
    const respelled = respelledDoiNotice(
      [...batch.results, ...batch.repeats].flatMap(({ doi, retriedFrom }) =>
        retriedFrom === undefined ? [] : [{ typed: retriedFrom, found: doi }],
      ),
    );
    if (respelled) notices.push(respelled);
    const duplicates = input.dois.length - distinct.length + batch.repeats.length;
    if (duplicates > 0) {
      notices.push(
        `Removed ${duplicates} duplicate ${duplicates === 1 ? 'DOI' : 'DOIs'} (matched case-insensitively), preserving first-seen order.`,
      );
    }
    if (style === undefined && rawStyle !== undefined) {
      notices.push(
        `Ignored style "${rawStyle}" because format "${input.format}" does not use CSL styles.`,
      );
    }
    if (notices.length > 0) ctx.enrich.notice(notices.join(' '));

    return {
      format: input.format,
      ...(style !== undefined && { style }),
      results,
      ...(remainingDois.length > 0 && { remainingDois }),
    };
  },

  format: (result) => {
    const blocks: string[] = [];
    const header = result.style
      ? `**Format:** ${result.format} | **Style:** ${mdText(result.style)}`
      : `**Format:** ${result.format}`;
    blocks.push(header);

    for (const item of result.results) {
      blocks.push(`## ${item.doi} (${item.status})`);
      if (item.status === 'error') {
        blocks.push(`**Reason:** ${item.reason} — ${mdText(item.message)}`);
        continue;
      }
      blocks.push(
        result.format === 'text'
          ? formatTextCitationLines(item.citation)
          : fenced(item.citation, result.format),
        ...updateSections(item).map((section) => section.join('\n')),
      );
    }

    if (result.remainingDois) {
      blocks.push(
        `**Remaining DOIs (${result.remainingDois.length}):**`,
        fenced(result.remainingDois.join('\n')),
      );
    }

    return [{ type: 'text', text: blocks.join('\n\n') }];
  },
});
