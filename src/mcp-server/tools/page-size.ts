/**
 * @fileoverview Page-size inputs above their per-call cap are clamped by default, not rejected.
 * Every capped page already carries a continuation, so an oversized value has one reading: the
 * largest page allowed. Under `CROSSREF_CLAMP_LIMITS=true` (default) no `.max()` is attached to
 * the page-size schemas, and each handler clamps once at its head — logging the clamp and
 * incrementing a bounded OTel counter — so every guard, request, slice, and continuation below it
 * reads the value the page is actually built from. Setting `CROSSREF_CLAMP_LIMITS=false` restores
 * schema-level `.max()` rejection at each input's cap.
 *
 * Each input has its own cap: Crossref's page maximum (1000 rows, or the whole deposited list),
 * lowered where a page of that size runs well past a megabyte on one caller surface. The measure
 * is per surface — `structuredContent` and `content[]` text each, never summed — because a client
 * reads one or the other; `structuredContent` is the heavier on every page measured. A list with
 * no upstream page maximum is sized on the heaviest record found, a page of works on ordinary
 * ones, since a cap set by the heaviest page cuts every light one too.
 *
 * crossref_search_works `rows` has two tiers, keyed on the names `fields` selects: the lower cap
 * when it selects one of `FREE_TEXT_FIELDS` in `search-works-fields.ts` (or is omitted, which
 * selects `abstract`), whatever else it selects, and `ROWS_CEILING` for every other selection. At
 * 1000 rows every name of the higher tier together measures ~1.2 MB of `structuredContent` on
 * journal articles of 2025, and ~2.1 MB on NIH-funded ones, the heaviest population measured. The
 * other lists — funders, a journal title query (whose 1000 journals with their coverage measure
 * ~1.05 MB), and a funder's or a journal's works — are capped at `ROWS_CEILING`.
 *
 * A cap bounds what this server returns, not what Crossref will assemble: a page under either
 * `rows` cap whose works carry very long author lists can still pass Crossref's own limit, which
 * it refuses with a 500 (`page_too_large`).
 * @module mcp-server/tools/page-size
 */

