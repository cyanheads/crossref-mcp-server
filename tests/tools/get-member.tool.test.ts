/**
 * @fileoverview Tests for the crossref_get_member tool.
 * @module tests/tools/get-member.tool.test
 */

import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getMemberTool } from '@/mcp-server/tools/definitions/get-member.tool.js';
import { blockText, renderedText } from '../helpers/content.js';

// Mock the service module so tests never hit the network
vi.mock('@/services/crossref/crossref-service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/crossref/crossref-service.js')>();
  return {
    ...actual,
    getCrossrefService: vi.fn(),
  };
});

import { getCrossrefService } from '@/services/crossref/crossref-service.js';

const mockGetMember = vi.fn();

beforeEach(() => {
  vi.mocked(getCrossrefService).mockReturnValue({
    getMember: mockGetMember,
  } as unknown as ReturnType<typeof getCrossrefService>);
  mockGetMember.mockReset();
});

/** Minimal but realistic raw Crossref member record (shape mirrors the live /members/{id} response). */
function makeRawMember(overrides: Record<string, unknown> = {}) {
  return {
    id: 297,
    'primary-name': 'Springer Science and Business Media LLC',
    names: [
      'Springer Science and Business Media LLC',
      'Springer-Verlag',
      'Springer (Biomed Central Ltd.)',
    ],
    prefixes: ['10.1007', '10.1038', '10.1186'],
    prefix: [
      { name: 'Springer-Verlag', value: '10.1007' },
      { name: 'Springer Nature', value: '10.1038' },
    ],
    counts: {
      'current-dois': 2401320,
      'backfile-dois': 16326264,
      'total-dois': 18727584,
    },
    'counts-type': {
      all: {
        'journal-article': 11168081,
        'book-chapter': 7312822,
        book: 370941,
        'posted-content': 351969,
        proceedings: 0,
      },
      current: {},
      backfile: {},
    },
    coverage: {
      'references-current': 0.8656243232888579,
      'references-backfile': 0.7042172661179557,
      'abstracts-current': 0.2459951193510236,
      'abstracts-backfile': 0.07027088377353202,
    },
    flags: {
      deposits: true,
      'deposits-articles': true,
      'deposits-references-current': true,
    },
    location: 'Dordrecht, GX, Netherlands',
    tokens: ['springer'],
    'last-status-check-time': 1783897818337,
    ...overrides,
  };
}

