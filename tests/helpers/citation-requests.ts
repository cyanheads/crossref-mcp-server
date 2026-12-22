/**
 * @fileoverview The two requests a citation batch sends, for tests that drive it over a fetch
 * fake: the URL a DOI's citation is read from, and the one `/works` request asking which updates
 * are recorded against the works cited, answered as Crossref answers it.
 * @module tests/helpers/citation-requests
 */

import { workList } from './crossref-responses.js';

const BASE_URL = 'https://api.crossref.test';

/** The URL a DOI's citation is read from. */
export const transformUrl = (doi: string) =>
  `${BASE_URL}/works/${encodeURIComponent(doi)}/transform`;

/** Matches the request for the updates recorded against a batch. */
export const UPDATE_CHECK = /^https:\/\/api\.crossref\.test\/works\?/;

/** The DOIs an update check asks about, as sent. */
export function askedAbout(request: Request): string[] {
  const filter = new URL(request.url).searchParams.get('filter') ?? '';
  return filter.split(',').map((pair) => pair.replace(/^doi:/, ''));
}

/** A retraction as Crossref lists it in `updated-by` (`10.1103/physrevlett.125.016001`). */
export const RETRACTION = {
  DOI: '10.1103/physrevlett.125.079901',
  type: 'retraction',
  label: 'Retraction',
  source: 'retraction-watch',
  updated: {
    'date-parts': [[2020, 8, 14]],
    'date-time': '2020-08-14T00:00:00Z',
    timestamp: 1_597_363_200_000,
  },
  'record-id': '24033',
};

/** A correction the publisher deposited, which carries no record ID. */
export const CORRECTION = {
  DOI: '10.1016/s0140-6736(20)31249-6',
  type: 'correction',
  label: 'Correction',
  source: 'publisher',
  updated: { 'date-parts': [[2020, 5, 30]] },
};

/**
 * Answer an update check with a row per DOI asked about, in lower case as Crossref stores them,
 * carrying the entries `recorded` holds under it. `updated-by` is left off a work with none.
 */
export function answerUpdates(recorded: Record<string, unknown> = {}) {
  return (request: Request): Response =>
    workList(
      askedAbout(request).map((doi) => {
        const DOI = doi.toLowerCase();
        return { DOI, ...(DOI in recorded && { 'updated-by': recorded[DOI] }) };
      }),
    );
}
