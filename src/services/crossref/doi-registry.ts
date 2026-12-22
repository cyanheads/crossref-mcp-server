/**
 * @fileoverview What the DOI registry says about an identifier Crossref has no record for. Its two
 * requests are the only ones that leave Crossref: both are made only after a Crossref 404, both go
 * to `https://doi.org` whatever `CROSSREF_BASE_URL` says, and neither carries the polite-pool
 * `mailto`. One asks which registration agency holds the identifier; the other, for a DOI one of
 * the agencies in `CSL_AGENCIES` registered, reads the work's CSL-JSON citation inside the first
 * one's own timeout window.
 * @module services/crossref/doi-registry
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { requestCancelled } from '@cyanheads/mcp-ts-core/errors';
import type { CrossrefClient, Deadline, RequestScope } from './crossref-client.js';

/** The DOI registry's agency lookup; it takes a full DOI or a bare prefix after the slash. */
const DOI_REGISTRY_URL = 'https://doi.org/doiRA';

/**
 * The registry answers with a one-element array: `[{ DOI, RA: "DataCite" }]` when an agency holds
 * the identifier, `[{ DOI, status: "DOI does not exist" }]` (or another status) when none does.
 *
 * The agency name reaches error text, so it is held to the shape of one: a single token of
 * letters and digits, as every agency the registry names is spelled (Crossref, DataCite, mEDRA,
 * JaLC, KISTI, CNKI, ISTIC, Airiti, OP, EIDR, Public). No space or period, so a value carrying a
 * sentence never reaches the message. The pattern is anchored and is one bounded character class
 * with no nested quantifier, so it is linear in the value by construction.
 *
 * The status branch refuses an `RA` key outright. Without that, an entry whose agency name fails
 * the shape would still parse as a status once the stricter branch rejected it, and an identifier
 * the registry says an agency holds would read as one nobody registered.
 */
const RegistryAnswerSchema = z.tuple([
  z.union([
    z.object({ RA: z.string().regex(/^[\p{L}\p{N}][\p{L}\p{N}&-]{0,31}$/u) }),
    z.object({ status: z.string(), RA: z.never().optional() }),
  ]),
]);

/** doi.org itself: a DOI's own path, content-negotiated, answers with its agency's metadata. */
const DOI_RESOLVER_URL = 'https://doi.org';

/** The citation request asks for CSL-JSON, and a response in any other media type is not read. */
const CSL_MEDIA_TYPE = 'application/vnd.citationstyles.csl+json';

/**
 * The registration agencies, lowercased, whose DOIs doi.org was seen to answer with CSL-JSON.
 * The registry's spelling is matched case-insensitively, as the Crossref branch of the not-found
 * text matches it. CNKI, ISTIC, and Airiti DOIs redirect to hosts that returned none — CNKI's to
 * the DOI's deposited landing page, a URL its registrant controls — so a DOI registered with an
 * agency not listed here is sent no citation request at all.
 */
const CSL_AGENCIES = new Set(['datacite', 'jalc', 'medra', 'kisti', 'op']);

/**
 * The CSL-JSON fields a citation reads. A string `title` is the one requirement: a body without
 * one is no citation. Any other field that arrives in another shape reads as absent rather than
 * costing the record its citation, since the agencies fill CSL unevenly — DataCite sends a null
 * `container-title`, JaLC no `type`, KISTI a name whose parts are both blank. Unread fields are
 * stripped.
 */
const CslNameSchema = z.object({
  given: z.string().optional().catch(undefined),
  family: z.string().optional().catch(undefined),
  literal: z.string().optional().catch(undefined),
});
const CslRecordSchema = z.object({
  title: z.string(),
  author: z.array(CslNameSchema).optional().catch(undefined),
  'container-title': z.string().optional().catch(undefined),
  issued: z
    .object({ 'date-parts': z.array(z.array(z.number().nullable())) })
    .optional()
    .catch(undefined),
  publisher: z.string().optional().catch(undefined),
  type: z.string().optional().catch(undefined),
});

/** A CSL-JSON record as doi.org serves it for a DOI another agency registered, as parsed. */
export type CslRecord = z.infer<typeof CslRecordSchema>;

/**
 * What the DOI registry says about an identifier Crossref has no record for: an agency holds
 * it (Crossref itself included), no agency has registered it, or no readable answer came back.
 * A DOI's lookup also carries the citation doi.org served for it, when the agency is one in
 * `CSL_AGENCIES` and the record was readable; a prefix's never does.
 */
export type RegistrationLookup =
  | { kind: 'registered'; agency: string; citation?: CslRecord }
  | { kind: 'unregistered' }
  | { kind: 'unknown' };

