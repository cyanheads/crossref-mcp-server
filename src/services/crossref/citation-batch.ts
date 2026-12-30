/**
 * @fileoverview Formatted citations for a batch of DOIs: one `/works/{doi}/transform` request each,
 * then one request for what Crossref records of the works cited, all under a deadline the whole
 * batch shares.
 * @module services/crossref/citation-batch
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { McpError, requestCancelled } from '@cyanheads/mcp-ts-core/errors';
import { dropBlankEditor, holdsBlankLabel, opensWithLabel } from './blank-editor.js';
import {
  readBoundedText,
  SERVER_ERROR_BODY_LIMIT_BYTES,
  SERVER_ERROR_BODY_LIMIT_MS,
} from './bounded-text.js';
import {
  type NumberedCitations,
  normalizeCitationMarkup,
  numberCitations,
} from './citation-text.js';
import { type CitedWork, readCitedWorks } from './cited-works.js';
import {
  type CrossrefClient,
  type Deadline,
  HTML_PAGE,
  type SharedDeadline,
} from './crossref-client.js';
import type { DoiReading } from './doi.js';
import { normalizeMarkupText } from './markup-text.js';
import type { CrossrefUpdate } from './types.js';
import {
  REQUEST_TIMEOUT,
  STYLE_NOT_FOUND,
  UPSTREAM_UNAVAILABLE,
  upstreamError,
} from './upstream-errors.js';

/** Citation output formats supported by `/works/{doi}/transform`. */
export type CitationFormat = 'bibtex' | 'ris' | 'text';

/** Default CSL style ID when `format` is `"text"` and `style` is omitted or blank. */
export const DEFAULT_CITATION_STYLE = 'apa';

/** How the citations of a batch are formatted. `style` is read only for `text`. */
export type CitationOptions = { format: CitationFormat; style?: string | undefined };

/**
 * Per-DOI outcome of a batch, in request order. `doi` is the one requested, or the `retryDoi`
 * Crossref found the work under, with `retriedFrom` then holding the one requested.
 */
export type CitationItemResult =
  | {
      doi: string;
      status: 'ok';
      citation: string;
      retriedFrom?: string;
      /** Updates recorded against the work, none being an empty list. Absent when not checked. */
      updates?: CrossrefUpdate[];
    }
  | {
      doi: string;
      status: 'error';
      reason: 'doi_not_found' | 'format_unavailable' | 'request_timeout' | 'upstream_unavailable';
      message: string;
      retriedFrom?: string;
    };

/** A DOI as an item of `CitationItemResult` names it. */
type AnsweredDoi = { doi: string; retriedFrom?: string };

/** A formatted batch. */
export type CitationBatch = {
  results: CitationItemResult[];
  /** Whether the citations carry their place among the `ok` items. */
  numbering: NumberedCitations['numbering'];
  /** The DOIs left out of `results` because Crossref found them as one that is there. */
  repeats: AnsweredDoi[];
  /** The request for updates got no answer, so no item carries `updates`. */
  updateCheckFailed: boolean;
};

/**
 * Total deadline bounding an entire `formatCitations` batch (raised to `CROSSREF_TIMEOUT_MS`
 * when longer), sized to settle inside the 60 s default MCP client timeout even under retries.
 */
const CITATION_BATCH_DEADLINE_MS = 45_000;

/** Max concurrent `/transform` requests with `CROSSREF_MAILTO` set (polite pool). */
const CITATION_CONCURRENCY_POLITE = 3;

/** Max concurrent `/transform` requests without `CROSSREF_MAILTO` (`public-single` advertises 1). */
const CITATION_CONCURRENCY_ANONYMOUS = 1;

/** Build the `Accept` header for `/works/{doi}/transform`. */
function citationAcceptHeader({ format, style }: CitationOptions): string {
  switch (format) {
    case 'bibtex':
      return 'application/x-bibtex';
    case 'ris':
      return 'application/x-research-info-systems';
    case 'text':
      return `text/x-bibliography; style=${style ?? DEFAULT_CITATION_STYLE}`;
  }
}

/**
 * Strip only leading and trailing CR/LF characters, preserving horizontal whitespace such as
 * the trailing space on a RIS end-of-record tag (`ER  - `). Linear scan with no regex.
 */
export function stripOuterNewlines(value: string): string {
  let start = 0;
  while (
    start < value.length &&
    (value.charCodeAt(start) === 10 || value.charCodeAt(start) === 13)
  ) {
    start++;
  }
  let end = value.length;
  while (end > start && (value.charCodeAt(end - 1) === 10 || value.charCodeAt(end - 1) === 13)) {
    end--;
  }
  return value.slice(start, end);
}

