/**
 * @fileoverview The reasons Retraction Watch records for an update, added to the `retraction-watch`
 * entries of every tool that returns update links. Crossref carries such an entry's record ID and
 * never its reasons, so they are read from the data Crossref publishes beside its API. Off by
 * default (`CROSSREF_RETRACTION_REASONS`), when the output schema leaves the field out and nothing
 * is requested. On, data that is not ready or can't be read costs an answer its reasons and nothing
 * else, and `notice` says so.
 * @module mcp-server/tools/retraction-reasons
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';
import type { WorkUpdates } from '@/mcp-server/tools/work-updates.js';
import { getRetractionWatchService } from '@/services/retraction-watch/retraction-watch-service.js';

const RetractionReasonsSchema = z.object({
  retractionReasons: z
    .stringbool()
    .default(false)
    .describe('Return the reasons Retraction Watch records with each retraction-watch update'),
});

/**
 * Whether this server supplies reasons. A malformed value reads as `false` here, and
 * `getServerConfig()` reports it in `setup()`.
 */
function isRetractionReasonsEnabled(): boolean {
  try {
    return parseEnvConfig(RetractionReasonsSchema, {
      retractionReasons: 'CROSSREF_RETRACTION_REASONS',
    }).retractionReasons;
  } catch {
    return false;
  }
}

/** `isRetractionReasonsEnabled`, read once as the output schemas that depend on it are built. */
export const SUPPLIES_REASONS = isRetractionReasonsEnabled();

/**
 * Set `reasons` on each `retraction-watch` entry of these works that has a record ID, and return
 * what the response's `notice` has to say of them: whose they are and when they were read, the
 * record IDs the data does not hold, the records it files under another nature than the type of the
 * entry, or that it was not read. Returns nothing, and requests nothing, when no entry has a record
 * ID. Rejects only when the caller cancels.
 */
export async function addRetractionReasons(
  works: readonly WorkUpdates[],
  { signal }: Pick<Context, 'signal'>,
): Promise<string[]> {
  if (!SUPPLIES_REASONS) return [];
  const entries = works
    .flatMap(({ updatedBy = [], updateTo = [] }) => [...updatedBy, ...updateTo])
    .flatMap((update) =>
      update.source === 'retraction-watch' && update.recordId !== undefined
        ? [{ update, recordId: update.recordId }]
        : [],
    );
  if (entries.length === 0) return [];

  const data = await getRetractionWatchService().read(signal);
  if (data === undefined) {
    return [
      'The reasons for the retraction-watch entries were not read for this answer, so none carries reasons here. The same call may return them later.',
    ];
  }
  const missing = new Set<string>();
  const filedOtherwise = new Set<string>();
  for (const { update, recordId } of entries) {
    const record = data.byRecordId.get(recordId);
    if (!record) {
      missing.add(recordId);
      continue;
    }
    update.reasons = [...record.reasons];
    if (record.nature !== '' && updateType(record.nature) !== update.type) {
      filedOtherwise.add(
        `record ${recordId} as "${record.nature}", where its entry says "${update.type}"`,
      );
    }
  }
  const readOn = data.readAt.toISOString().slice(0, 10);
  const notices: string[] = [];
  if (entries.some(({ update }) => update.reasons)) {
    notices.push(
      `The reasons are from the Retraction Watch data Crossref publishes (https://gitlab.com/crossref/retraction-watch-data), read on ${readOn}.`,
    );
  }
  if (missing.size > 0) {
    notices.push(
      `The Retraction Watch data read on ${readOn} does not hold ${missing.size === 1 ? 'record' : 'records'} ${[...missing].join(', ')}, so no reasons are given for ${missing.size === 1 ? 'it' : 'them'}.`,
    );
  }
  if (filedOtherwise.size > 0) {
    notices.push(
      `Retraction Watch files ${[...filedOtherwise].join(', and ')}: check the page of the work at its publisher before relying on that type.`,
    );
  }
  return notices;
}

/**
 * The update type Crossref gives a notice of this nature. It has none for a reinstatement, and types
 * the entry of a reinstated paper as a retraction.
 */
function updateType(nature: string): string {
  return nature.toLowerCase().replaceAll(' ', '_');
}
