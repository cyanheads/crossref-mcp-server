#!/usr/bin/env node
/**
 * @fileoverview crossref-mcp-server MCP server entry point.
 * @module index
 */

import { createApp } from '@cyanheads/mcp-ts-core';
import { allToolDefinitions } from './mcp-server/tools/definitions/index.js';
import { initCrossrefService } from './services/crossref/crossref-service.js';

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
    'Use the `crossref_*` tools for scholarly metadata from the Crossref REST API. Works are keyed by DOI (`10.NNNN/suffix`), journals by ISSN, funders by a Funder Registry ID (`100000001`) or its full DOI (`10.13039/100000001`). Typical flow: `crossref_search_works` finds a DOI, then `crossref_get_work` for the full record, `crossref_get_references` for outgoing citations, or `crossref_format_citations` for BibTeX, RIS, or CSL-styled bibliographies; `crossref_search_journals` and `crossref_search_funders` cover venues and funders. No incoming citations (use OpenAlex). Offset pages of works can repeat or skip some, whatever the sort; only a cursor walk reads a whole list, past ~10K included: `cursor="*"` with `sort="created"` on `crossref_search_works` (with a query term and no `sort` it runs by relevance and can repeat or skip a record at a page boundary), `works_cursor="*"` on the works lists of `crossref_search_journals` / `crossref_search_funders` (newest-registered first; offset pages run newest-published first). The journal and funder name searches themselves take `offset` only. Each response names its own ceiling and continuation, and a cursor walk ends on the page that omits its continuation token — an empty page never carries one.',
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
  setup() {
    initCrossrefService();
  },
});