/**
 * Normalize outer whitespace on a `/works/{doi}/transform` body without altering citation
 * content: BibTeX carries a leading space (` @article{...}`) and some CSL styles carry outer
 * newlines (`iso690-author-date-en`), while RIS ends with a meaningful trailing space on
 * `ER  - ` that must be preserved.
 */
export function normalizeCitationText(text: string, format: CitationFormat): string {
  return format === 'ris' ? stripOuterNewlines(text) : text.trim();
}

/** What Crossref answers for one DOI. `recordDoi` is the DOI it holds the work under. */
type CitationAnswer =
  | { kind: 'cited'; citation: string; recordDoi: string }
  | { kind: 'not_found' }
  | { kind: 'format_unavailable' };

/** What every citation request of a batch runs under: its deadline, and the signal that stops it. */
type BatchScope = { deadline: SharedDeadline; signal: AbortSignal };

/** One DOI of a batch once its requests are done; `unanswered` is an outage, not an answer. */
type SettledCitation =
  | { kind: 'cited'; doi: string; retriedFrom?: string; citation: string; recordDoi: string }
  | { kind: 'refused'; result: CitationItemResult }
  | { kind: 'unanswered'; result: CitationItemResult; error: McpError };

/**
 * Format citations for a deduplicated batch of DOIs, in this order:
 *
 * 1. Read each citation (`settleCitations`), a DOI with no record once more as its `retryDoi`. Two
 *    spellings found as one DOI are one item (`foldRepeats`).
 * 2. Turn the markup each citation carries into text (`normalizeCitationMarkup`).
 * 3. Read the works cited (`readCitedWorks`), for the updates recorded against them and their
 *    titles, and for whether they have authors when a citation opens with an editor's label. This
 *    waits until every citation has settled: only then are the DOIs known, and the anonymous pool
 *    takes one request at a time.
 * 4. Number the citations of a numbered style (`numberCitations`), every one of which comes as
 *    number 1, formatted in a request of its own. The titles tell such a label from a title that
 *    opens with a 1.
 * 5. Take out the editor's label Crossref prints for a work with no editor (`dropBlankEditor`). A
 *    work that could not be read keeps its citation as it came.
 *
 * Every request runs under one 45 s batch deadline (`CROSSREF_TIMEOUT_MS` when longer), so a
 * 25-DOI batch settles inside the 60 s MCP client default. The read of the works is a side request
 * inside it, given one `CROSSREF_TIMEOUT_MS` at most, whose failure fails nothing.
 *
 * Caller cancellation throws `RequestCancelled` without degrading to partial results. A rejected
 * style (`style_not_found`) and an exhausted 429 (`rate_limited`) fail the call. A DOI with no
 * record, one Crossref cannot format, and a partial outage stay per item; when every item is an
 * outage, the call throws the first.
 */
export async function formatCitations(
  client: CrossrefClient,
  requests: readonly DoiReading[],
  options: CitationOptions,
  ctx: Context,
): Promise<CitationBatch> {
  const limitMs = Math.max(CITATION_BATCH_DEADLINE_MS, client.timeoutMs);
  const deadline: SharedDeadline = { endsAt: Date.now() + limitMs, limitMs };
  const { kept: settled, repeats } = foldRepeats(
    await settleCitations(client, requests, options, deadline, ctx),
  );

  const [first] = settled;
  if (first?.kind === 'unanswered' && settled.every((item) => item.kind === 'unanswered')) {
    throw first.error;
  }

  const cited = settled.filter((item) => item.kind === 'cited');
  const texts = cited.map((item) => normalizeCitationMarkup(item.citation, options.format));
  const works = outOfTime(deadline)
    ? undefined
    : await readCitedWorks(
        client,
        cited.map((item) => item.recordDoi),
        ctx,
        { deadline },
        options.format === 'text' && texts.some(opensWithLabel),
      );
  const { citations, numbering } = numberCitations(
    texts,
    cited.map((item) => works?.get(item.recordDoi.toLowerCase())?.titles),
  );
  const finished = citations.map((citation, index) => {
    const work = works?.get(cited[index]?.recordDoi.toLowerCase() ?? '');
    return options.format === 'text' && work !== undefined
      ? withoutBlankEditor(citation, work)
      : citation;
  });

  return {
    results: settled.map((item) => {
      if (item.kind !== 'cited') return item.result;
      const { doi, retriedFrom, recordDoi } = item;
      const updates = works?.get(recordDoi.toLowerCase())?.updates;
      return {
        doi,
        status: 'ok',
        // `finished` holds one entry per item of `cited`, in the same order.
        citation: finished[cited.indexOf(item)] as string,
        ...(retriedFrom !== undefined && { retriedFrom }),
        ...(updates !== undefined && { updates }),
      };
    }),
    numbering,
    repeats,
    updateCheckFailed: cited.length > 0 && works === undefined,
  };
}

