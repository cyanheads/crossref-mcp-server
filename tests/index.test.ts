/**
 * @fileoverview The options `src/index.ts` hands `createApp`, read by importing the entry point
 * against a stubbed `createApp`. The server `instructions` reach every client on `initialize`,
 * and they are built before the framework loads `.env`, so they carry nothing that depends on
 * the server's configuration — and no advice a caller, who cannot configure the server, could act on.
 * @module tests/index.test
 */

import { beforeAll, describe, expect, it, vi } from 'vitest';
import { allToolDefinitions } from '@/mcp-server/tools/definitions/index.js';

const { createApp } = vi.hoisted(() => ({ createApp: vi.fn() }));

vi.mock('@cyanheads/mcp-ts-core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@cyanheads/mcp-ts-core')>()),
  createApp,
}));

describe('server instructions', () => {
  let instructions: string;

  beforeAll(async () => {
    await import('@/index.js');
    instructions = createApp.mock.calls[0]?.[0]?.instructions;
  });

  it('tell callers nothing about configuring the polite-pool mailto', () => {
    expect(typeof instructions).toBe('string');
    expect(instructions).not.toContain('CROSSREF_MAILTO');
    expect(instructions).not.toMatch(/polite/i);
  });

  it('name every tool, the batch route for known DOIs, and the published skill', () => {
    for (const { name } of allToolDefinitions) expect(instructions).toContain(`\`${name}\``);
    expect(instructions).toContain('list them in the `doi` filter of `crossref_search_works`');
    expect(instructions).toContain('skill://crossref-guide/SKILL.md');
  });

  it('name a cursor walk as the only complete read, and say what offset pages do', () => {
    expect(instructions).toContain(
      'Offset pages of works can repeat or skip some, whatever the sort; only a cursor walk reads a whole list',
    );
    expect(instructions).toContain('`cursor="*"` with `sort="created"` on `crossref_search_works`');
    expect(instructions).toContain('`works_cursor="*"`');
  });
});