describe('getMemberTool', () => {
  it('returns projected publisher metadata for a valid member ID', async () => {
    const ctx = createMockContext({ errors: getMemberTool.errors });
    mockGetMember.mockResolvedValue(makeRawMember());

    const input = getMemberTool.input.parse({ member_id: 297 });
    const result = await getMemberTool.handler(input, ctx);

    expect(result.id).toBe(297);
    expect(result.primaryName).toBe('Springer Science and Business Media LLC');
    expect(result.location).toBe('Dordrecht, GX, Netherlands');
    expect(result.prefixes).toContain('10.1038');
    expect(result.counts?.totalDois).toBe(18727584);
    expect(result.counts?.currentDois).toBe(2401320);
    expect(result.counts?.backfileDois).toBe(16326264);
    expect(result.deposits).toBe(true);
    expect(result.depositsArticles).toBe(true);
  });

  it('filters the primary name out of the alternate names list', async () => {
    const ctx = createMockContext({ errors: getMemberTool.errors });
    mockGetMember.mockResolvedValue(makeRawMember());

    const input = getMemberTool.input.parse({ member_id: 297 });
    const result = await getMemberTool.handler(input, ctx);

    expect(result.names).not.toContain('Springer Science and Business Media LLC');
    expect(result.names).toContain('Springer-Verlag');
  });

  it('decodes HTML entities in primaryName, names, and location', async () => {
    const ctx = createMockContext({ errors: getMemberTool.errors });
    mockGetMember.mockResolvedValue(
      makeRawMember({
        id: 8469,
        'primary-name': '&quot;Medycyna Praktyczna&quot; Spolka Jawna',
        names: ['&quot;Medycyna Praktyczna&quot; Spolka Jawna', 'Medycyna Praktyczna &amp; Co'],
        location: 'Krakow, Malopolskie &amp; Poland',
      }),
    );

    const input = getMemberTool.input.parse({ member_id: 8469 });
    const result = await getMemberTool.handler(input, ctx);

    expect(result.primaryName).toBe('"Medycyna Praktyczna" Spolka Jawna');
    expect(result.names).toEqual(['Medycyna Praktyczna & Co']);
    expect(result.location).toBe('Krakow, Malopolskie & Poland');

    const text = blockText(getMemberTool.format!(result)[0]);
    expect(text).toContain('## "Medycyna Praktyczna" Spolka Jawna');
    expect(text).not.toContain('&quot;');
  });

  /**
   * Crossref carries the same imprint name twice on some members — once escaped, once not.
   * Deduping on the raw strings passes the escaped copy through as an "alternate" name that
   * decodes to exactly the primary name, so the dedupe has to run on normalized values.
   */
  it('drops an alternate name that only differs from the primary name by escaping', async () => {
    const ctx = createMockContext({ errors: getMemberTool.errors });
    mockGetMember.mockResolvedValue(
      makeRawMember({
        id: 8469,
        'primary-name': '&quot;Medycyna Praktyczna&quot; Spolka Jawna',
        names: [
          '&quot;Medycyna Praktyczna&quot; Spolka Jawna',
          '"Medycyna Praktyczna" Spolka Jawna',
        ],
      }),
    );

    const input = getMemberTool.input.parse({ member_id: 8469 });
    const result = await getMemberTool.handler(input, ctx);

    expect(result.names).toBeUndefined();
  });

  it('normalizes coverage into per-category current/backfile pairs, sorted by category', async () => {
    const ctx = createMockContext({ errors: getMemberTool.errors });
    mockGetMember.mockResolvedValue(makeRawMember());

    const input = getMemberTool.input.parse({ member_id: 297 });
    const result = await getMemberTool.handler(input, ctx);

    const references = result.coverage?.find((c) => c.category === 'references');
    expect(references?.current).toBeCloseTo(0.8656, 3);
    expect(references?.backfile).toBeCloseTo(0.7042, 3);
    // Sorted alphabetically → abstracts precedes references
    expect(result.coverage?.[0]?.category).toBe('abstracts');
  });

  it('sorts worksByType by count descending and drops zero-count types', async () => {
    const ctx = createMockContext({ errors: getMemberTool.errors });
    mockGetMember.mockResolvedValue(makeRawMember());

    const input = getMemberTool.input.parse({ member_id: 297 });
    const result = await getMemberTool.handler(input, ctx);

    expect(result.worksByType?.[0]).toEqual({ type: 'journal-article', count: 11168081 });
    expect(result.worksByType?.[1]).toEqual({ type: 'book-chapter', count: 7312822 });
    // proceedings has count 0 and must be excluded
    expect(result.worksByType?.some((w) => w.type === 'proceedings')).toBe(false);
  });

  it('handles a sparse member — no coverage, counts, or flags', async () => {
    const ctx = createMockContext({ errors: getMemberTool.errors });
    mockGetMember.mockResolvedValue(
      makeRawMember({
        coverage: undefined,
        counts: undefined,
        'counts-type': undefined,
        flags: undefined,
        location: undefined,
      }),
    );

    const input = getMemberTool.input.parse({ member_id: 297 });
    const result = await getMemberTool.handler(input, ctx);

    expect(result.coverage).toBeUndefined();
    expect(result.counts).toBeUndefined();
    expect(result.worksByType).toBeUndefined();
    expect(result.deposits).toBeUndefined();
    expect(result.depositsArticles).toBeUndefined();
    expect(result.location).toBeUndefined();
    // format must still render without fabricating values
    const blocks = getMemberTool.format!(result);
    expect(blockText(blocks[0])).toContain('Springer Science and Business Media LLC');
  });

  it('throws member_not_found when the service returns null', async () => {
    const ctx = createMockContext({ errors: getMemberTool.errors });
    mockGetMember.mockResolvedValue(null);

    const input = getMemberTool.input.parse({ member_id: 999999999 });
    await expect(getMemberTool.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'member_not_found' },
    });
  });

  /**
   * A DOI's prefix names the member that registered the prefix, which for a transferred title is
   * not the one holding the DOI now, so the recovery routes through the work record's member.
   */
  it('routes a member_not_found caller to the member a work record names, on both surfaces', async () => {
    mockGetMember.mockResolvedValue(null);

    const result = await runToolContract(getMemberTool, { member_id: 999999999 });
    const error = (
      result.structuredContent as {
        error: { data: { reason: string; recovery: { hint: string } } };
      }
    ).error;

    expect(result.isError).toBe(true);
    expect(error.data.reason).toBe('member_not_found');
    expect(error.data.recovery.hint).toBe(
      'Verify the member ID, or read the current member of a DOI from the memberId crossref_get_work returns for it.',
    );
    expect(result.content.map(blockText).join('\n')).toContain(
      `Recovery: ${error.data.recovery.hint}`,
    );
  });

  it('rejects non-positive or non-integer member_id via the Zod schema', () => {
    expect(() => getMemberTool.input.parse({ member_id: 0 })).toThrow();
    expect(() => getMemberTool.input.parse({ member_id: -5 })).toThrow();
    expect(() => getMemberTool.input.parse({ member_id: 1.5 })).toThrow();
  });

  it('formats output with publisher name, DOI counts, works, and coverage', () => {
    const result = {
      id: 297,
      primaryName: 'Springer Science and Business Media LLC',
      names: ['Springer-Verlag'],
      location: 'Dordrecht, GX, Netherlands',
      prefixes: ['10.1007', '10.1038'],
      counts: { totalDois: 18727584, currentDois: 2401320, backfileDois: 16326264 },
      worksByType: [{ type: 'journal-article', count: 11168081 }],
      coverage: [{ category: 'references', current: 0.86, backfile: 0.7 }],
      deposits: true,
      depositsArticles: true,
    };
    const blocks = getMemberTool.format!(result);
    const text = blockText(blocks[0]);
    expect(text).toContain('Springer Science and Business Media LLC');
    expect(text).toContain('297');
    expect(text).toContain('10.1038');
    expect(text).toContain('18727584');
    expect(text).toContain('journal-article');
    expect(text).toContain('references');
    expect(text).toContain('0.86 / 0.7');
    expect(text).toContain('Yes');
  });

  it('keeps small coverage fractions distinguishable from a genuine zero', () => {
    const result = {
      id: 297,
      primaryName: 'Springer Science and Business Media LLC',
      coverage: [
        { category: 'ror-ids', current: 0.003784271010819736, backfile: 0.00001384254375974146 },
        { category: 'similarity-checking', current: 0, backfile: 0 },
      ],
    };
    const text = blockText(getMemberTool.format!(result)[0]);

    expect(text).toContain('- ror-ids: 0.003784271010819736 / 0.00001384254375974146');
    expect(text).toContain('- similarity-checking: 0 / 0');
  });

  /**
   * Pins both surfaces byte-for-byte. The coverage schema, projection, and renderer are shared
   * with crossref_search_journals, and this tool's output must not move when they do.
   */
  it('keeps both result surfaces byte-identical through the full contract', async () => {
    mockGetMember.mockResolvedValue(
      makeRawMember({
        coverage: {
          'references-current': 0.8656243232888579,
          'references-backfile': 0.7042172661179557,
          'abstracts-current': 0.2459951193510236,
          'abstracts-backfile': 0.07027088377353202,
          'ror-ids-backfile': 0.00001384254375974146,
          'funders-current': 0,
          'last-status-check-time': 1783897818337,
        },
      }),
    );

    const result = await runToolContract(getMemberTool, { member_id: 297 });

    expect(result.isError).toBeFalsy();
    expect((result.structuredContent as { coverage: unknown }).coverage).toEqual([
      { category: 'abstracts', current: 0.2459951193510236, backfile: 0.07027088377353202 },
      { category: 'funders', current: 0 },
      { category: 'references', current: 0.8656243232888579, backfile: 0.7042172661179557 },
      { category: 'ror-ids', backfile: 0.00001384254375974146 },
    ]);
    expect(result.content.map(blockText).join('\n')).toBe(
      [
        '## Springer Science and Business Media LLC',
        '**Member ID:** 297',
        '**Location:** Dordrecht, GX, Netherlands',
        '**DOIs with an issued date:** 18727584 total · 2401320 current · 16326264 backfile',
        '**Deposits metadata:** Yes',
        '**Deposits articles:** Yes',
        '**Prefixes:** 10.1007, 10.1038, 10.1186',
        '**Other names:** Springer-Verlag; Springer (Biomed Central Ltd.)',
        '',
        '**Works by type:**',
        '- journal-article: 11168081',
        '- book-chapter: 7312822',
        '- book: 370941',
        '- posted-content: 351969',
        '',
        '**Metadata coverage (0–1 fractions, current / backfile):**',
        '- abstracts: 0.2459951193510236 / 0.07027088377353202',
        '- funders: 0 / n/a',
        '- references: 0.8656243232888579 / 0.7042172661179557',
        '- ror-ids: n/a / 0.00001384254375974146',
      ].join('\n'),
    );
  });

  /**
   * PLOS as Crossref returned it on 2026-12-29, cut to two categories: 4.67 million components, none
   * with an issued date, so only the `all` window has them. Each window carries a timestamp among
   * its categories.
   */
  describe('coverage of one work type', () => {
    const CHECKED = { 'last-status-check-time': 1798586201560 };
    const PLOS = makeRawMember({
      id: 340,
      'primary-name': 'Public Library of Science (PLoS)',
      coverage: { 'abstracts-current': 0.9214475590373986, 'abstracts-backfile': 0.17 },
      'coverage-type': {
        all: {
          component: { ...CHECKED, descriptions: 0.00003679778015251824, abstracts: 0 },
          'journal-article': { ...CHECKED, abstracts: 0.3025068384468733, descriptions: 0 },
        },
        current: { 'journal-article': { ...CHECKED, abstracts: 0.9214475590373986 } },
        backfile: { 'journal-article': { ...CHECKED, abstracts: 0.17, descriptions: 0 } },
      },
    });
    type Structured = { coverage?: unknown; typeCoverage?: unknown; notice?: string };
    const call = async (raw: unknown, input: Record<string, unknown>) => {
      mockGetMember.mockResolvedValue(raw);
      const result = await runToolContract(getMemberTool, { member_id: 340, ...input } as never);
      expect(result.isError).toBeFalsy();
      return {
        structured: result.structuredContent as Structured,
        text: result.content.map(blockText).join('\n'),
      };
    };

    it.each(['journal-article', 'Journal Article', ' journal_article ', 'JOURNAL-ARTICLE'])(
      'returns every window of %j beside the overall coverage',
      async (work_type) => {
        const { structured, text } = await call(PLOS, { work_type });

        expect(structured.typeCoverage).toEqual({
          type: 'journal-article',
          coverage: [
            {
              category: 'abstracts',
              all: 0.3025068384468733,
              current: 0.9214475590373986,
              backfile: 0.17,
            },
            { category: 'descriptions', all: 0, backfile: 0 },
          ],
        });
        expect(structured.coverage).toEqual([
          { category: 'abstracts', current: 0.9214475590373986, backfile: 0.17 },
        ]);
        expect(structured).not.toHaveProperty('notice');
        expect(text).toContain(
          [
            '**Metadata coverage (0–1 fractions, current / backfile):**',
            '- abstracts: 0.9214475590373986 / 0.17',
            '',
            '**Metadata coverage of journal-article (0–1 fractions, all / current / backfile):**',
            '- abstracts: 0.3025068384468733 / 0.9214475590373986 / 0.17',
            '- descriptions: 0 / n/a / 0',
          ].join('\n'),
        );
      },
    );

    it('returns the one window an undated type has', async () => {
      const { structured, text } = await call(PLOS, { work_type: 'component' });

      expect(structured.typeCoverage).toEqual({
        type: 'component',
        coverage: [
          { category: 'abstracts', all: 0 },
          { category: 'descriptions', all: 0.00003679778015251824 },
        ],
      });
      expect(text).toContain('- descriptions: 0.00003679778015251824 / n/a / n/a');
    });

    it.each(['book-chapter', 'preprint', 'constructor', '__proto__'])(
      'names the types a member has when %s is not one',
      async (work_type) => {
        const { structured, text } = await call(PLOS, { work_type });

        const notice = `Crossref reports no coverage of "${work_type}" for this member. The work types it reports: component, journal-article.`;
        expect(structured).not.toHaveProperty('typeCoverage');
        expect(structured.notice).toBe(notice);
        expect(renderedText(text)).toContain(notice);
        expect(text).toContain('**Member ID:** 340');
      },
    );

    /** A journal's own record deposits no abstracts or references, so its shares read as a journal's. */
    it.each([
      ['journal', 'journal-article'],
      ['Proceedings', 'proceedings-article'],
    ])('says %j leaves out the articles', async (work_type, articles) => {
      const type = work_type.toLowerCase();
      const raw = makeRawMember({ 'coverage-type': { all: { [type]: { abstracts: 0 } } } });
      const { structured, text } = await call(raw, { work_type });

      expect(structured.typeCoverage).toMatchObject({ type });
      expect(structured.notice).toContain(`"${articles}"`);
      expect(renderedText(text)).toContain(structured.notice);
    });

    it('says so when a member has no coverage of any type', async () => {
      const { structured } = await call(makeRawMember(), { work_type: 'journal-article' });

      expect(structured).not.toHaveProperty('typeCoverage');
      expect(structured.notice).toBe('Crossref reports no coverage by work type for this member.');
    });

    it.each([{}, { work_type: '' }, { work_type: '  ' }])(
      'returns the record alone for %j',
      async (input) => {
        const { structured, text } = await call(PLOS, input);

        expect(structured).not.toHaveProperty('typeCoverage');
        expect(structured).not.toHaveProperty('notice');
        expect(text).not.toContain('all / current');
      },
    );
  });

  /** Crossref's `total-dois` counts only works with an issued date; `counts-type` counts them all. */
  it('says which works each count covers', () => {
    const { counts, worksByType, coverage } = getMemberTool.output.shape;
    expect(counts.unwrap().shape.totalDois.description).toContain('with an issued date');
    expect(worksByType.description).toContain('every record');
    expect(coverage.description).toContain('with an issued date');
    expect(getMemberTool.description).toContain('with an issued date');
  });

  it('security: output does not leak CROSSREF_MAILTO env value', async () => {
    const originalMailto = process.env.CROSSREF_MAILTO;
    process.env.CROSSREF_MAILTO = 'secret@internal.example.com';
    try {
      const ctx = createMockContext({ errors: getMemberTool.errors });
      mockGetMember.mockResolvedValue(makeRawMember());

      const input = getMemberTool.input.parse({ member_id: 297 });
      const result = await getMemberTool.handler(input, ctx);
      const blocks = getMemberTool.format!(result);
      const outputText = JSON.stringify(result) + blockText(blocks[0]);

      expect(outputText).not.toContain('secret@internal.example.com');
    } finally {
      if (originalMailto === undefined) delete process.env.CROSSREF_MAILTO;
      else process.env.CROSSREF_MAILTO = originalMailto;
    }
  });
});
