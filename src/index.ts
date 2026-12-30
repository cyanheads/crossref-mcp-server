#!/usr/bin/env node
/**
 * @fileoverview crossref-mcp-server MCP server entry point.
 * @module index
 */

import { createApp } from '@cyanheads/mcp-ts-core';
import { allToolDefinitions } from './mcp-server/tools/definitions/index.js';
import { initCrossrefService } from './services/crossref/crossref-service.js';
import {
  getRetractionWatchService,
  initRetractionWatchService,
} from './services/retraction-watch/retraction-watch-service.js';

await createApp({
  name: 'crossref-mcp-server',
  title: 'crossref-mcp-server',
  /**
   * Every tool here is a single-round read of the Crossref REST API — nothing calls
   * `ctx.requestInput`, so no handler needs a session to come back to. Declared in `src/`
   * rather than left to `MCP_SESSION_MODE` alone so the posture travels with the code to
   * any deployment that does not set the variable; where it is set (Dockerfile,
   * `.env.example`) it still wins, and the schema default of `auto` — which resolves to
   * `stateful` — is not what an unconfigured host falls back to.
   */
  sessionMode: 'stateless',
  instructions:
    'Use the `crossref_*` tools for scholarly metadata from the Crossref REST API. Works are keyed by DOI (`10.NNNN/suffix`), journals by ISSN, funders by a Funder Registry ID (`100000001`) or its full DOI (`10.13039/100000001`), publishers by a numeric member ID. Typical flow: `crossref_search_works` finds a DOI, then `crossref_get_work` for the full record, `crossref_get_references` for outgoing citations, or `crossref_format_citations` for BibTeX, RIS, or CSL-styled bibliographies. To read or screen up to 100 known DOIs in one call, list them in the `doi` filter of `crossref_search_works` with `rows` set to their number; `updatedBy` on a row names its retractions and corrections. `crossref_search_journals` and `crossref_search_funders` cover venues and funders, `crossref_get_member` a publisher by name or by the `memberId` its works carry, and `crossref_get_prefix` the registrant of a DOI prefix. No incoming citations (use OpenAlex). Offset pages of works can repeat or skip some, whatever the sort; only a cursor walk reads a whole list, past ~10K included: `cursor="*"` with `sort="created"` on `crossref_search_works`, `works_cursor="*"` on the works lists of the journal and funder tools. A walk ends on the page that omits its continuation token. The crossref-guide skill (skill://crossref-guide/SKILL.md) carries the checks for confirming a citation match, filter syntax, publisher and prefix questions, and what a missing field proves.',
  tools: [...allToolDefinitions],
  resources: [],
  prompts: [],
  skills: 'skills',
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
  landing: {
    // Public catalog: serve full tool inventory to unauthenticated callers
    // even when MCP_AUTH_MODE is jwt or oauth.
    requireAuth: false,
  },
  setup(core) {
    initCrossrefService();
    initRetractionWatchService(core.config);
  },
  teardown() {
    return getRetractionWatchService().close();
  },
});
