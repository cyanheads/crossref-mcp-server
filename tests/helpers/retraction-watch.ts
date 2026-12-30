/**
 * @fileoverview The Retraction Watch CSV for tests that read it over a fetch fake: ten records as
 * Crossref publishes them, picked for their quoting (`tests/fixtures/retraction-watch/records.csv`),
 * the reasons each one holds, and responses that arrive, stall, or break off as the test says.
 * @module tests/helpers/retraction-watch
 */

import { readFileSync } from 'node:fs';

/** Matches the request for the data. */
export const DATA_URL =
  'https://gitlab.com/crossref/retraction-watch-data/-/raw/main/retraction_watch.csv';

/** The published header and ten published records, byte for byte. */
export const CSV: Uint8Array<ArrayBuffer> = new Uint8Array(
  readFileSync(new URL('../fixtures/retraction-watch/records.csv', import.meta.url)),
);

/** The reasons under each record ID of `CSV`, read off the file by hand. */
export const REASONS: Readonly<Record<string, readonly string[]>> = {
  '24033': ['Error in Analyses', 'Error in Results and/or Conclusions'],
  '537': ['Error in Text', 'Upgrade/Update of Prior Notice(s)'],
  '360': ['Notice - Limited or No Information', 'Objections by Third Party'],
  '227': ['Error in Data', 'Notice - Limited or No Information'],
  '75037': ['Error by Journal/Publisher', 'Removed'],
  '44587': [
    'Error in Analyses',
    'Error in Results and/or Conclusions',
    'Unreliable Results and/or Conclusions',
  ],
  '72916': ['Error in Text'],
  '62937': [
    'Concerns/Issues about Results and/or Conclusions',
    'Investigation by Journal/Publisher',
    'Updated to Retraction',
  ],
  // The one published list that opens with a semicolon.
  '73537': [
    'Concerns/Issues about Image',
    'Duplication of/in Image',
    'Euphemisms for Duplication',
    'Investigation by Journal/Publisher',
    'Investigation by Third Party',
    'Objections by Author(s)',
    'Unreliable Results and/or Conclusions',
  ],
  // The longest published list.
  '64492': [
    'Concerns/Issues about Data',
    'Concerns/Issues about Image',
    'Concerns/Issues about Article',
    'Concerns/Issues about Results and/or Conclusions',
    'Duplication of Data',
    'Duplication of/in Article',
    'Duplication of/in Image',
    'Error in Data',
    'Error in Image',
    'Euphemisms for Duplication',
    'Euphemisms for Plagiarism',
    'Investigation by Journal/Publisher',
    'Plagiarism of Data',
    'Plagiarism of Image',
    'Unreliable Data',
    'Unreliable Image',
    'Unreliable Results and/or Conclusions',
  ],
};

/** What a body does once its bytes are out: end, break off as a dropped connection does, or stall. */
export type BodyEnd = 'end' | 'drop' | 'stall';

/** A body the test feeds, which fails with the request's abort reason as a fetched one does. */
export function fedBody(request: Request) {
  let controller: ReadableStreamDefaultController<Uint8Array>;
  const state = { cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
      request.signal.addEventListener('abort', () => c.error(request.signal.reason), {
        once: true,
      });
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return {
    stream,
    state,
    push: (chunk: Uint8Array) => controller.enqueue(chunk),
    finish(how: BodyEnd) {
      if (how === 'end') controller.close();
      if (how === 'drop') controller.error(new TypeError('terminated'));
    },
  };
}

/** Answer with `bytes` in two chunks, then `how`. */
export function answerData(
  bytes: Uint8Array = CSV,
  { how = 'end', etag = '"v1"' }: { how?: BodyEnd; etag?: string | null } = {},
) {
  return (request: Request): Response => {
    const body = fedBody(request);
    const half = bytes.length >> 1;
    body.push(bytes.subarray(0, half));
    body.push(bytes.subarray(half));
    body.finish(how);
    return new Response(body.stream, {
      headers: { 'content-type': 'text/plain; charset=utf-8', ...(etag !== null && { etag }) },
    });
  };
}
