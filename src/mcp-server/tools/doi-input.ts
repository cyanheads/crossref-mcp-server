/**
 * @fileoverview The DOI arguments four tools share: `doi`, the items of `dois`, and `funder_doi`.
 * A DOI arrives as it was copied, and every form that names exactly one DOI reads as that DOI.
 * Under `CROSSREF_NORMALIZE_INPUTS=true` (default) the schemas advertise a pattern that finds the
 * DOI inside its wrapping and then check what is left against the bare form; `false` restores the
 * patterns that take a bare DOI, a `https://doi.org/` or `https://dx.doi.org/` link, and a `doi:`
 * prefix, and nothing else. What the text means is `parseDoi`'s to say, in `doi.ts`; this module
 * is the schemas, the text that describes them, and the record of each value the looser pattern
 * let in.
 *
 * The schemas check a string and never transform it, so `tools/list` advertises a plain string
 * with a `pattern`, and the handler reads the argument once, through `readDoi` or `readFunderDoi`.
 * @module mcp-server/tools/doi-input
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';
import { ATTR_MCP_TOOL_NAME, createCounter } from '@cyanheads/mcp-ts-core/utils';
import { BARE_DOI, type DoiReading, parseDoi, parseFunderId } from '@/services/crossref/doi.js';

/** Closed union of the tools that take one of these inputs, which bounds OTel metric cardinality. */
export type DoiInputToolName =
  | 'crossref_get_work'
  | 'crossref_get_references'
  | 'crossref_format_citations'
  | 'crossref_search_funders';

/** Closed union of the input names, which bounds OTel metric cardinality. */
export type DoiInputParamName = 'doi' | 'dois' | 'funder_doi';

/** Minimal logger surface used to record each value read from a looser form. */
export type DoiInputLogger = Pick<Context['log'], 'info'>;

type DoiInputContext = { tool: DoiInputToolName; log: DoiInputLogger };

/** A bare DOI, or one behind `https://doi.org/`, `https://dx.doi.org/`, or `doi:`. */
const STRICT_DOI = /^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:)?10\.\d{4,9}\/\S+$/i;
/** The start of a DOI anywhere in the text, its slash percent-encoded or not. */
const LOOSE_DOI = /10\.\d{4,9}(?:\/|%2[Ff])\S/;
/** A bare registry ID, or its full DOI behind the same three prefixes. */
const STRICT_FUNDER_DOI = /^(?:(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:)?10\.13039\/)?\d+$/i;
/** One registry ID, after its DOI prefix or not, with no digits outside it. */
const LOOSE_FUNDER_DOI = /^\D*(?:10\.13039(?:\/|%2[Ff]))?\d+\D*$/;

const DOI_MESSAGE =
  'DOI must be "10." followed by 4–9 digits and a slash, e.g. "10.1038/nature12373", optionally wrapped in its resolver ("https://doi.org/…", "doi:…").';
const FUNDER_DOI_MESSAGE =
  'Funder DOI must be the bare registry ID ("100000001") or the full DOI "10.13039/" followed by digits ("10.13039/100000001"), optionally behind a doi: or https://doi.org/ prefix.';

const NormalizeInputsSchema = z.object({
  normalizeInputs: z.stringbool().default(true),
});

/**
 * Module-scope OTel counter for values only the looser pattern admits. Binds lazily on `.add()` to
 * the current global `MeterProvider` and records only bounded attributes (`mcp.tool.name`, `param`).
 */
const inputNormalizedCounter = createCounter(
  'crossref.doi_input.normalized',
  'Number of DOI and funder ID inputs read from a form other than a bare or resolver-wrapped one',
  '{inputs}',
);

/**
 * Reads `CROSSREF_NORMALIZE_INPUTS` at module load, the way `isClampLimitsEnabled` reads its
 * switch: an invalid value returns `true` here so importing a tool never throws, and
 * `getServerConfig()` in `setup()` rejects it with the startup banner that names the variable.
 */
export function isNormalizeInputsEnabled(): boolean {
  try {
    return parseEnvConfig(NormalizeInputsSchema, { normalizeInputs: 'CROSSREF_NORMALIZE_INPUTS' })
      .normalizeInputs;
  } catch {
    return true;
  }
}