/**
 * A citation less the editor's labels Crossref printed for a missing name. It stays as it is when the
 * work has an editor, or when a title of its own or its container holds what looks like such a label.
 */
function withoutBlankEditor(citation: string, work: CitedWork): string {
  if (work.hasEditor) return citation;
  const titles = work.titles.map(normalizeMarkupText);
  const containerTitles = work.containerTitles.map(normalizeMarkupText);
  if ([...titles, ...containerTitles].some(holdsBlankLabel)) return citation;
  return dropBlankEditor(citation, titles, containerTitles, work.hasAuthor);
}

/**
 * Settle every DOI of a batch, up to 3 requests in flight with `CROSSREF_MAILTO` configured and 1
 * without. The first failure that is not one DOI's own stops the requests still running, starts
 * no more, and is thrown.
 */
async function settleCitations(
  client: CrossrefClient,
  requests: readonly DoiReading[],
  options: CitationOptions,
  deadline: SharedDeadline,
  ctx: Context,
): Promise<SettledCitation[]> {
  const settled: SettledCitation[] = [];
  const stop = new AbortController();
  const scope: BatchScope = { deadline, signal: stop.signal };
  let next = 0;

  const worker = async () => {
    while (!ctx.signal.aborted && !stop.signal.aborted) {
      const index = next++;
      const request = requests[index];
      if (request === undefined) return;
      try {
        settled[index] = await settleCitation(client, request, options, scope, ctx);
      } catch (err) {
        if (ctx.signal.aborted || stop.signal.aborted) return;
        stop.abort(err);
      }
    }
  };
  const inFlight = client.sendsMailto
    ? CITATION_CONCURRENCY_POLITE
    : CITATION_CONCURRENCY_ANONYMOUS;
  await Promise.all(Array.from({ length: Math.min(requests.length, inFlight) }, worker));

  if (ctx.signal.aborted) {
    throw requestCancelled('Crossref citation request cancelled by caller.', undefined, {
      cause: ctx.signal.reason,
    });
  }
  stop.signal.throwIfAborted();
  return settled;
}

/**
 * One item for each DOI the batch ended on, in the place of the first and cited when any of them
 * was, and the DOIs of the rest. The DOIs of a batch are distinct as typed, so a repeat is one found
 * under its `retryDoi` (`10.1000/x.` beside `10.1000/x`).
 */
function foldRepeats(settled: readonly SettledCitation[]): {
  kept: SettledCitation[];
  repeats: AnsweredDoi[];
} {
  const kept = new Map<string, SettledCitation>();
  const repeats: AnsweredDoi[] = [];
  for (const item of settled) {
    const key = answeredDoi(item).doi.toLowerCase();
    const held = kept.get(key);
    const better = held === undefined || (held.kind !== 'cited' && item.kind === 'cited');
    if (better) kept.set(key, item);
    const left = better ? held : item;
    if (left !== undefined) repeats.push(answeredDoi(left));
  }
  return { kept: [...kept.values()], repeats };
}

function answeredDoi(item: SettledCitation): AnsweredDoi {
  const { doi, retriedFrom } = item.kind === 'cited' ? item : item.result;
  return { doi, ...(retriedFrom !== undefined && { retriedFrom }) };
}

/** Whether too little is left of the batch's deadline to send a request and hear its answer. */
function outOfTime(deadline: SharedDeadline): boolean {
  return deadline.endsAt - Date.now() <= 1;
}

/**
 * One DOI's citation or its own failure: no record under the DOI nor its `retryDoi`, a
 * record Crossref cannot format, or an outage, which is also what a DOI not reached before the
 * deadline ends in. Throws what fails the whole batch.
 */
async function settleCitation(
  client: CrossrefClient,
  { doi, retryDoi }: DoiReading,
  options: CitationOptions,
  scope: BatchScope,
  ctx: Context,
): Promise<SettledCitation> {
  try {
    if (outOfTime(scope.deadline)) throw client.sharedTimeout(scope.deadline);
    let answer = await requestCitation(client, doi, options, scope, ctx);
    let found: { doi: string; retriedFrom?: string } = { doi };
    if (answer.kind === 'not_found' && retryDoi !== undefined) {
      answer = await requestCitation(client, retryDoi, options, scope, ctx);
      found = { doi: retryDoi, retriedFrom: doi };
    }
    switch (answer.kind) {
      case 'cited':
        return { ...answer, ...found };
      case 'format_unavailable':
        return {
          kind: 'refused',
          result: {
            ...found,
            status: 'error',
            reason: 'format_unavailable',
            message: `Crossref has a record for ${found.doi} but cannot format it as ${options.format}. Call crossref_get_work for its metadata.`,
          },
        };
      case 'not_found':
        return {
          kind: 'refused',
          result: {
            doi,
            status: 'error',
            reason: 'doi_not_found',
            message: `No Crossref record for DOI: ${doi}${retryDoi === undefined ? '' : ` — also looked up as ${retryDoi}`}`,
          },
        };
    }
  } catch (err) {
    if (!(err instanceof McpError)) throw err;
    const reason = err.data?.reason;
    if (reason !== REQUEST_TIMEOUT.reason && reason !== UPSTREAM_UNAVAILABLE.reason) throw err;
    return {
      kind: 'unanswered',
      error: err,
      result: { doi, status: 'error', reason, message: err.message },
    };
  }
}

