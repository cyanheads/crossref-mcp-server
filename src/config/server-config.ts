/**
 * @fileoverview Server-specific configuration for crossref-mcp-server.
 * Parses CROSSREF_MAILTO, CROSSREF_BASE_URL, CROSSREF_TIMEOUT_MS, CROSSREF_CLAMP_LIMITS,
 * CROSSREF_NORMALIZE_INPUTS, and CROSSREF_RETRACTION_REASONS from the environment.
 * @module config/server-config
 */

import { z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';

const ServerConfigSchema = z.object({
  mailto: z
    .string()
    .email()
    .optional()
    .describe('Contact email embedded in the polite-pool User-Agent header'),
  baseUrl: z.string().url().default('https://api.crossref.org').describe('Crossref API base URL'),
  timeoutMs: z.coerce
    .number()
    .min(1000)
    .max(60_000)
    .default(10_000)
    .describe('Per-attempt timeout in milliseconds'),
  clampLimits: z
    .stringbool()
    .default(true)
    .describe(
      'Clamp oversized page-size inputs (rows, authorLimit, funderLimit, limit, and the length of dois) to their per-call caps with a notice instead of rejecting them at schema validation',
    ),
  normalizeInputs: z
    .stringbool()
    .default(true)
    .describe(
      'Accept a DOI or funder DOI in the form it was pasted (padded, labeled "DOI: ", bracketed or quoted, a doi.org link without its scheme or on www.doi.org, or with its slash percent-encoded) instead of rejecting it at schema validation',
    ),
  retractionReasons: z
    .stringbool()
    .default(false)
    .describe(
      'Return the reasons Retraction Watch records with each retraction-watch update, from a file of about 70 MB downloaded on first use and renewed daily',
    ),
});

export type ServerConfig = z.infer<typeof ServerConfigSchema>;

let _config: ServerConfig | undefined;

export function getServerConfig(): ServerConfig {
  _config ??= parseEnvConfig(ServerConfigSchema, {
    mailto: 'CROSSREF_MAILTO',
    baseUrl: 'CROSSREF_BASE_URL',
    timeoutMs: 'CROSSREF_TIMEOUT_MS',
    clampLimits: 'CROSSREF_CLAMP_LIMITS',
    normalizeInputs: 'CROSSREF_NORMALIZE_INPUTS',
    retractionReasons: 'CROSSREF_RETRACTION_REASONS',
  });
  return _config;
}
