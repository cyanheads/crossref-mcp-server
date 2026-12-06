/**
 * @fileoverview crossref_format_citations — formats citations for 1–25 Crossref DOIs as BibTeX,
 * RIS, or CSL-styled plain text via `/works/{doi}/transform`. Unwraps resolver-wrapped DOIs,
 * deduplicates case-insensitively in input order with a notice, ignores `style` with a notice
 * on `bibtex`/`ris`, preserves per-item `doi_not_found` and partial transient failures, and
 * renders `bibtex`/`ris` in dynamically sized code fences and `text` through `mdTextAtLineStart`
 * so `content[]` and `structuredContent` round-trip identically through CommonMark.
 * @module mcp-server/tools/definitions/format-citations.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { nonBlank } from '@/mcp-server/tools/blank-input.js';
import { mdText, mdTextAtLineStart } from '@/mcp-server/tools/markdown-text.js';
import {
  DEFAULT_CITATION_STYLE,
  getCrossrefService,
  normalizeDoi,
} from '@/services/crossref/crossref-service.js';
import { STYLE_NOT_FOUND, UPSTREAM_ERROR_CONTRACT } from '@/services/crossref/upstream-errors.js';

/** Maximum number of DOIs accepted per `crossref_format_citations` call. */
export const MAX_CITATION_DOIS = 25;

/**
 * Valid CSL style identifier: ASCII letters, digits, and hyphens starting with a letter or
 * digit. Blocks header-parameter injection (`;`, CRLF, whitespace) while admitting numeric
 * style IDs such as `iso690-author-date-en` and `apa-6th-edition`. Anchored and linear.
 */
export const STYLE_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/i;

const DoiSchema = z.string().regex(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:)?10\.\d{4,9}\/\S+$/i, {
  message:
    'DOI must be "10." followed by 4–9 digits and a slash, e.g. "10.1038/nature12373", optionally wrapped in its resolver ("https://doi.org/…", "doi:…").',
});

const CitationOkItemSchema = z
  .object({
    doi: z.string().describe('Normalized DOI (resolver URL or doi: prefix unwrapped)'),
    status: z.literal('ok').describe('Citation was formatted successfully'),
    citation: z.string().describe('Formatted citation text'),
  })
  .describe('Formatted citation for a DOI');

const CitationErrorItemSchema = z
  .object({
    doi: z.string().describe('Normalized DOI (resolver URL or doi: prefix unwrapped)'),
    status: z.literal('error').describe('Citation could not be formatted for this DOI'),
    reason: z
      .enum(['doi_not_found', 'request_timeout', 'upstream_unavailable'])
      .describe('Stable failure reason for this DOI'),
    message: z.string().describe('Human-readable error explanation for this DOI'),
  })
  .describe('Per-DOI citation failure');

const CitationResultItemSchema = z
  .discriminatedUnion('status', [CitationOkItemSchema, CitationErrorItemSchema])
  .describe('Per-DOI citation result in deduplicated input order');

/** Line ending capture for line-by-line CommonMark block-opener escaping on `text` citations. */
const LINE_ENDING = /(\r\n?|\n)/;