/** One citation request, under `CrossrefClient.send`'s retries. */
function requestCitation(
  client: CrossrefClient,
  doi: string,
  options: CitationOptions,
  scope: BatchScope,
  ctx: Context,
): Promise<CitationAnswer> {
  return client.send(`/works/${encodeURIComponent(doi)}/transform`, ctx, scope, (url, deadline) =>
    attemptCitation(client, url, doi, options, deadline, ctx),
  );
}

/**
 * One attempt at `/works/{doi}/transform`. A 404 or 414, and a 406 that does not reject the style,
 * are answers about the one DOI: Crossref has no record of it, or has one it cannot format (a grant,
 * in any of the three formats). A 404 asks nothing of `doi.org/doiRA/`. An HTML error page and an
 * empty body under a 200 are outages.
 */
async function attemptCitation(
  client: CrossrefClient,
  url: string,
  doi: string,
  options: CitationOptions,
  deadline: Deadline,
  ctx: Context,
): Promise<CitationAnswer> {
  let response: Response;
  try {
    response = await fetch(url, {
      signal: deadline.signal,
      headers: { 'User-Agent': client.userAgent, Accept: citationAcceptHeader(options) },
    });
  } catch (err) {
    throw client.transportError(err, deadline, ctx);
  }

  // Crossref serves a record at this address, so it holds none for a DOI too long to have one.
  if (response.status === 404 || response.status === 414) {
    await response.body?.cancel();
    return { kind: 'not_found' };
  }
  if (response.status === 406) {
    if (await rejectsStyle(response)) throw styleNotFound(options.style);
    return { kind: 'format_unavailable' };
  }
  if (!response.ok) throw await client.classifyUpstreamStatus(response);

  let text: string;
  try {
    text = await response.text();
  } catch (err) {
    throw client.transportError(err, deadline, ctx);
  }

  if (HTML_PAGE.test(text)) {
    throw upstreamError(
      UPSTREAM_UNAVAILABLE,
      'Crossref returned HTML instead of a citation — likely rate-limited or under maintenance.',
    );
  }
  if (!/\S/.test(text)) {
    throw upstreamError(UPSTREAM_UNAVAILABLE, 'Crossref returned HTTP 200 with an empty body.');
  }

  return {
    kind: 'cited',
    citation: normalizeCitationText(text, options.format),
    recordDoi: redirectedDoi(response) ?? doi,
  };
}

/**
 * The DOI a redirected citation request ended on. Crossref answers an alias with a 308 to its
 * prime DOI, the only spelling it lists the work under. `undefined` when there was no redirect,
 * or the address it led to holds no DOI that can be read back.
 */
function redirectedDoi(response: Response): string | undefined {
  if (!response.redirected) return;
  const { pathname } = new URL(response.url);
  const start = pathname.indexOf('/works/');
  if (start === -1 || !pathname.endsWith('/transform')) return;
  try {
    return (
      decodeURIComponent(
        pathname.slice(start + '/works/'.length, pathname.length - '/transform'.length),
      ) || undefined
    );
  } catch {
    // A `%` in the address that escapes nothing.
    return;
  }
}

/**
 * Whether a 406 rejects the CSL style, which fails every DOI of the call alike. Crossref says so in
 * JSON under `content-type: text/x-bibliography`, so the body is read whatever its media type; it
 * checks the record first, so one it cannot format answers in plain text under any style. A body
 * that does not arrive whole within the bounds rejects nothing.
 */
async function rejectsStyle(response: Response): Promise<boolean> {
  const body = await readBoundedText(
    response,
    SERVER_ERROR_BODY_LIMIT_BYTES,
    SERVER_ERROR_BODY_LIMIT_MS,
  );
  if (body === undefined) return false;
  try {
    return (JSON.parse(body) as { code?: unknown } | null)?.code === 'style-not-found';
  } catch {
    return false;
  }
}

/** The error for a style Crossref does not have. */
function styleNotFound(style: string | undefined): McpError {
  return upstreamError(
    STYLE_NOT_FOUND,
    style
      ? `Crossref rejected CSL style "${style}" (HTTP 406: style not found).`
      : 'Crossref rejected the requested citation style (HTTP 406: style not found).',
    { data: style ? { style } : undefined },
  );
}