/**
 * Ask the DOI registry which registration agency holds a bare prefix (or a DOI) — read only
 * after Crossref has answered 404, to tell an identifier another agency registered from one
 * nobody did. One window of its own, the same per-attempt timeout every Crossref attempt
 * gets; see `readRegistry` for what it answers. A DOI's not-found lookup goes through
 * `getDoiRegistration` instead, which can also read the work's citation.
 */
export async function getRegistrationAgency(
  client: CrossrefClient,
  id: string,
  ctx: Context,
  scope?: RequestScope,
): Promise<RegistrationLookup> {
  using deadline = client.openWindow(ctx, scope);
  return await readRegistry(client, id, deadline, ctx);
}

/**
 * Ask the DOI registry which agency holds a DOI Crossref has answered 404 for, and when that
 * agency is one in `CSL_AGENCIES`, read the work's citation from doi.org. Both requests share
 * one window opened as the registry request starts, so the not-found path still ends within
 * the Crossref 404 plus one `CROSSREF_TIMEOUT_MS`: the citation request runs on what the
 * registry request left, and a citation still outstanding when the window closes is given up.
 * A citation that cannot be read leaves the lookup exactly as it is without one.
 */
export async function getDoiRegistration(
  client: CrossrefClient,
  doi: string,
  ctx: Context,
  scope?: RequestScope,
): Promise<RegistrationLookup> {
  using deadline = client.openWindow(ctx, scope);
  const lookup = await readRegistry(client, doi, deadline, ctx);
  if (lookup.kind !== 'registered' || !CSL_AGENCIES.has(lookup.agency.toLowerCase())) {
    return lookup;
  }
  const citation = await readCitation(client, doi, deadline, ctx);
  return citation ? { ...lookup, citation } : lookup;
}

/**
 * The registry's answer for one identifier, inside `deadline`. Best effort by design: one
 * attempt with no retry, and any failure to get a readable answer is `unknown`, which leaves
 * the caller's not-found text as it was. Caller cancellation is the one failure that is not
 * absorbed, and it is reworded here: `attempt` reports an abort as a cancelled Crossref
 * request, and this request did not go to Crossref.
 */
async function readRegistry(
  client: CrossrefClient,
  id: string,
  deadline: Deadline,
  ctx: Context,
): Promise<RegistrationLookup> {
  let body: unknown;
  try {
    body = await client.attempt<unknown>(
      `${DOI_REGISTRY_URL}/${encodeURIComponent(id)}`,
      client.registryUserAgent,
      deadline,
      ctx,
    );
  } catch (err) {
    if (ctx.signal.aborted) {
      throw requestCancelled('DOI registry lookup cancelled by caller.', undefined, {
        cause: err,
      });
    }
    return { kind: 'unknown' };
  }
  const parsed = RegistryAnswerSchema.safeParse(body);
  if (!parsed.success) return { kind: 'unknown' };
  const [answer] = parsed.data;
  if (!('status' in answer)) return { kind: 'registered', agency: answer.RA };
  return answer.status === 'DOI does not exist' ? { kind: 'unregistered' } : { kind: 'unknown' };
}

/**
 * A DOI's citation, read from doi.org by content negotiation inside `deadline` — doi.org
 * redirects to the registering agency's metadata service, and `fetch` follows. One attempt,
 * no retry, no cache. The body is read only from a 200 in `CSL_MEDIA_TYPE` and is cancelled
 * unread otherwise; every outcome short of a CSL-JSON record with a string title — a failure
 * status, a timeout, a network error, another media type, a body that is not JSON or not a
 * record — is `undefined`. Caller cancellation alone is rethrown, worded for this request.
 */
async function readCitation(
  client: CrossrefClient,
  doi: string,
  deadline: Deadline,
  ctx: Context,
): Promise<CslRecord | undefined> {
  try {
    const response = await fetch(`${DOI_RESOLVER_URL}/${encodeURIComponent(doi)}`, {
      signal: deadline.signal,
      headers: { 'User-Agent': client.registryUserAgent, Accept: CSL_MEDIA_TYPE },
    });
    const mediaType = response.headers.get('content-type')?.split(';', 1)[0]?.trim();
    if (response.status !== 200 || mediaType?.toLowerCase() !== CSL_MEDIA_TYPE) {
      await response.body?.cancel();
      return;
    }
    const parsed = CslRecordSchema.safeParse(JSON.parse(await response.text()));
    return parsed.success ? parsed.data : undefined;
  } catch (err) {
    if (ctx.signal.aborted) {
      throw requestCancelled('DOI citation lookup cancelled by caller.', undefined, {
        cause: err,
      });
    }
    return;
  }
}