/** The schema for one DOI: `doi` itself, or an item of `dois`. */
export function doiSchema(): z.ZodString {
  if (!isNormalizeInputsEnabled()) return z.string().regex(STRICT_DOI, { message: DOI_MESSAGE });
  return z
    .string()
    .regex(LOOSE_DOI, { message: DOI_MESSAGE, abort: true })
    .refine((raw) => BARE_DOI.test(parseDoi(raw).doi), { message: DOI_MESSAGE });
}

/** The schema for a funder's full DOI or bare registry ID. */
export function funderDoiSchema(): z.ZodString {
  if (!isNormalizeInputsEnabled()) {
    return z.string().regex(STRICT_FUNDER_DOI, { message: FUNDER_DOI_MESSAGE });
  }
  return z
    .string()
    .regex(LOOSE_FUNDER_DOI, { message: FUNDER_DOI_MESSAGE, abort: true })
    .refine((raw) => parseFunderId(raw) !== undefined, { message: FUNDER_DOI_MESSAGE });
}

/** The sentence naming the written forms a DOI input takes besides the bare DOI. */
export function doiFormsText(): string {
  return isNormalizeInputsEnabled()
    ? 'Also accepted around the DOI: a doi.org link (dx.doi.org and www.doi.org too, with or without "https://"), a "doi:" or "DOI" label, spaces, and one pair of brackets or quotation marks.'
    : 'A resolver-wrapped form ("https://doi.org/…", "https://dx.doi.org/…", "doi:…") is accepted and unwrapped.';
}

/** The sentence saying what happens to a DOI Crossref has no record for as given. */
export const DOI_RETRY_TEXT =
  "A DOI not found as given is looked up again with percent-encoding decoded, a link's query string, fragment, and trailing slashes removed, and invisible characters and trailing sentence punctuation dropped; notice then names both DOIs.";

/** The clause of a `notice` description for what `respelledDoiNotice` writes. */
export const RESPELLED_DOI_NOTICE_TEXT =
  "When a DOI was found only after cleanup (percent-encoding decoded, a link's query string, fragment, or trailing slashes removed, invisible characters or trailing punctuation dropped), the DOI as given and the DOI it was found as.";

/** The description of a single `doi` input. */
export function doiDescription(): string {
  return `DOI in the format "10.NNNN/suffix", e.g. "10.1038/nature12373". ${doiFormsText()} ${DOI_RETRY_TEXT}`;
}

/** Log and count `given` when only the looser pattern admits it. */
function recordLooseForm(
  param: DoiInputParamName,
  given: string,
  read: string,
  strict: RegExp,
  context: DoiInputContext,
): void {
  if (strict.test(given)) return;
  context.log.info('Read a DOI input from a pasted form', {
    tool: context.tool,
    param,
    given,
    read,
  });
  inputNormalizedCounter.add(1, { [ATTR_MCP_TOOL_NAME]: context.tool, param });
}

/**
 * Read a validated `doi`, or one item of `dois`: the DOI to ask Crossref for, and the one to ask
 * for after a 404. Logs one `info` record and increments the counter for a value only the looser
 * pattern admits, so call it once per value.
 */
export function readDoi(param: 'doi' | 'dois', raw: string, context: DoiInputContext): DoiReading {
  const reading = parseDoi(raw);
  recordLooseForm(param, raw, reading.doi, STRICT_DOI, context);
  return reading;
}

/**
 * Read a validated, non-blank `funder_doi`: the bare registry ID or the `10.13039/` DOI, whichever
 * the caller gave. Records a looser form as `readDoi` does.
 */
export function readFunderDoi(raw: string, context: DoiInputContext): string {
  const id = parseFunderId(raw);
  if (id === undefined) throw new Error(`readFunderDoi was given no funder ID: ${raw}`);
  recordLooseForm('funder_doi', raw, id, STRICT_FUNDER_DOI, context);
  return id;
}

/**
 * The notice for DOIs Crossref has under a spelling other than the one given, naming both for
 * each. `undefined` when there are none.
 */
export function respelledDoiNotice(
  respelled: readonly { typed: string; found: string }[],
): string | undefined {
  const [first, ...more] = respelled;
  if (first === undefined) return;
  if (more.length === 0) {
    return `No Crossref record was found for ${first.typed}; it was found as ${first.found}.`;
  }
  const pairs = respelled.map(({ typed, found }) => `${typed} → ${found}`).join('; ');
  return `No Crossref record was found for ${respelled.length} DOIs as given; each was found as the DOI after its arrow: ${pairs}.`;
}
