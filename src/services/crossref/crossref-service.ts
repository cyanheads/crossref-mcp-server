/**
 * @fileoverview CrossrefService: the Crossref REST API as the tools call it. Each method is one
 * lookup or one page of a list; the requests go through `CrossrefClient`, and the lookups with
 * rules of their own live beside this file (`name-search.ts`, `published-versions.ts`,
 * `doi-registry.ts`, `citation-batch.ts`). Offset paging is honored on the name-search routes and
 * on the journal and funder works lists, whose ceilings differ by an order of magnitude — see
 * NAME_SEARCH_OFFSET_CAP and WORKS_OFFSET_CAP in `paging.ts`. Cursor paging has no ceiling and is
 * available on `/works` and `/funders/{id}/works`, the two routes the works lists read. Every
 * works-list request names its fields in `select=` — the caller's `fields` on a works search,
 * `WORKS_LIST_SELECT` on the journal and funder lists — since without one Crossref returns whole
 * records, reference lists included.
 *
 * Every method takes an optional `RequestScope` last, for a tool call that chains requests: the
 * deadline they share (`openCall`), or the tighter bounds of a side request.
 * @module services/crossref/crossref-service
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from '@/config/server-config.js';
import { type CitationBatch, type CitationOptions, formatCitations } from './citation-batch.js';
import { CrossrefClient, type RequestScope, type SharedDeadline } from './crossref-client.js';
import type { DoiReading } from './doi.js';
import {
  getDoiRegistration,
  getRegistrationAgency,
  type RegistrationLookup,
} from './doi-registry.js';
import {
  type FundersSearchOptions,
  type JournalsSearchOptions,
  type ListSearchResult,
  type NameSearchOptions,
  searchFunders,
  searchJournals,
  searchMembers,
} from './name-search.js';
import { getPublishedVersions, type PublishedVersionsLookup } from './published-versions.js';
import type {
  RawCrossrefFunder,
  RawCrossrefJournal,
  RawCrossrefMember,
  RawCrossrefPrefix,
  RawCrossrefWork,
} from './types.js';
import { isRequestTooLong } from './upstream-errors.js';
import { withCommaRecovery } from './upstream-rejections.js';
import { hasCommaInValue } from './works-filter.js';
import {
  readableIssns,
  toWorksSearchResult,
  type WorksListOptions,
  type WorksSearchOptions,
  type WorksSearchResult,
  worksListPageParams,
  worksPath,
  worksSearchParams,
} from './works-query.js';

export class CrossrefService {
  private readonly client = new CrossrefClient();

  /** Open the deadline the requests of one tool call share — see `CrossrefClient.openCall`. */
  openCall(): SharedDeadline {
    return this.client.openCall();
  }

  /**
   * Fetch a single work by DOI. Returns null when the DOI is not found (404).
   * Lets the caller (tool handler) throw the appropriate typed error.
   */
  getWork(doi: string, ctx: Context, scope?: RequestScope): Promise<RawCrossrefWork | null> {
    return this.singleRecord(`/works/${encodeURIComponent(doi)}`, ctx, scope);
  }

  /** The works whose own records name `dois` as their preprint — see `getPublishedVersions`. */
  getPublishedVersions(
    dois: string | readonly string[],
    ctx: Context,
    scope?: RequestScope,
  ): Promise<PublishedVersionsLookup> {
    return getPublishedVersions(this.client, dois, ctx, scope);
  }

  /**
   * Fetch a Crossref member (publisher/organization) by numeric ID. Returns null on 404,
   * letting the caller throw the appropriate typed error.
   */
  getMember(id: number, ctx: Context, scope?: RequestScope): Promise<RawCrossrefMember | null> {
    return this.singleRecord(`/members/${encodeURIComponent(String(id))}`, ctx, scope);
  }

  /** Search members by name — see `searchMembers`. */
  searchMembers(
    opts: NameSearchOptions,
    ctx: Context,
    scope?: RequestScope,
  ): Promise<ListSearchResult<RawCrossrefMember>> {
    return searchMembers(this.client, opts, ctx, scope);
  }

  /**
   * Resolve a DOI prefix (e.g. "10.1038") to the member its prefix record names — the prefix's
   * registrant, which for a title transferred to another publisher is not the member holding
   * its DOIs now. Returns null on 404.
   */
  getPrefix(prefix: string, ctx: Context, scope?: RequestScope): Promise<RawCrossrefPrefix | null> {
    return this.singleRecord(`/prefixes/${encodeURIComponent(prefix)}`, ctx, scope);
  }

  /** The registration agency holding a bare prefix or a DOI — see `getRegistrationAgency`. */
  getRegistrationAgency(
    id: string,
    ctx: Context,
    scope?: RequestScope,
  ): Promise<RegistrationLookup> {
    return getRegistrationAgency(this.client, id, ctx, scope);
  }

  /** The agency holding a DOI, with its citation where one is served — see `getDoiRegistration`. */
  getDoiRegistration(doi: string, ctx: Context, scope?: RequestScope): Promise<RegistrationLookup> {
    return getDoiRegistration(this.client, doi, ctx, scope);
  }

  /**
   * Search works with filter, field selection, and cursor/offset pagination. A filter Crossref
   * refuses for its length is sent once more without the second spellings this server added to it,
   * so adding them never costs a caller a filter that fits as typed. A refusal is matched to a
   * comma in the caller's filter here, where the filter is still one value per key: once joined, a
   * comma inside a value is no different from one between two pairs.
   */
  async searchWorks(
    opts: WorksSearchOptions,
    ctx: Context,
    scope?: RequestScope,
  ): Promise<WorksSearchResult> {
    const params = worksSearchParams(opts);
    try {
      return await this.worksList('/works', params, ctx, scope).catch(async (err: unknown) => {
        const asTyped = worksSearchParams(opts, true);
        if (!isRequestTooLong(err) || asTyped.get('filter') === params.get('filter')) throw err;
        const page = await this.worksList('/works', asTyped, ctx, scope);
        return { ...page, filterAsTyped: true as const };
      });
    } catch (err) {
      throw opts.filter && hasCommaInValue(opts.filter) ? withCommaRecovery(err) : err;
    }
  }

  /** Search journals by title, or fetch one by ISSN — see `searchJournals`. */
  searchJournals(
    opts: JournalsSearchOptions,
    ctx: Context,
    scope?: RequestScope,
  ): Promise<ListSearchResult<RawCrossrefJournal>> {
    return searchJournals(this.client, opts, ctx, scope);
  }

  /**
   * Fetch a page of a journal's works — every work deposited under any of `issns`, the ISSNs its
   * record lists — most recent first: by publication date on an offset page, by registration
   * date on a cursor walk. Read from `/works` with one `issn` filter pair per distinct ISSN
   * rather than from `/journals/{issn}/works`, which lists only the works of the one ISSN in its
   * path, and a journal's works are split across its ISSNs (BMJ's first of seven holds 5,514 of
   * its 456,306). `/works` pages that filter exactly as the sub-resource pages its ISSN: the same
   * offset order and 10,000 ceiling, the same cursor walk and tokens.
   *
   * Throws when no ISSN in `issns` is one Crossref can read: `/works` with no filter lists every
   * work in Crossref. A caller decides that case first, through `readableIssns`.
   */
  async getJournalWorks(
    issns: readonly string[],
    opts: WorksListOptions,
    ctx: Context,
    scope?: RequestScope,
  ): Promise<WorksSearchResult> {
    const readable = readableIssns(issns);
    if (readable.length === 0) {
      throw new Error(
        `getJournalWorks was given no ISSN Crossref can read (${JSON.stringify(issns)}), and /works without an issn filter lists every work.`,
      );
    }
    const params = worksListPageParams(opts);
    params.set('filter', readable.map((issn) => `issn:${issn}`).join(','));
    return await this.worksList('/works', params, ctx, scope);
  }

  /** Search funders by name, or fetch one by ID — see `searchFunders`. */
  searchFunders(
    opts: FundersSearchOptions,
    ctx: Context,
    scope?: RequestScope,
  ): Promise<ListSearchResult<RawCrossrefFunder>> {
    return searchFunders(this.client, opts, ctx, scope);
  }

  /**
   * Fetch a page of works for a specific funder by funder DOI/ID, most recent first — by
   * publication date on an offset page, by registration date on a cursor walk. Paged, ordered,
   * and selected the same way as `getJournalWorks`, so the two works lists agree.
   */
  async getFunderWorks(
    funderId: string,
    opts: WorksListOptions,
    ctx: Context,
    scope?: RequestScope,
  ): Promise<WorksSearchResult> {
    return await this.worksList(
      `/funders/${encodeURIComponent(funderId)}/works`,
      worksListPageParams(opts),
      ctx,
      scope,
    );
  }

  /** Format citations for a deduplicated batch of DOIs — see `formatCitations`. */
  formatCitations(
    requests: readonly DoiReading[],
    options: CitationOptions,
    ctx: Context,
  ): Promise<CitationBatch> {
    return formatCitations(this.client, requests, options, ctx);
  }

  /** One record by its path, or null when Crossref holds none. */
  private async singleRecord<T>(
    path: string,
    ctx: Context,
    scope?: RequestScope,
  ): Promise<T | null> {
    try {
      return await this.client.requestRecord<T>(path, ctx, scope);
    } catch (err) {
      // httpErrorFromResponse maps 404 → McpError(NotFound); the upstream contract
      // deliberately leaves 404 alone so it arrives here unmodified.
      if (err instanceof McpError && err.code === JsonRpcErrorCode.NotFound) return null;
      throw err;
    }
  }

  /** One page of a works list. */
  private async worksList(
    route: string,
    params: URLSearchParams,
    ctx: Context,
    scope?: RequestScope,
  ): Promise<WorksSearchResult> {
    return toWorksSearchResult(
      await this.client.requestList<RawCrossrefWork>(worksPath(route, params), ctx, scope),
    );
  }
}

// --- Init/accessor pattern ---

let _service: CrossrefService | undefined;

export function initCrossrefService(): void {
  _service = new CrossrefService();
  const cfg = getServerConfig();
  if (!cfg.mailto) {
    logger.warning(
      '[crossref-mcp-server] CROSSREF_MAILTO is not set, so requests use the anonymous Crossref pool and its lower rate limits. Set CROSSREF_MAILTO to your contact email for the higher limits of the polite pool.',
    );
  }
}

export function getCrossrefService(): CrossrefService {
  if (!_service) {
    throw new Error('CrossrefService not initialized — call initCrossrefService() in setup()');
  }
  return _service;
}