import { z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';
import { ATTR_MCP_TOOL_NAME, createCounter } from '@cyanheads/mcp-ts-core/utils';

/** Crossref's own `rows` maximum, and the per-call cap on every list not capped lower. */
export const ROWS_CEILING = 1000;

/**
 * Cap on crossref_search_works `rows` when `fields` selects `abstract` or `assertion`, or is
 * omitted: free text of any length, with no per-work limit. 1000 journal articles of 2025 under
 * the default names measure ~1.58 MB of `structuredContent`, ~0.69 MB without `abstract`.
 */
export const SEARCH_WORKS_ROWS_CAP = 500;
/**
 * Cap on crossref_search_works `authorLimit`, per work, on the author, editor, and contributor
 * lists alike: six whole consortium author lists pass 0.6 MB, and the longest editor list found has 10.
 */
export const SEARCH_WORKS_AUTHOR_LIMIT_CAP = 500;
/** Cap on crossref_search_works `funderLimit`, per work: above the longest list found, 381. */
export const SEARCH_WORKS_FUNDER_LIMIT_CAP = 500;
/** Cap on crossref_get_work `limit`: the longest author list sampled (5,156) is ~0.3 MB whole. */
export const GET_WORK_LIMIT_CAP = 10_000;
/**
 * Cap on crossref_get_references `limit`: 4,000 references measure ~0.9 MB of `structuredContent`;
 * the longest list sampled, 25,814, runs to 5.9 MB whole.
 */
export const GET_REFERENCES_LIMIT_CAP = 4000;

/** Closed union of tool names that invoke `clampPageSize` — bounds OTel metric cardinality. */
export type ClampToolName =
  | 'crossref_search_works'
  | 'crossref_search_journals'
  | 'crossref_search_funders'
  | 'crossref_get_work'
  | 'crossref_get_references'
  | 'crossref_format_citations';

/** Closed union of page-size parameter names — bounds OTel metric cardinality. */
export type ClampParamName = 'rows' | 'authorLimit' | 'funderLimit' | 'limit' | 'dois';

/** Minimal logger surface used to record each page-size clamp. */
export interface ClampLogger {
  info(message: string, data?: Record<string, unknown>): void;
}

const ClampLimitsSchema = z.object({
  clampLimits: z.stringbool().default(true),
});

/**
 * Module-scope OTel counter for clamped page-size inputs. Binds lazily on `.add()` to the current
 * global `MeterProvider` and records only bounded author-defined attributes (`mcp.tool.name`, `param`).
 */
const pageSizeClampedCounter = createCounter(
  'crossref.page_size.clamped',
  'Number of oversized page-size inputs clamped to their per-call cap',
  '{clamps}',
);

/**
 * Reads `CROSSREF_CLAMP_LIMITS` safely at module load via `parseEnvConfig` (loading `.env` under
 * Node and normalizing blank/`${…}` placeholders). Invalid values return `true` here so module
 * import never exits on a raw stack trace — `getServerConfig()` in `setup()` validates the full
 * schema and prints the startup `ConfigurationError` banner naming `CROSSREF_CLAMP_LIMITS`.
 */
export function isClampLimitsEnabled(): boolean {
  try {
    return parseEnvConfig(ClampLimitsSchema, { clampLimits: 'CROSSREF_CLAMP_LIMITS' }).clampLimits;
  } catch {
    return true;
  }
}

/**
 * Builds the integer schema for a page-size input. Under the default clamping posture no `.max()`
 * is attached so oversized values reach the handler and clamp with a notice; when
 * `CROSSREF_CLAMP_LIMITS=false`, `.max(cap)` restores schema-level rejection at `cap`.
 */
export function pageSizeSchema(min: number, cap: number, fallback: number) {
  const base = z.number().int().min(min);
  return (isClampLimitsEnabled() ? base : base.max(cap)).default(fallback);
}

/** A page-size input after the per-call cap is applied. */
export interface ClampedPageSize {
  /** Disclosure naming the requested value and the cap. Present only when the cap cut the request. */
  notice?: string;
  /** The page size every downstream read uses. */
  value: number;
}

/**
 * A list's page inside its route's offset window: the rows that fit below `ceiling` at `offset`
 * (which the caller has checked is below it), and when that cut the page, the sentence saying so
 * without its closing punctuation. `limit` completes "would pass the …" in that sentence. The
 * per-call cap folds into it when it also cut the request, so the rows requested and the rows
 * applied are each named once.
 */
export function fitWindow(
  offsetName: 'offset' | 'works_offset',
  offset: number,
  ceiling: number,
  limit: string,
  requested: number,
  capped: ClampedPageSize,
): { rows: number; cut?: string } {
  const rows = Math.min(capped.value, ceiling - offset);
  if (rows === capped.value) return { rows };
  const over = capped.notice
    ? `rows ${requested} is above the per-call cap of ${capped.value}, and ${offsetName} ${offset} + ${capped.value}`
    : `${offsetName} ${offset} + rows ${requested}`;
  return { rows, cut: `${over} would pass the ${limit}, so ${rows} was applied` };
}

/**
 * Clamp `requested` to `cap`. When clamping occurs, returns the disclosure notice, logs one
 * structured `info` record via `context.log`, and increments the bounded OTel counter.
 */
export function clampPageSize(
  name: ClampParamName,
  requested: number,
  cap: number,
  context: { tool: ClampToolName; log: ClampLogger },
): ClampedPageSize {
  if (requested <= cap) return { value: requested };
  context.log.info('Clamped page-size input to per-call cap', {
    tool: context.tool,
    param: name,
    requested,
    applied: cap,
  });
  pageSizeClampedCounter.add(1, { [ATTR_MCP_TOOL_NAME]: context.tool, param: name });
  return {
    value: cap,
    notice: `${name} ${requested} is above the per-call cap of ${cap}, so ${cap} was applied.`,
  };
}
