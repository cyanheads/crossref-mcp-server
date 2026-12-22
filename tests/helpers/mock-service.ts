/**
 * @fileoverview The shared call deadline for tests that hand a tool a stubbed `CrossrefService`:
 * the `openCall` such a stub needs, and what the scope built from it looks like on a stubbed
 * method's arguments.
 * @module tests/helpers/mock-service
 */

import { expect } from 'vitest';
import type { SharedDeadline } from '@/services/crossref/crossref-client.js';

const LIMIT_MS = 50_000;

/** Stands in for `CrossrefService.openCall`. */
export function openCall(): SharedDeadline {
  return { endsAt: Date.now() + LIMIT_MS, limitMs: LIMIT_MS };
}

/** Matches the scope a tool passes each request once it has opened its call. */
export const CALL_SCOPE = { deadline: { endsAt: expect.any(Number), limitMs: LIMIT_MS } };