/**
 * Length of the longest contiguous run of backticks in `value`, in a single linear scan.
 * Fenced code blocks use `Math.max(3, longestBacktickRun(citation) + 1)` backticks so embedded
 * triple (or longer) backtick runs inside BibTeX or RIS values never close the fence early.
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

export const formatCitationsTool = tool('crossref_format_citations', {
  title: 'Format Citations',
  description:
    'Formats citations for 1 to 25 Crossref DOIs as BibTeX (bibtex), RIS (ris), or CSL-styled plain bibliography text (text) via Crossref content negotiation (/works/{doi}/transform). Resolver-wrapped DOIs (https://doi.org/…, https://dx.doi.org/…, doi:…) are unwrapped and deduplicated case-insensitively in first-seen order with a notice. For format "text", style selects a Crossref-supported CSL style ID (defaults to "apa"; verified examples include apa, ieee, chicago-author-date, elsevier-vancouver, nature, and modern-language-association) and is lowercased before sending; style is ignored with a notice for "bibtex" and "ris". Covers Crossref-registered DOIs only — missing or non-Crossref DOIs return per-item doi_not_found without failing the rest of the batch, and structured metadata (CSL-JSON fields) stays with crossref_get_work. Invalid CSL styles (style_not_found) and rate limits (rate_limited) abort the batch immediately; partial transient failures stay per item while a total outage fails the call.',
  annotations: { readOnlyHint: true, idempotentHint: true },

  input: z.object({
    dois: z
      .array(DoiSchema)
      .min(1)
      .max(MAX_CITATION_DOIS)
      .describe(
        `List of 1–${MAX_CITATION_DOIS} DOIs to format (e.g. ["10.1038/171737a0"]). Resolver-wrapped forms ("https://doi.org/…", "https://dx.doi.org/…", "doi:…") are unwrapped, and duplicates are removed case-insensitively in first-seen order.`,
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
        'Citation Style Language (CSL) style ID for format "text" (defaults to "apa" when omitted or blank). Ignored with a notice for "bibtex" and "ris".',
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
  }),

  enrichment: {
    notice: z
      .string()
      .optional()
      .describe(
        'Advisory notices: duplicate DOIs removed case-insensitively in first-seen order, and any style value ignored because format is "bibtex" or "ris". Absent when neither applies.',
      ),
  },

  errors: [...UPSTREAM_ERROR_CONTRACT, STYLE_NOT_FOUND],

  async handler(input, ctx) {
    const seen = new Set<string>();
    const uniqueDois: string[] = [];
    let duplicateCount = 0;

    for (const rawDoi of input.dois) {
      const doi = normalizeDoi(rawDoi);
      const key = doi.toLowerCase();
      if (seen.has(key)) {
        duplicateCount++;
        continue;
      }
      seen.add(key);
      uniqueDois.push(doi);
    }

    const rawStyle = nonBlank(input.style);
    const notices: string[] = [];

    if (duplicateCount > 0) {
      notices.push(
        `Removed ${duplicateCount} duplicate ${duplicateCount === 1 ? 'DOI' : 'DOIs'} (matched case-insensitively), preserving first-seen order.`,
      );
    }

    let effectiveStyle: string | undefined;
    if (input.format === 'text') {
      effectiveStyle = (rawStyle ?? DEFAULT_CITATION_STYLE).toLowerCase();
    } else if (rawStyle !== undefined) {
      notices.push(
        `Ignored style "${rawStyle}" because format "${input.format}" does not use CSL styles.`,
      );
    }

    ctx.log.info('Formatting citations', {
      count: uniqueDois.length,
      format: input.format,
      ...(effectiveStyle !== undefined && { style: effectiveStyle }),
    });

    const svc = getCrossrefService();
    const results = await svc.formatCitations(
      uniqueDois,
      { format: input.format, style: effectiveStyle },
      ctx,
    );

    if (notices.length > 0) {
      ctx.enrich.notice(notices.join(' '));
    }

    return {
      format: input.format,
      ...(effectiveStyle !== undefined && { style: effectiveStyle }),
      results,
    };
  },

  format: (result) => {
    const blocks: string[] = [];
    const header = result.style
      ? `**Format:** ${result.format} | **Style:** ${mdText(result.style)}`
      : `**Format:** ${result.format}`;
    blocks.push(header);

    for (const item of result.results) {
      if (item.status === 'ok') {
        if (result.format === 'bibtex' || result.format === 'ris') {
          const fence = '`'.repeat(Math.max(3, longestBacktickRun(item.citation) + 1));
          blocks.push(
            `## ${item.doi} (ok)\n\n${fence}${result.format}\n${item.citation}\n${fence}`,
          );
        } else {
          blocks.push(`## ${item.doi} (ok)\n\n${formatTextCitationLines(item.citation)}`);
        }
      } else {
        blocks.push(
          `## ${item.doi} (error)\n\n**Reason:** ${item.reason} — ${mdText(item.message)}`,
        );
      }
    }

    return [{ type: 'text', text: blocks.join('\n\n') }];
  },
});
