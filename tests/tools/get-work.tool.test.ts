/**
 * @fileoverview Tests for the crossref_get_work tool.
 * @module tests/tools/get-work.tool.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, requestCancelled } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getWorkTool } from '@/mcp-server/tools/definitions/get-work.tool.js';
import { blockText, commonmark, renderedText } from '../helpers/content.js';
import { CALL_SCOPE, openCall } from '../helpers/mock-service.js';

// Mock the service module so tests never hit the network
vi.mock('@/services/crossref/crossref-service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/crossref/crossref-service.js')>();
  return {
    ...actual,
    getCrossrefService: vi.fn(),
  };
});

import { getCrossrefService } from '@/services/crossref/crossref-service.js';

const mockGetWork = vi.fn();
const mockLookup = vi.fn();
const mockPublishedVersions = vi.fn();

beforeEach(() => {
  vi.mocked(getCrossrefService).mockReturnValue({
    openCall,
    getWork: mockGetWork,
    getDoiRegistration: mockLookup,
    getPublishedVersions: mockPublishedVersions,
  } as unknown as ReturnType<typeof getCrossrefService>);
  mockGetWork.mockReset();
  mockLookup.mockReset();
  mockLookup.mockResolvedValue({ kind: 'unknown' });
  mockPublishedVersions.mockReset();
  mockPublishedVersions.mockResolvedValue({ kind: 'found', total: 0, works: [] });
});

/** Minimal raw Crossref work record. */
function makeRawWork(overrides: Record<string, unknown> = {}) {
  return {
    DOI: '10.1038/nature12373',
    type: 'journal-article',
    title: ['Cas9 in mammals'],
    'container-title': ['Nature'],
    publisher: 'Springer Nature',
    'is-referenced-by-count': 1500,
    'references-count': 42,
    published: { 'date-parts': [[2013, 8, 22]] },
    author: [
      {
        given: 'Le',
        family: 'Cong',
        ORCID: 'https://orcid.org/0000-0001-1234-5678',
        sequence: 'first',
      },
    ],
    abstract: 'Abstract text here.',
    ...overrides,
  };
}

/** Distinct, order-checkable author entries — `G0 F0`, `G1 F1`, … */
function makeAuthors(count: number) {
  return Array.from({ length: count }, (_, i) => ({ given: `G${i}`, family: `F${i}` }));
}

/**
 * The schema clients actually receive: domain output merged with enrichment. A key missing
 * from either is stripped here rather than at the accumulator getEnrichment reads.
 */
const wireSchema = getWorkTool.output.extend(getWorkTool.enrichment!);

describe('getWorkTool', () => {
  it('preserves raw license starts and unknown link versions when Markdown renders them', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        license: [{ URL: 'https://example.com/license', start: { 'date-time': '*deposited*' } }],
        link: [{ URL: 'https://example.com/text', 'content-version': '*accepted*' }],
      }),
    );
    const result = await runToolContract(getWorkTool, { doi: '10.1038/nature12373' });
    expect(result.structuredContent).toMatchObject({
      licenses: [{ start: '*deposited*' }],
      links: [{ contentVersion: '*accepted*' }],
    });
    const html = commonmark(result.content.map(blockText).join('\n'));
    expect(html).toContain('starts *deposited*');
    expect(html).toContain('[*accepted*]');
    expect(html).not.toContain('<em>deposited</em>');
    expect(html).not.toContain('<em>accepted</em>');
  });
  it('relays deposited license starts and full-text versions on both result surfaces', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        DOI: '10.1038/s41586-020-2649-2',
        license: ['tdm', 'vor'].map((version) => ({
          URL: 'https://creativecommons.org/licenses/by/4.0',
          'content-version': version,
          'delay-in-days': 0,
          start: { 'date-time': '2020-09-16T00:00:00Z' },
        })),
        link: [
          {
            URL: 'https://www.nature.com/articles/s41586-020-2649-2.pdf',
            'content-type': 'application/pdf',
            'content-version': 'vor',
            'intended-application': 'text-mining',
          },
          {
            URL: 'https://www.nature.com/articles/s41586-020-2649-2',
            'content-type': 'text/html',
            'content-version': 'vor',
            'intended-application': 'text-mining',
          },
          {
            URL: 'https://www.nature.com/articles/s41586-020-2649-2.pdf',
            'content-type': 'application/pdf',
            'content-version': 'vor',
            'intended-application': 'similarity-checking',
          },
        ],
      }),
    );
    const result = await runToolContract(getWorkTool, { doi: '10.1038/s41586-020-2649-2' });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      licenses: [
        {
          url: 'https://creativecommons.org/licenses/by/4.0',
          contentVersion: 'tdm',
          delayInDays: 0,
          start: '2020-09-16T00:00:00Z',
        },
        {
          url: 'https://creativecommons.org/licenses/by/4.0',
          contentVersion: 'vor',
          delayInDays: 0,
          start: '2020-09-16T00:00:00Z',
        },
      ],
      links: [
        {
          contentVersion: 'vor',
          contentType: 'application/pdf',
          intendedApplication: 'text-mining',
        },
        { contentVersion: 'vor', contentType: 'text/html', intendedApplication: 'text-mining' },
        {
          contentVersion: 'vor',
          contentType: 'application/pdf',
          intendedApplication: 'similarity-checking',
        },
      ],
    });
    const text = result.content.map(blockText).join('\n');
    expect(text).toContain(
      '- https://creativecommons.org/licenses/by/4.0 [tdm] (0d embargo) — starts 2020-09-16T00:00:00Z',
    );
    expect(text).toContain(
      '- https://creativecommons.org/licenses/by/4.0 [vor] (0d embargo) — starts 2020-09-16T00:00:00Z',
    );
    expect(text).toContain(
      '- https://www.nature.com/articles/s41586-020-2649-2.pdf (application/pdf) [text-mining] [vor]',
    );
    expect(text).toContain(
      '- https://www.nature.com/articles/s41586-020-2649-2 (text/html) [text-mining] [vor]',
    );
    expect(text).toContain(
      '- https://www.nature.com/articles/s41586-020-2649-2.pdf (application/pdf) [similarity-checking] [vor]',
    );
  });
  it('preserves sparse license and link entries without inferred metadata', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        license: [{ URL: 'https://example.com/license', start: {} }],
        link: [{ URL: 'https://example.com/text' }],
      }),
    );
    const result = await runToolContract(getWorkTool, { doi: '10.1038/nature12373' });
    expect(result.isError).toBeFalsy();
    const output = wireSchema.parse(result.structuredContent);
    expect(output.licenses).toEqual([{ url: 'https://example.com/license' }]);
    expect(output.links).toEqual([{ url: 'https://example.com/text' }]);
    expect(result.content.map(blockText).join('\n')).toContain(
      '**Licenses:**\n- https://example.com/license\n\n**Full-text links:**\n- https://example.com/text',
    );
  });
  it('returns full metadata for a valid DOI', async () => {
    const ctx = createMockContext({ errors: getWorkTool.errors });
    mockGetWork.mockResolvedValue(makeRawWork());

    const input = getWorkTool.input.parse({ doi: '10.1038/nature12373' });
    const result = await getWorkTool.handler(input, ctx);

    expect(result.doi).toBe('10.1038/nature12373');
    expect(result.type).toBe('journal-article');
    expect(result.title).toBe('Cas9 in mammals');
    expect(result.containerTitle).toBe('Nature');
    expect(result.isReferencedByCount).toBe(1500);
    expect(result.referencesCount).toBe(42);
    expect(result.published?.year).toBe(2013);
    expect(result.published?.month).toBe(8);
    expect(result.published?.day).toBe(22);
    expect(result.authors?.[0]?.given).toBe('Le');
    expect(result.authors?.[0]?.family).toBe('Cong');
  });

  it('handles sparse upstream record — no abstract, no authors', async () => {
    const ctx = createMockContext({ errors: getWorkTool.errors });
    mockGetWork.mockResolvedValue(makeRawWork({ abstract: undefined, author: undefined }));

    const input = getWorkTool.input.parse({ doi: '10.1038/nature12373' });
    const result = await getWorkTool.handler(input, ctx);

    expect(result.abstract).toBeUndefined();
    expect(result.authors).toBeUndefined();
    // format should still work without fabricating values
    const blocks = getWorkTool.format!(result);
    expect(blockText(blocks[0])).toContain('*Not deposited*');
  });

  it('handles sparse record — no container title, no publisher, no date', async () => {
    const ctx = createMockContext({ errors: getWorkTool.errors });
    mockGetWork.mockResolvedValue(
      makeRawWork({
        'container-title': undefined,
        publisher: undefined,
        published: undefined,
        'published-print': undefined,
        'published-online': undefined,
        issued: undefined,
      }),
    );

    const input = getWorkTool.input.parse({ doi: '10.1038/nature12373' });
    const result = await getWorkTool.handler(input, ctx);

    expect(result.containerTitle).toBeUndefined();
    expect(result.publisher).toBeUndefined();
    expect(result.published).toBeUndefined();
  });

  /**
   * Every container title goes through the normalization and the escape the first one does,
   * whatever its position in the deposit.
   */
  it('normalizes and escapes every container title the way it does the first', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        'container-title': ['<i>Chem.</i> Soc. Rev.', 'Proceedings &amp; Notes', 'Vol. *2*'],
      }),
    );

    const result = await runToolContract(getWorkTool, { doi: '10.1038/nature12373' });
    const text = result.content.map(blockText).join('\n');

    expect(result.structuredContent).toMatchObject({
      containerTitle: 'Chem. Soc. Rev.',
      containerTitles: ['Chem. Soc. Rev.', 'Proceedings & Notes', 'Vol. *2*'],
    });
    expect(text.split('\n')).toContain(
      '**Journal/Container:** Chem. Soc. Rev. | Proceedings & Notes | Vol. \\*2\\*',
    );
    expect(renderedText(text).split('\n')).toContain(
      'Journal/Container: Chem. Soc. Rev. | Proceedings & Notes | Vol. *2*',
    );
  });

  /**
   * Crossref deposits `member` as a digit string. A value that does not read as one is no member
   * ID a caller could pass to crossref_get_member, so none is returned rather than a guess.
   */
  it.each([
    ['311', 311],
    ['', undefined],
    ['n/a', undefined],
    ['311a', undefined],
  ])('reads member %j as memberId %j', async (member, memberId) => {
    mockGetWork.mockResolvedValue(makeRawWork({ member }));

    const result = await runToolContract(getWorkTool, { doi: '10.1038/nature12373' });
    const lines = result.content.map(blockText).join('\n').split('\n');

    expect(result.isError).toBeFalsy();
    expect((result.structuredContent as { memberId?: number }).memberId).toBe(memberId);
    expect(lines.filter((line) => line.startsWith('**Member ID:**'))).toEqual(
      memberId === undefined ? [] : [`**Member ID:** ${memberId}`],
    );
  });

  it('returns neither container field for a container title deposited as []', async () => {
    mockGetWork.mockResolvedValue(makeRawWork({ 'container-title': [] }));

    const result = await runToolContract(getWorkTool, { doi: '10.1038/nature12373' });

    expect(result.structuredContent).not.toHaveProperty('containerTitle');
    expect(result.structuredContent).not.toHaveProperty('containerTitles');
    expect(result.content.map(blockText).join('\n')).not.toContain('Journal/Container');
  });

  it('normalizes funders, licenses, and links fields', async () => {
    const ctx = createMockContext({ errors: getWorkTool.errors });
    mockGetWork.mockResolvedValue(
      makeRawWork({
        funder: [{ name: 'NSF', DOI: '10.13039/100000001', award: ['DMR-0123'] }],
        license: [
          {
            URL: 'https://creativecommons.org/licenses/by/4.0/',
            'content-version': 'vor',
            'delay-in-days': 0,
          },
        ],
        link: [
          {
            URL: 'https://example.com/fulltext.pdf',
            'content-type': 'application/pdf',
            'intended-application': 'text-mining',
          },
        ],
      }),
    );

    const input = getWorkTool.input.parse({ doi: '10.1038/nature12373' });
    const result = await getWorkTool.handler(input, ctx);

    expect(result.funders?.[0]?.name).toBe('NSF');
    expect(result.funders?.[0]?.doi).toBe('10.13039/100000001');
    expect(result.funders?.[0]?.award).toEqual(['DMR-0123']);
    expect(result.licenses?.[0]?.url).toBe('https://creativecommons.org/licenses/by/4.0/');
    expect(result.licenses?.[0]?.contentVersion).toBe('vor');
    expect(result.licenses?.[0]?.delayInDays).toBe(0);
    expect(result.links?.[0]?.url).toBe('https://example.com/fulltext.pdf');
    expect(result.links?.[0]?.contentType).toBe('application/pdf');
    expect(result.links?.[0]?.intendedApplication).toBe('text-mining');
  });

  /**
   * A publisher may assert a funder through the ROR registry instead of spelling out its name,
   * and Crossref deposits exactly what it was given: an `id` array, an award number, no `name`.
   * The record has to come back, and the assertion has to stay identifiable — an entry stripped
   * to its award number names no funder at all.
   */
  it('keeps a record whose funder is asserted by ROR instead of by name', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        DOI: '10.21468/scipostphys.19.6.157',
        funder: [
          {
            award: ['EP/S020527/1'],
            id: [{ id: 'https://ror.org/0439y7842', 'id-type': 'ROR', 'asserted-by': 'publisher' }],
          },
          {
            award: ['PHY-2309135'],
            id: [{ id: 'https://ror.org/021nxhr62', 'id-type': 'ROR', 'asserted-by': 'publisher' }],
          },
        ],
      }),
    );

    const result = await runToolContract(getWorkTool, { doi: '10.21468/scipostphys.19.6.157' });
    const text = result.content.map(blockText).join('\n');

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      funders: [
        { ror: 'https://ror.org/0439y7842', award: ['EP/S020527/1'] },
        { ror: 'https://ror.org/021nxhr62', award: ['PHY-2309135'] },
      ],
      // The rest of the record is projected as it always was.
      title: 'Cas9 in mammals',
      containerTitle: 'Nature',
      isReferencedByCount: 1500,
    });
    expect((result.structuredContent as { funders: unknown[] }).funders[0]).not.toHaveProperty(
      'name',
    );
    expect(text).toContain('- https://ror.org/0439y7842 (EP/S020527/1)');
    expect(text).toContain('- https://ror.org/021nxhr62 (PHY-2309135)');
  });

  /**
   * The commoner deposit: the same funder twice, once matched to a Funder Registry DOI and once
   * asserted by the publisher's ROR. Both entries reach both surfaces with what identifies them.
   */
  it('carries every identifier a funder deposits, named or not', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        DOI: '10.3390/rs18091431',
        funder: [
          {
            DOI: '10.13039/501100001809',
            name: 'National Natural Science Foundation of China',
            award: ['41801279'],
            id: [{ id: '10.13039/501100001809', 'id-type': 'DOI', 'asserted-by': 'crossref' }],
          },
          {
            award: ['41801279'],
            id: [{ id: 'https://ror.org/01h0zpd94', 'id-type': 'ROR', 'asserted-by': 'publisher' }],
          },
        ],
      }),
    );

    const result = await runToolContract(getWorkTool, { doi: '10.3390/rs18091431' });
    const text = result.content.map(blockText).join('\n');

    expect(result.structuredContent).toMatchObject({
      funders: [
        {
          name: 'National Natural Science Foundation of China',
          doi: '10.13039/501100001809',
          award: ['41801279'],
        },
        { ror: 'https://ror.org/01h0zpd94', award: ['41801279'] },
      ],
    });
    // A DOI-typed id is the funder DOI restated, so it is not read as a ROR.
    expect(
      (result.structuredContent as { funders: Array<{ ror?: string }> }).funders[0]?.ror,
    ).toBeUndefined();
    expect(text).toContain(
      '- National Natural Science Foundation of China — 10.13039/501100001809 (41801279)',
    );
    expect(text).toContain('- https://ror.org/01h0zpd94 (41801279)');
  });

  /** The same absence one level down, on the organization an author belongs to. */
  it('keeps a record whose affiliations are asserted by ROR instead of by name', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        DOI: '10.1364/oe.503620',
        author: [
          {
            given: 'Ann M.',
            family: 'Lanari',
            sequence: 'first',
            affiliation: [
              {
                id: [
                  { id: 'https://ror.org/01ryk1543', 'id-type': 'ROR', 'asserted-by': 'publisher' },
                ],
              },
            ],
          },
        ],
      }),
    );

    const result = await runToolContract(getWorkTool, { doi: '10.1364/oe.503620' });
    const text = result.content.map(blockText).join('\n');

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      authors: [
        {
          given: 'Ann M.',
          family: 'Lanari',
          sequence: 'first',
          affiliation: [{ ror: 'https://ror.org/01ryk1543' }],
        },
      ],
      authorCount: 1,
      title: 'Cas9 in mammals',
    });
    expect(text).toContain('- Ann M. Lanari (first) — https://ror.org/01ryk1543');
  });

  /**
   * The commoner affiliation deposit by an order of magnitude: a name *and* the ROR that resolves
   * it. A ROR reaches `structuredContent` on 7% of sampled affiliations, so a render that showed
   * the name alone would leave a `content[]` reader unable to resolve what the other surface
   * identifies — on far more entries than the nameless case above.
   */
  it('carries both a name and the ROR that resolves it onto content[]', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        DOI: '10.20868/upm.thesis.83874',
        author: [
          {
            given: 'Belén',
            family: 'Otero Carrasco',
            sequence: 'first',
            affiliation: [
              {
                name: 'Universidad Politécnica de Madrid',
                id: [
                  { id: 'https://ror.org/03n6nwv02', 'id-type': 'ROR', 'asserted-by': 'publisher' },
                ],
              },
            ],
          },
        ],
        funder: [
          {
            name: 'Agencia Estatal de Investigación',
            DOI: '10.13039/501100011033',
            award: ['PID2020-01'],
            id: [
              { id: '10.13039/501100011033', 'id-type': 'DOI', 'asserted-by': 'crossref' },
              { id: 'https://ror.org/003x0zc53', 'id-type': 'ROR', 'asserted-by': 'publisher' },
            ],
          },
        ],
      }),
    );

    const result = await runToolContract(getWorkTool, { doi: '10.20868/upm.thesis.83874' });
    const text = result.content.map(blockText).join('\n');

    expect(result.structuredContent).toMatchObject({
      authors: [
        {
          affiliation: [
            { name: 'Universidad Politécnica de Madrid', ror: 'https://ror.org/03n6nwv02' },
          ],
        },
      ],
      funders: [
        {
          name: 'Agencia Estatal de Investigación',
          doi: '10.13039/501100011033',
          ror: 'https://ror.org/003x0zc53',
          award: ['PID2020-01'],
        },
      ],
    });
    expect(text).toContain(
      '- Belén Otero Carrasco (first) — Universidad Politécnica de Madrid (https://ror.org/03n6nwv02)',
    );
    expect(text).toContain(
      '- Agencia Estatal de Investigación — 10.13039/501100011033 https://ror.org/003x0zc53 (PID2020-01)',
    );
  });

  /**
   * The residual: an entry carrying neither a name nor an identifier this server reads. It is
   * rare — one affiliation in a 22,763-entry draw — and the render still has to say which of the
   * two it is looking at.
   */
  it('names an organization the deposit identifies in no way it reads', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        DOI: '10.1000/unnamed',
        author: [{ given: 'Jane', family: 'Doe', affiliation: [{ department: ['Physics'] }] }],
        funder: [{ award: ['X-1'] }],
      }),
    );

    const result = await runToolContract(getWorkTool, { doi: '10.1000/unnamed' });
    const text = result.content.map(blockText).join('\n');

    expect(result.isError).toBeFalsy();
    expect(text).toContain('- Jane Doe — (no name deposited)');
    expect(text).toContain('- (no name deposited) (X-1)');
  });

  /**
   * Crossref writes an unknown date component as `null` inside the tuple rather than leaving it
   * off, and a dissertation with no registered year deposits nothing but that. The record comes
   * back with no publication date, which is what an unknown year already means on this surface.
   */
  it('returns a record whose publication year Crossref does not know', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        type: 'dissertation',
        published: undefined,
        'published-print': undefined,
        'published-online': undefined,
        issued: { 'date-parts': [[null]] },
      }),
    );

    const result = await runToolContract(getWorkTool, { doi: '10.20868/upm.thesis.83874' });
    const text = result.content.map(blockText).join('\n');

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      doi: '10.1038/nature12373',
      type: 'dissertation',
      title: 'Cas9 in mammals',
    });
    expect(result.structuredContent).not.toHaveProperty('published');
    expect(text).not.toContain('**Published:**');
  });

  it('reports a year whose month Crossref does not know, and no month', async () => {
    const ctx = createMockContext({ errors: getWorkTool.errors });
    mockGetWork.mockResolvedValue(makeRawWork({ published: { 'date-parts': [[2020, null, 15]] } }));

    const input = getWorkTool.input.parse({ doi: '10.1038/nature12373' });
    const result = await getWorkTool.handler(input, ctx);

    expect(result.published).toEqual({ year: 2020 });
    expect(blockText(getWorkTool.format!(result)[0])).toContain('**Published:** 2020');
  });

  it('returns language and url fields', async () => {
    const ctx = createMockContext({ errors: getWorkTool.errors });
    mockGetWork.mockResolvedValue(
      makeRawWork({
        language: 'en',
        URL: 'https://doi.org/10.1038/nature12373',
      }),
    );

    const input = getWorkTool.input.parse({ doi: '10.1038/nature12373' });
    const result = await getWorkTool.handler(input, ctx);

    expect(result.language).toBe('en');
    expect(result.url).toBe('https://doi.org/10.1038/nature12373');
  });

  /**
   * Crossref withdrew its subject codes in 2024. A record that still carried some would return
   * without them, since the output declares no field for one.
   */
  it('returns no subject for a record that carries one', async () => {
    mockGetWork.mockResolvedValue(makeRawWork({ subject: ['Genetics', 'Biochemistry'] }));

    const result = await runToolContract(getWorkTool, { doi: '10.1038/nature12373' });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).not.toHaveProperty('subject');
    expect(result.content.map(blockText).join('\n')).not.toMatch(/Subjects|Genetics/);
    expect(Object.keys(getWorkTool.output.shape)).not.toContain('subject');
  });

  it('decodes HTML entities in title and abstract', async () => {
    const ctx = createMockContext({ errors: getWorkTool.errors });
    mockGetWork.mockResolvedValue(
      makeRawWork({
        title: ['Proteins &amp; Lipids &lt;3&gt;'],
        abstract: 'Rate &gt; 50% &amp; efficiency &lt;100%.',
      }),
    );

    const input = getWorkTool.input.parse({ doi: '10.1038/nature12373' });
    const result = await getWorkTool.handler(input, ctx);

    expect(result.title).toBe('Proteins & Lipids <3>');
    expect(result.abstract).toBe('Rate > 50% & efficiency <100%.');
  });

  it('strips JATS XML tags from abstract', async () => {
    const ctx = createMockContext({ errors: getWorkTool.errors });
    mockGetWork.mockResolvedValue(
      makeRawWork({
        abstract: '<abstract><title>Background</title><p>Gene editing was studied.</p></abstract>',
      }),
    );

    const input = getWorkTool.input.parse({ doi: '10.1038/nature12373' });
    const result = await getWorkTool.handler(input, ctx);

    expect(result.abstract).not.toContain('<');
    expect(result.abstract).not.toContain('>');
    expect(result.abstract).toContain('Gene editing was studied');
  });

  /**
   * The abstract goes through the abstract normalizer, not the pass titles share: a structured
   * abstract's section headings stay apart from their text, and the "Abstract" label the deposit
   * opens with is dropped — the same string on both surfaces. The same markup deposited as a
   * title or container title keeps that pass.
   */
  it('keeps structured-abstract headings apart from their text on both surfaces', async () => {
    const markup =
      '<jats:title>Abstract</jats:title><jats:sec><jats:title>Objectives</jats:title><jats:p>Reducing sedentary behaviour.</jats:p></jats:sec><jats:sec><jats:title content-type="abstract-subheading">Design</jats:title><jats:p>A realist review.</jats:p></jats:sec>';
    mockGetWork.mockResolvedValue(
      makeRawWork({ abstract: markup, title: [markup], 'container-title': [markup] }),
    );

    const result = await runToolContract(getWorkTool, { doi: '10.1136/bmjopen-2024-095775' });

    const expected = 'Objectives: Reducing sedentary behaviour. Design: A realist review.';
    const sc = result.structuredContent as {
      abstract?: string;
      title?: string;
      containerTitle?: string;
    };
    expect(sc.abstract).toBe(expected);
    const lines = result.content.map(blockText).join('\n').split('\n');
    expect(lines[lines.indexOf('**Abstract:**') + 1]).toBe(expected);
    const asTitle = 'Abstract Objectives Reducing sedentary behaviour. Design A realist review.';
    expect(sc.title).toBe(asTitle);
    expect(sc.containerTitle).toBe(asTitle);
  });

  /**
   * A deposit whose only text was the "Abstract" label, or headings over sections holding no
   * text, leaves nothing, and nothing is reported the way a record that never deposited one is —
   * no empty string on structuredContent beside a `*Not deposited*` line on content[].
   */
  it.each([
    '<jats:title>Abstract</jats:title><jats:p/>',
    '<jats:title>Abstract</jats:title><jats:sec><jats:title>Graphical Abstract</jats:title></jats:sec>',
    '<jats:sec><jats:title>Visual Abstract:</jats:title><jats:fig><jats:graphic xlink:href="f1"/></jats:fig></jats:sec>',
  ])(
    'reports an abstract with no text left exactly like one never deposited: %j',
    async (deposited) => {
      mockGetWork.mockResolvedValue(makeRawWork({ abstract: deposited }));
      const emptied = await runToolContract(getWorkTool, { doi: '10.1093/eurheartj/ehaa444' });
      mockGetWork.mockResolvedValue(makeRawWork({ abstract: undefined }));
      const absent = await runToolContract(getWorkTool, { doi: '10.1093/eurheartj/ehaa444' });

      expect(emptied.isError).toBeFalsy();
      expect(emptied.structuredContent).not.toHaveProperty('abstract');
      expect(emptied.structuredContent).toEqual(absent.structuredContent);
      expect(emptied.content).toEqual(absent.content);
      expect(emptied.content.map(blockText).join('\n')).toContain('**Abstract:**\n*Not deposited*');
    },
  );

  it('strips JATS markup and embedded newlines from title, subtitle, and container title', async () => {
    const ctx = createMockContext({ errors: getWorkTool.errors });
    mockGetWork.mockResolvedValue(
      makeRawWork({
        title: ['<i>In vivo</i>\n                    CRISPR biosensing'],
        subtitle: ['a <scp>Review</scp>\nof methods'],
        'container-title': ['<i>Chem.</i> Soc. Rev.'],
      }),
    );

    const input = getWorkTool.input.parse({ doi: '10.1039/d5cs00921a' });
    const result = await getWorkTool.handler(input, ctx);

    expect(result.title).toBe('In vivo CRISPR biosensing');
    expect(result.subtitle).toBe('a Review of methods');
    expect(result.containerTitle).toBe('Chem. Soc. Rev.');
    // The Markdown heading in content[] has to stay on one line.
    const text = blockText(getWorkTool.format!(result)[0]);
    expect(text.split('\n')[0]).toBe('## In vivo CRISPR biosensing');
  });

  /**
   * The deposit behind the `<alternatives>` report — a formula's TeX beside the same formula's
   * presentation MathML — reaches the reader once, on both surfaces.
   */
  it('renders a formula deposited in two notations once', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        abstract:
          '<jats:p>values for the anti-<jats:inline-formula><jats:alternatives>' +
          '<jats:tex-math>$$k_{\\bot }$$</jats:tex-math><mml:math xmlns:mml="http://www.w3.org/1998/Math/MathML">' +
          '<mml:msub><mml:mi>k</mml:mi><mml:mi>⊥</mml:mi></mml:msub></mml:math>' +
          '</jats:alternatives></jats:inline-formula> algorithm</jats:p>',
      }),
    );

    const result = await runToolContract(getWorkTool, { doi: '10.1140/epjc/s10052-020-8172-7' });
    const text = result.content.map(blockText).join('\n');

    expect(result.structuredContent).toMatchObject({
      abstract: 'values for the anti- $$k_{\\bot }$$ algorithm',
    });
    // content[] escapes the subscript underscore a Markdown reader could take for emphasis.
    expect(text).toContain('values for the anti- $$k\\_{\\bot }$$ algorithm');
    expect(text).not.toContain('k⊥');
  });

  /**
   * The wrapper's own boundary, on the deposits that pack the prose hard against the formula.
   * Without it the sentence runs into the notation and out of it again, on both surfaces.
   */
  it('separates a formula the deposit packs against the prose', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        abstract:
          '<jats:p>partially linear on a time scale<jats:inline-formula><jats:alternatives>' +
          '<jats:tex-math>$\\mathbb{T}$</jats:tex-math>' +
          '<mml:math xmlns:mml="http://www.w3.org/1998/Math/MathML"><mml:mi>T</mml:mi></mml:math>' +
          '</jats:alternatives></jats:inline-formula>with two independent variables.</jats:p>',
      }),
    );

    const result = await runToolContract(getWorkTool, { doi: '10.1186/s13660-020-02475-w' });
    const text = result.content.map(blockText).join('\n');

    expect(result.structuredContent).toMatchObject({
      abstract: 'partially linear on a time scale $\\mathbb{T}$ with two independent variables.',
    });
    expect(text).toContain('on a time scale $\\mathbb{T}$ with two independent variables.');
  });

  it('separates a formula the deposit packs against a unit', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        abstract:
          '<jats:p>the sensitivity is 43 μV/cm<jats:inline-formula><jats:alternatives>' +
          '<jats:tex-math>$\\sqrt{\\text{Hz}}$</jats:tex-math>' +
          '<mml:math xmlns:mml="http://www.w3.org/1998/Math/MathML"><mml:msqrt>' +
          '<mml:mtext>Hz</mml:mtext></mml:msqrt></mml:math>' +
          '</jats:alternatives></jats:inline-formula> in the absence of the resonator.</jats:p>',
      }),
    );

    const result = await runToolContract(getWorkTool, { doi: '10.1140/epjqt/s40507-023-00179-w' });
    const text = result.content.map(blockText).join('\n');

    expect(result.structuredContent).toMatchObject({
      abstract: 'the sensitivity is 43 μV/cm $\\sqrt{\\text{Hz}}$ in the absence of the resonator.',
    });
    expect(text).toContain('43 μV/cm $\\sqrt{\\text{Hz}}$ in the absence');
  });

  /**
   * A graphic-first wrapper and one whose selected encoding already sits between spaces: the
   * boundary is idempotent against the whitespace a deposit already carries, so neither gains a
   * stray space.
   */
  it('adds no space where the deposit already separates the formula', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        abstract:
          '<jats:p>Optimal <jats:inline-formula><jats:alternatives>' +
          '<jats:tex-math>$$[n,2]_4$$</jats:tex-math>' +
          '<mml:math xmlns:mml="http://www.w3.org/1998/Math/MathML"><mml:mn>4</mml:mn></mml:math>' +
          '</jats:alternatives></jats:inline-formula> codes are constructed. ' +
          '<jats:italic>P</jats:italic>\n<jats:inline-formula>\n<jats:alternatives>\n' +
          '<jats:inline-graphic mime-subtype="gif" xlink:href="inline1"/>\n' +
          `<jats:tex-math>\${\\bar 3}$</jats:tex-math>\n</jats:alternatives>\n` +
          '</jats:inline-formula>\n<jats:italic>m</jats:italic> 1</jats:p>',
      }),
    );

    const result = await runToolContract(getWorkTool, { doi: '10.1007/s40065-020-00303-z' });
    const text = result.content.map(blockText).join('\n');
    const rendered = `Optimal $$[n,2]_4$$ codes are constructed. P \${\\bar 3}$ m 1`;

    expect(result.structuredContent).toMatchObject({ abstract: rendered });
    expect(text).toContain(rendered.replace('_', '\\_'));
  });

  /**
   * A Markdown block marker at the head of an abstract — the one line on this surface that puts
   * a deposited value at column zero. Left unescaped the renderer consumes the marker, so the
   * `19.` that names the century and the `- ` a publisher deposited are gone from `content[]`
   * while `structuredContent` still holds them. Both surfaces have to carry the same characters.
   */
  it('keeps a block marker at the head of an abstract visible on both surfaces', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        abstract:
          '<jats:p xml:lang="tr">19. yüzyılın ikinci yarısından itibaren büyük savaşlar</jats:p>',
      }),
    );

    const result = await runToolContract(getWorkTool, { doi: '10.18603/sanatvetasarim.1707711' });
    const lines = result.content.flatMap((b) => blockText(b).split('\n'));

    expect(result.structuredContent).toMatchObject({
      abstract: '19. yüzyılın ikinci yarısından itibaren büyük savaşlar',
    });
    expect(lines).toContain('19\\. yüzyılın ikinci yarısından itibaren büyük savaşlar');
  });

  it('keeps a bullet marker at the head of an abstract visible on both surfaces', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        abstract: '<jats:p>-\nAbstract: Lung cancer is a major health problem</jats:p>',
      }),
    );

    const result = await runToolContract(getWorkTool, { doi: '10.5455/nnj.2020.9.1.7-10' });
    const lines = result.content.flatMap((b) => blockText(b).split('\n'));

    expect(result.structuredContent).toMatchObject({
      abstract: '- Abstract: Lung cancer is a major health problem',
    });
    expect(lines).toContain('\\- Abstract: Lung cancer is a major health problem');
  });

  /**
   * An escaped tag inside a JATS field is markup the deposit escaped when a later escaped closer
   * of its name closes it (or it is a `br`): it comes out as the same tag deposited unescaped
   * would. A lone escaped opener is prose naming an element, so it stays literal text on the
   * structured surface, and the doubly-escaped reference beside it reads as the `<` it encodes.
   * The Markdown escape is what stops a renderer taking the tag back; a `<` before a non-ASCII
   * letter opens none, so it reaches `content[]` bare.
   */
  it('keeps a lone escaped opener visible and decodes a doubly-escaped reference, on both surfaces', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({ abstract: '<jats:p>&lt;p&gt;wafers of 1μs &amp;lt;τ&amp;lt;1.2μs</jats:p>' }),
    );

    const result = await runToolContract(getWorkTool, { doi: '10.1038/nature12373' });
    const text = result.content.map(blockText).join('\n');

    expect(result.structuredContent).toMatchObject({
      abstract: '<p>wafers of 1μs <τ<1.2μs',
    });
    expect(text).toContain('\\<p>wafers of 1μs <τ<1.2μs');
  });

  /**
   * HTML a deposit escaped into its abstract twice comes out as HTML escaped once does, on both
   * surfaces, and an element named in prose escaped twice stays as the text it names.
   */
  it('reads HTML escaped twice into an abstract as its text, on both surfaces', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        DOI: '10.5194/egusphere-egu22-2991',
        abstract:
          '<jats:p>&amp;lt;p&amp;gt;&amp;lt;span&amp;gt;In recent decades, rainfall varied &amp;lt; 10%, e.g. when &amp;lt;choice&amp;gt; appears.&amp;lt;/span&amp;gt;&amp;lt;/p&amp;gt;</jats:p>',
      }),
    );

    const result = await runToolContract(getWorkTool, { doi: '10.5194/egusphere-egu22-2991' });
    const text = result.content.map(blockText).join('\n');

    expect(result.structuredContent).toMatchObject({
      abstract: 'In recent decades, rainfall varied < 10%, e.g. when <choice> appears.',
    });
    expect(text).toContain(
      'In recent decades, rainfall varied < 10%, e.g. when \\<choice> appears.',
    );
  });

  /**
   * The deposit that lone opener was cut from closes its `&lt;p&gt;`, so the pair is markup: the
   * paragraph tags come out, and each `&amp;lt;` escaped with them reads as the `<` it encodes.
   * A `<` before a non-ASCII letter opens no tag, so `content[]` carries it unescaped and a
   * CommonMark reader reads it back as written.
   */
  it('reads the escaped paragraph of 10.18686/esta.v7i4.163 as markup, on both surfaces', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        DOI: '10.18686/esta.v7i4.163',
        abstract:
          '<jats:p>&lt;p&gt;In thisarticle, a study of the effect of different minority carrier lifetime (τ) of wafers on solar cell performance in a conventional industrial production line has been carried out. The results clearly showed that the ultimate efficiency of the solar cells made by wafers of 1μs &amp;lt;τ&amp;lt;1.2μs and 1.2μs &amp;lt;τ&amp;lt;1.5μs is much higher than that of solar cells made by wafers of τ&amp;lt;1μs.&lt;/p&gt;</jats:p>',
      }),
    );
    const abstract =
      'In thisarticle, a study of the effect of different minority carrier lifetime (τ) of wafers on solar cell performance in a conventional industrial production line has been carried out. The results clearly showed that the ultimate efficiency of the solar cells made by wafers of 1μs <τ<1.2μs and 1.2μs <τ<1.5μs is much higher than that of solar cells made by wafers of τ<1μs.';

    const result = await runToolContract(getWorkTool, { doi: '10.18686/esta.v7i4.163' });
    const text = result.content.map(blockText).join('\n');

    expect(result.structuredContent).toMatchObject({ abstract });
    expect(text.split('\n')).toContain(abstract);
    expect(text).not.toContain('<p>');
    expect(text).not.toContain('&lt;');
    expect(renderedText(text).split('\n')).toContain(abstract);
  });

  /**
   * A link whose `href` addresses more than its text names: the address reaches both surfaces, and
   * no tag does.
   */
  it('carries the address of a link onto both surfaces', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        abstract:
          '<jats:p>Registration URL: <jats:ext-link xlink:href="https://clinicaltrials.gov/ct2/show/NCT02196038">https://clinicaltrials.gov/</jats:ext-link></jats:p>',
      }),
    );

    const result = await runToolContract(getWorkTool, { doi: '10.1161/jaha.121.024246' });
    const text = result.content.map(blockText).join('\n');

    const abstract =
      'Registration URL: https://clinicaltrials.gov/ (https://clinicaltrials.gov/ct2/show/NCT02196038)';
    expect(result.structuredContent).toMatchObject({ abstract });
    expect(text).toContain(abstract);
  });

  it('collapses a lone newline in a title with no adjacent indentation', async () => {
    const ctx = createMockContext({ errors: getWorkTool.errors });
    mockGetWork.mockResolvedValue(makeRawWork({ title: ['<i>In vivo</i>\nCRISPR biosensing'] }));

    const input = getWorkTool.input.parse({ doi: '10.1039/d5cs00921a' });
    const result = await getWorkTool.handler(input, ctx);

    expect(result.title).toBe('In vivo CRISPR biosensing');
  });

  it('decodes entities in publisher, funder names, and affiliations', async () => {
    const ctx = createMockContext({ errors: getWorkTool.errors });
    mockGetWork.mockResolvedValue(
      makeRawWork({
        publisher: 'Taylor &amp; Francis',
        funder: [{ name: 'Bill &amp; Melinda Gates Foundation', DOI: '10.13039/100000865' }],
        author: [
          {
            given: 'Jane',
            family: 'Doe',
            affiliation: [{ name: 'Dept. of Ecology &amp; Evolution' }],
          },
        ],
      }),
    );

    const input = getWorkTool.input.parse({ doi: '10.1038/nature12373' });
    const result = await getWorkTool.handler(input, ctx);

    expect(result.publisher).toBe('Taylor & Francis');
    expect(result.funders?.[0]?.name).toBe('Bill & Melinda Gates Foundation');
    expect(result.authors?.[0]?.affiliation?.[0]?.name).toBe('Dept. of Ecology & Evolution');
  });

  /** The short title stands in for a subtitle on this tool alone, and only where there is none. */
  it.each([
    [
      'a subtitle',
      { subtitle: ['A systematic review'], 'short-title': ['Cas9'] },
      'A systematic review',
    ],
    ['a short title and no subtitle', { 'short-title': ['Cas9'] }, 'Cas9'],
    ['a short title beside a blank subtitle', { subtitle: [''], 'short-title': ['Cas9'] }, 'Cas9'],
    ['a blank short title', { subtitle: [], 'short-title': [' '] }, undefined],
    ['neither', { subtitle: [], 'short-title': [] }, undefined],
    ['several short titles and no subtitle', { 'short-title': ['', 'Cas9', 'Cas 9'] }, 'Cas9'],
    [
      'a subtitle after a blank one, beside a short title',
      { subtitle: ['', 'Une revue'], 'short-title': ['Cas9'] },
      'Une revue',
    ],
  ])('reads the subtitle of a record depositing %s', async (_, deposit, subtitle) => {
    mockGetWork.mockResolvedValue(makeRawWork(deposit));

    const result = await runToolContract(getWorkTool, { doi: '10.1038/nature12373' });
    const structured = result.structuredContent as Record<string, unknown>;

    expect('subtitle' in structured).toBe(subtitle !== undefined);
    expect(structured.subtitle).toBe(subtitle);
    expect(structured).not.toHaveProperty('subtitles');
    expect(result.content.map(blockText).join('\n').split('\n').slice(0, 2)).toEqual([
      '## Cas9 in mammals',
      subtitle === undefined ? '' : `*${subtitle}*`,
    ]);
  });

  /** Publishers deposit an edition as free text. It is relayed as they typed it. */
  it.each([
    ['2', '**Edition:** 2'],
    ['0', '**Edition:** 0'],
    ['PRIMERA EDICIÓN', '**Edition:** PRIMERA EDICIÓN'],
    ['3rd *rev.* ed.', '**Edition:** 3rd \\*rev.\\* ed.'],
    ['', undefined],
    [' \n', undefined],
  ])('relays edition number %j', async (edition, line) => {
    mockGetWork.mockResolvedValue(makeRawWork({ 'edition-number': edition }));

    const result = await runToolContract(getWorkTool, { doi: '10.1038/nature12373' });
    const structured = result.structuredContent as Record<string, unknown>;
    const lines = result.content.map(blockText).join('\n').split('\n');

    expect('editionNumber' in structured).toBe(line !== undefined);
    expect(structured.editionNumber).toBe(line === undefined ? undefined : edition);
    expect(lines.filter((l) => l.startsWith('**Edition:**'))).toEqual(line ? [line] : []);
  });

  /** Observed on live records: a publisher of `""`, and a second container title of `""`. */
  it('omits a publisher, a location, and a container title deposited blank', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        publisher: '',
        'publisher-location': ' ',
        'container-title': ['Developments in Integrated Environmental Assessment', ''],
      }),
    );

    const result = await runToolContract(getWorkTool, { doi: '10.1038/nature12373' });
    const text = result.content.map(blockText).join('\n');

    expect(result.structuredContent).not.toHaveProperty('publisher');
    expect(result.structuredContent).not.toHaveProperty('publisherLocation');
    expect(result.structuredContent).toMatchObject({
      containerTitle: 'Developments in Integrated Environmental Assessment',
      containerTitles: ['Developments in Integrated Environmental Assessment'],
    });
    expect(text.split('\n')).toContain(
      '**Journal/Container:** Developments in Integrated Environmental Assessment',
    );
    expect(text).not.toContain('**Publisher');
  });

  it('returns neither container field for a container title deposited as [""]', async () => {
    mockGetWork.mockResolvedValue(makeRawWork({ 'container-title': [''] }));

    const result = await runToolContract(getWorkTool, { doi: '10.1038/nature12373' });

    expect(result.structuredContent).not.toHaveProperty('containerTitle');
    expect(result.structuredContent).not.toHaveProperty('containerTitles');
  });

  /** Translators are a list of their own, whole on every author page, after the editors. */
  it('returns every translator whole beside a cut author page, after the editors', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        author: makeAuthors(40),
        editor: [{ given: 'Dean', family: 'Moyar', sequence: 'first' }],
        translator: [
          {
            given: 'Lucie',
            family: 'Mayer',
            sequence: 'first',
            ORCID: 'https://orcid.org/0000-0002-1825-0097',
            affiliation: [{ name: 'Université de Montréal' }],
            role: [{ role: 'translator', vocabulary: 'crossref' }],
          },
          { name: 'Collectif *Traduire*', sequence: 'additional' },
        ],
      }),
    );

    const result = await runToolContract(getWorkTool, { doi: '10.1038/nature12373', limit: 1 });
    const text = result.content.map(blockText).join('\n');

    expect(result.structuredContent).toMatchObject({
      authorCount: 40,
      translators: [
        {
          given: 'Lucie',
          family: 'Mayer',
          sequence: 'first',
          orcid: 'https://orcid.org/0000-0002-1825-0097',
          affiliation: [{ name: 'Université de Montréal' }],
        },
        { name: 'Collectif *Traduire*', sequence: 'additional' },
      ],
    });
    expect(text).toContain(
      [
        '**Editors:**',
        '- Dean Moyar (first)',
        '',
        '**Translators:**',
        '- Lucie Mayer [ORCID: https://orcid.org/0000-0002-1825-0097] (first) — Université de Montréal',
        '- Collectif \\*Traduire\\* (additional)',
        '',
        '**Authors:** showing 1 of 40, starting at index 0',
      ].join('\n'),
    );
  });

  /** 10.1126/science.1080885: Crossref keeps the suffix out of `family`. */
  it('keeps a name suffix, apart in the data and in place in the line', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        author: [
          { given: 'Harry Y.', family: 'McSween', suffix: 'Jr.', sequence: 'first' },
          { given: 'James W.', family: 'Rice', suffix: 'Jr.', sequence: 'additional' },
        ],
      }),
    );

    const result = await runToolContract(getWorkTool, { doi: '10.1126/science.1080885' });

    expect(result.structuredContent).toMatchObject({
      authors: [
        { given: 'Harry Y.', family: 'McSween', suffix: 'Jr.' },
        { given: 'James W.', family: 'Rice', suffix: 'Jr.' },
      ],
    });
    expect(result.content.map(blockText).join('\n')).toContain(
      '- Harry Y. McSween Jr. (first)\n- James W. Rice Jr. (additional)',
    );
  });

  it('omits translators for a list deposited empty', async () => {
    mockGetWork.mockResolvedValue(makeRawWork({ translator: [] }));

    const result = await runToolContract(getWorkTool, { doi: '10.1038/nature12373' });

    expect(result.structuredContent).not.toHaveProperty('translators');
    expect(result.content.map(blockText).join('\n')).not.toContain('**Translators:**');
  });

  it('normalizes author ORCID and affiliation', async () => {
    const ctx = createMockContext({ errors: getWorkTool.errors });
    mockGetWork.mockResolvedValue(
      makeRawWork({
        author: [
          {
            given: 'Jane',
            family: 'Doe',
            ORCID: 'https://orcid.org/0000-0002-1234-5678',
            affiliation: [{ name: 'MIT' }],
            sequence: 'first',
          },
          {
            name: 'The ENCODE Consortium',
          },
        ],
      }),
    );

    const input = getWorkTool.input.parse({ doi: '10.1038/nature12373' });
    const result = await getWorkTool.handler(input, ctx);

    expect(result.authors?.[0]?.orcid).toBe('https://orcid.org/0000-0002-1234-5678');
    expect(result.authors?.[0]?.affiliation?.[0]?.name).toBe('MIT');
    expect(result.authors?.[0]?.sequence).toBe('first');
    expect(result.authors?.[1]?.name).toBe('The ENCODE Consortium');
    expect(result.authors?.[1]?.given).toBeUndefined();
    expect(result.authors?.[1]?.family).toBeUndefined();
  });

  it('uses published-print date when published is absent', async () => {
    const ctx = createMockContext({ errors: getWorkTool.errors });
    mockGetWork.mockResolvedValue(
      makeRawWork({
        published: undefined,
        'published-print': { 'date-parts': [[2019, 3]] },
      }),
    );

    const input = getWorkTool.input.parse({ doi: '10.1038/nature12373' });
    const result = await getWorkTool.handler(input, ctx);

    expect(result.published?.year).toBe(2019);
    expect(result.published?.month).toBe(3);
    expect(result.published?.day).toBeUndefined();
  });

  it('returns an ordinary author list whole, with no paging disclosure', async () => {
    const ctx = createMockContext({ errors: getWorkTool.errors });
    mockGetWork.mockResolvedValue(
      makeRawWork({ DOI: '10.1073/pnas.0506580102', author: makeAuthors(11) }),
    );

    // 11 sits under the default limit of 25 — the typical record, returned intact.
    const input = getWorkTool.input.parse({ doi: '10.1073/pnas.0506580102' });
    const result = await getWorkTool.handler(input, ctx);

    expect(result.authors).toHaveLength(11);
    expect(result.authorCount).toBe(11);
    expect(result.offset).toBe(0);

    const wire = wireSchema.parse({ ...result, ...getEnrichment(ctx) });
    expect(wire.nextOffset).toBeUndefined();
    expect(wire.truncated).toBeUndefined();
    expect(wire.notice).toBeUndefined();
    expect(blockText(getWorkTool.format!(result)[0])).toContain('showing 11 of 11');
  });

  it('pages a consortium author list and discloses nextOffset on both surfaces', async () => {
    const ctx = createMockContext({ errors: getWorkTool.errors });
    mockGetWork.mockResolvedValue(
      makeRawWork({ DOI: '10.1016/j.physletb.2012.08.020', author: makeAuthors(2932) }),
    );

    const input = getWorkTool.input.parse({ doi: '10.1016/j.physletb.2012.08.020' });
    const result = await getWorkTool.handler(input, ctx);

    expect(result.authors).toHaveLength(25);
    expect(result.authorCount).toBe(2932);
    expect(result.authors?.at(-1)).toMatchObject({ given: 'G24', family: 'F24' });

    const wire = wireSchema.parse({ ...result, ...getEnrichment(ctx) });
    expect(wire).toMatchObject({ nextOffset: 25, truncated: true, shown: 25, cap: 25 });
    expect(wire.notice).toMatch(/offset=25/);
    // The omitted authors are absent from the payload, not merely from the render.
    expect(JSON.stringify(result)).not.toContain('G25');

    const text = blockText(getWorkTool.format!(result)[0]);
    expect(text).toContain('showing 25 of 2932, starting at index 0');
    expect(text).not.toContain('G25 F25');
  });

  it('returns the requested page and omits nextOffset on the last one', async () => {
    const ctx = createMockContext({ errors: getWorkTool.errors });
    mockGetWork.mockResolvedValue(makeRawWork({ author: makeAuthors(30) }));

    const input = getWorkTool.input.parse({
      doi: '10.1038/nature12373',
      offset: 25,
      limit: 25,
    });
    const result = await getWorkTool.handler(input, ctx);

    expect(result.offset).toBe(25);
    expect(result.authors).toHaveLength(5);
    expect(result.authors?.[0]).toMatchObject({ given: 'G25', family: 'F25' });
    expect(getEnrichment(ctx).nextOffset).toBeUndefined();
    expect(getEnrichment(ctx).truncated).toBeUndefined();
    expect(blockText(getWorkTool.format!(result)[0])).toContain(
      'showing 5 of 30, starting at index 25',
    );
  });

  it('explains an offset past the end of the author list', async () => {
    const ctx = createMockContext({ errors: getWorkTool.errors });
    mockGetWork.mockResolvedValue(makeRawWork({ author: makeAuthors(11) }));

    const input = getWorkTool.input.parse({ doi: '10.1038/nature12373', offset: 500 });
    const result = await getWorkTool.handler(input, ctx);

    expect(result.authors).toHaveLength(0);
    expect(result.authorCount).toBe(11);
    expect(result.offset).toBe(500);
    const wire = wireSchema.parse({ ...result, ...getEnrichment(ctx) });
    expect(wire.notice).toMatch(/past the end/);
    expect(wire.notice).toContain('11');
    expect(wire.nextOffset).toBeUndefined();
    // The rest of the record still comes back — only the author list is paged.
    expect(result.title).toBe('Cas9 in mammals');
  });

  it('omits authorCount and offset when the record deposits no author field', async () => {
    const ctx = createMockContext({ errors: getWorkTool.errors });
    mockGetWork.mockResolvedValue(makeRawWork({ author: undefined }));

    const input = getWorkTool.input.parse({ doi: '10.1038/nature12373' });
    const result = await getWorkTool.handler(input, ctx);

    // A record with no deposited authors is a different fact from a page holding none.
    expect(result.authors).toBeUndefined();
    expect(result.authorCount).toBeUndefined();
    expect(result.offset).toBeUndefined();
    expect(getEnrichment(ctx).truncated).toBeUndefined();
    expect(blockText(getWorkTool.format!(result)[0])).not.toContain('**Authors:**');
  });

  it('carries the author paging disclosure onto content[] for a text-only client', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({ DOI: '10.1016/j.physletb.2012.08.020', author: makeAuthors(400) }),
    );

    const result = await runToolContract(getWorkTool, {
      doi: '10.1016/j.physletb.2012.08.020',
      limit: 10,
    });

    const text = result.content.map(blockText).join('\n');
    expect(text).toContain('showing 10 of 400, starting at index 0');
    expect(text).toMatch(/offset=10/);
    expect(text).not.toContain('G10 F10');
    expect(result.structuredContent).toMatchObject({ authorCount: 400, nextOffset: 10 });
  });

  /**
   * An update or relation code is Crossref's controlled vocabulary today, but it is still a
   * string relayed from upstream onto the Markdown surface, and it takes the escape the rest of
   * the deposited text does. Identifiers beside it — the notice DOI, the related ids — are
   * relayed byte-exact, the way every DOI on the surface is.
   */
  it('escapes the update and relation codes it renders, and relays identifiers byte-exact', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        'updated-by': [
          {
            DOI: '10.1000/notice_1_',
            type: 'new*version',
            label: 'New version',
            source: 'publisher_',
            updated: { 'date-parts': [[2024, 2]] },
          },
        ],
        relation: {
          'is*variant-of': [{ id: '10.1000/rel_a_', 'id-type': 'doi', 'asserted-by': 'subject' }],
        },
      }),
    );

    const result = await runToolContract(getWorkTool, { doi: '10.1038/nature12373' });
    const lines = result.content.flatMap((b) => blockText(b).split('\n'));

    expect(result.structuredContent).toMatchObject({
      updatedBy: [
        {
          doi: '10.1000/notice_1_',
          type: 'new*version',
          source: 'publisher_',
          updated: { year: 2024, month: 2 },
        },
      ],
      relations: [
        { type: 'is*variant-of', idType: 'doi', assertedBy: 'subject', ids: ['10.1000/rel_a_'] },
      ],
    });
    expect(lines).toContain('- 10.1000/notice_1_ — new\\*version (publisher\\_), 2024-02');
    expect(lines).toContain('- is\\*variant-of (doi, asserted by subject): 10.1000/rel_a_');
  });

  it('omits an update entry date Crossref records as unknown', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        'updated-by': [
          {
            DOI: '10.1000/notice',
            type: 'correction',
            source: 'publisher',
            updated: { 'date-parts': [[null]] },
          },
        ],
      }),
    );

    const result = await runToolContract(getWorkTool, { doi: '10.1038/nature12373' });

    expect((result.structuredContent as { updatedBy: unknown[] }).updatedBy).toEqual([
      { doi: '10.1000/notice', type: 'correction', source: 'publisher' },
    ]);
    expect(result.content.map(blockText).join('\n')).toContain(
      '- 10.1000/notice — correction (publisher)\n',
    );
  });

  it('keeps the whole editor list when the author page is cut', async () => {
    const ctx = createMockContext({ errors: getWorkTool.errors });
    mockGetWork.mockResolvedValue(
      makeRawWork({ author: makeAuthors(30), editor: makeAuthors(12), 'updated-by': [] }),
    );

    const input = getWorkTool.input.parse({ doi: '10.1038/nature12373', limit: 5 });
    const result = await getWorkTool.handler(input, ctx);

    expect(result.authors).toHaveLength(5);
    expect(result.authorCount).toBe(30);
    expect(result.editors).toHaveLength(12);
    // An empty update list deposited as `[]` is no update at all.
    expect(result.updatedBy).toBeUndefined();
    expect(getEnrichment(ctx).notice).toBe(
      'Showing authors 1–5 of 30. Call again with offset=5 for the next page.',
    );
  });

  it('rejects offset and limit outside their declared ranges and accepts oversized limit for handler clamping', () => {
    expect(() => getWorkTool.input.parse({ doi: '10.1038/x1', offset: -1 })).toThrow();
    expect(() => getWorkTool.input.parse({ doi: '10.1038/x1', limit: 0 })).toThrow();
    expect(getWorkTool.input.parse({ doi: '10.1038/x1', limit: 200_000 }).limit).toBe(200_000);
    expect(() => getWorkTool.input.parse({ doi: '10.1038/x1', limit: 2.5 })).toThrow();
  });

  it('throws doi_not_found when service returns null', async () => {
    const ctx = createMockContext({ errors: getWorkTool.errors });
    mockGetWork.mockResolvedValue(null);

    const input = getWorkTool.input.parse({ doi: '10.9999/nonexistent' });
    await expect(getWorkTool.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'doi_not_found' },
    });
  });

  /**
   * The message, hint, and agency for each registry answer are tabled once in
   * registration-agency.test.ts; these pin this tool's wiring: the lookup reads the unwrapped
   * DOI, the answer reaches both surfaces, and the tool's own declared recovery is the one
   * passed in.
   */
  describe('not-found answer, by registration agency', () => {
    const RECOVERY =
      'Verify the DOI is correct or use crossref_search_works to find similar works by title or author.';

    async function notFound(doi: string) {
      mockGetWork.mockResolvedValue(null);
      const result = await runToolContract(getWorkTool, { doi });
      const { error } = result.structuredContent as {
        error: { code: number; message: string; data: Record<string, unknown> };
      };
      return { error, text: result.content.map(blockText).join('\n') };
    }

    it('keeps the message and recovery exactly as before when the registry gives no readable answer', async () => {
      const { error, text } = await notFound('10.9999/nonexistent');

      expect(error.message).toBe('No Crossref record for DOI: 10.9999/nonexistent');
      expect(error.data).toMatchObject({
        reason: 'doi_not_found',
        doi: '10.9999/nonexistent',
        recovery: { hint: RECOVERY },
      });
      expect(error.data).not.toHaveProperty('registrationAgency');
      expect(text).toContain(
        `Error: No Crossref record for DOI: 10.9999/nonexistent\n\nRecovery: ${RECOVERY}`,
      );
    });

    it('names the agency that holds a DOI Crossref does not, looking up the unwrapped DOI', async () => {
      mockLookup.mockResolvedValue({ kind: 'registered', agency: 'DataCite' });
      const { error, text } = await notFound('https://doi.org/10.5281/zenodo.3242074');

      expect(mockLookup).toHaveBeenCalledWith(
        '10.5281/zenodo.3242074',
        expect.anything(),
        CALL_SCOPE,
      );
      expect(error.message).toBe(
        'No Crossref record for DOI: 10.5281/zenodo.3242074 — it is registered with DataCite, not Crossref.',
      );
      expect(error.data).toMatchObject({
        reason: 'doi_not_found',
        doi: '10.5281/zenodo.3242074',
        registrationAgency: 'DataCite',
        recovery: {
          hint: "No Crossref tool can return a DOI registered with DataCite; query DataCite's metadata service for it.",
        },
      });
      expect(text).toContain(
        "Error: No Crossref record for DOI: 10.5281/zenodo.3242074 — it is registered with DataCite, not Crossref.\n\nRecovery: No Crossref tool can return a DOI registered with DataCite; query DataCite's metadata service for it.",
      );
      expect(error.data).not.toHaveProperty('citation');
    });

    it('carries the citation doi.org served onto data.citation and into the message', async () => {
      mockLookup.mockResolvedValue({
        kind: 'registered',
        agency: 'JaLC',
        citation: { title: 'Offset inks', publisher: '千葉大学' },
      });
      const { error, text } = await notFound('10.11501/3075355');

      const message =
        'No Crossref record for DOI: 10.11501/3075355 — it is registered with JaLC, not Crossref. JaLC\'s citation: title "Offset inks"; publisher "千葉大学".';
      const hint =
        "No Crossref tool can return a DOI registered with JaLC; query JaLC's metadata service for it.";
      expect(error.message).toBe(message);
      expect(error.data).toMatchObject({
        reason: 'doi_not_found',
        doi: '10.11501/3075355',
        registrationAgency: 'JaLC',
        citation: { title: 'Offset inks', publisher: '千葉大学' },
        recovery: { hint },
      });
      expect(text).toContain(`Error: ${message}\n\nRecovery: ${hint}`);
    });

    it('points a Crossref-registered DOI with no work record at the Funder Registry lookup', async () => {
      mockLookup.mockResolvedValue({ kind: 'registered', agency: 'Crossref' });
      const { error, text } = await notFound('10.13039/100000001');

      expect(error.message).toBe(
        'No Crossref record for DOI: 10.13039/100000001 — Crossref registered this DOI but serves no work record for it.',
      );
      const hint = `${RECOVERY} A Funder Registry DOI (10.13039/…) is looked up with crossref_search_funders funder_doi.`;
      expect(error.data).toMatchObject({ registrationAgency: 'Crossref', recovery: { hint } });
      expect(text).toContain(`Recovery: ${hint}`);
    });

    it('propagates caller cancellation during the lookup instead of the not-found answer', async () => {
      mockGetWork.mockResolvedValue(null);
      mockLookup.mockRejectedValue(requestCancelled('DOI registry lookup cancelled by caller.'));
      const ctx = createMockContext({ errors: getWorkTool.errors });

      await expect(
        getWorkTool.handler(getWorkTool.input.parse({ doi: '10.5281/zenodo.3242074' }), ctx),
      ).rejects.toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    });

    it('asks the registry nothing when Crossref returns the work', async () => {
      mockGetWork.mockResolvedValue({ DOI: '10.1038/nature12373', type: 'journal-article' });

      await runToolContract(getWorkTool, { doi: '10.1038/nature12373' });

      expect(mockLookup).not.toHaveBeenCalled();
    });
  });

  it('rejects DOI with invalid format via Zod schema', () => {
    expect(() => getWorkTool.input.parse({ doi: 'not-a-doi' })).toThrow();
    expect(() => getWorkTool.input.parse({ doi: '10.x/suffix' })).toThrow();
    // A resolver wrapper is accepted around a DOI and never in place of one: the suffix still
    // has to be there, so the schema rejects the same non-DOI whichever URL it arrives inside.
    expect(() => getWorkTool.input.parse({ doi: 'https://doi.org/not-a-doi' })).toThrow();
    expect(() => getWorkTool.input.parse({ doi: 'https://doi.org/10.1038' })).toThrow();
  });

  it('accepts minimum-length DOI registrant (4 digits)', () => {
    const parsed = getWorkTool.input.parse({ doi: '10.1234/suffix' });
    expect(parsed.doi).toBe('10.1234/suffix');
  });

  it('formats output with title, doi, and authors', () => {
    const result = {
      doi: '10.1038/nature12373',
      type: 'journal-article',
      title: 'Cas9 in mammals',
      authors: [{ given: 'Le', family: 'Cong' }],
      abstract: 'Some abstract.',
      isReferencedByCount: 1500,
    };
    const blocks = getWorkTool.format!(result);
    expect(blocks[0]?.type).toBe('text');
    const text = blockText(blocks[0]);
    expect(text).toContain('10.1038/nature12373');
    expect(text).toContain('Le');
    expect(text).toContain('Cong');
    expect(text).toContain('Some abstract.');
    expect(text).toContain('1500');
  });

  it('formats funders, licenses, and links in output', () => {
    const result = {
      doi: '10.1038/nature12373',
      title: 'Test',
      isReferencedByCount: 0,
      funders: [{ name: 'NIH', doi: '10.13039/100000002', award: ['R01-GM123'] }],
      licenses: [
        {
          url: 'https://creativecommons.org/licenses/by/4.0/',
          contentVersion: 'vor',
          delayInDays: 0,
        },
      ],
      links: [
        {
          url: 'https://example.com/full.pdf',
          contentType: 'application/pdf',
          intendedApplication: 'text-mining',
        },
      ],
    };
    const blocks = getWorkTool.format!(result);
    const text = blockText(blocks[0]);
    expect(text).toContain('NIH');
    expect(text).toContain('R01-GM123');
    expect(text).toContain('creativecommons.org');
    expect(text).toContain('vor');
    expect(text).toContain('example.com/full.pdf');
    expect(text).toContain('text-mining');
  });

  /**
   * A DOI copied out of a browser, a citation, or a reference list arrives wrapped in its
   * resolver — `https://doi.org/…`, the older `dx.doi.org` host, or the `doi:` URI scheme.
   * Every one of those unwraps to exactly one DOI, so the call is answerable as sent; the
   * tool that reads funder DOIs has always unwrapped them, and these two rejected the same
   * forms and told the caller to strip the prefix by hand.
   */
  describe('DOI input forms', () => {
    const WRAPPED = [
      'https://doi.org/10.1038/nature12373',
      'http://doi.org/10.1038/nature12373',
      'https://dx.doi.org/10.1038/nature12373',
      'doi:10.1038/nature12373',
      'DOI:10.1038/nature12373',
    ];

    it.each(WRAPPED)('resolves %s to the bare DOI upstream', async (wrapped) => {
      const ctx = createMockContext({ errors: getWorkTool.errors });
      mockGetWork.mockResolvedValue(makeRawWork());

      const input = getWorkTool.input.parse({ doi: wrapped });
      const result = await getWorkTool.handler(input, ctx);

      expect(mockGetWork).toHaveBeenCalledWith('10.1038/nature12373', ctx, CALL_SCOPE);
      expect(result.doi).toBe('10.1038/nature12373');
    });

    it('carries the unwrapped DOI into the not-found failure on both surfaces', async () => {
      mockGetWork.mockResolvedValue(null);

      const result = await runToolContract(getWorkTool, {
        doi: 'https://doi.org/10.9999/missing',
      });

      const error = (
        result.structuredContent as { error?: { message?: string; data?: { doi?: string } } }
      ).error;
      expect(error?.data?.doi).toBe('10.9999/missing');
      expect(error?.message).toContain('10.9999/missing');
      expect(error?.message).not.toContain('https://doi.org/');
      expect(blockText(result.content?.[0])).toContain('10.9999/missing');
    });

    /** The reading is tabled in `doi.test.ts`; these cases prove this tool wires both halves in. */
    it.each([
      ' 10.1038/nature12373 ',
      '<https://doi.org/10.1038/nature12373>',
      'DOI: 10.1038/nature12373',
      'www.doi.org/10.1038/nature12373',
      '10.1038%2Fnature12373',
    ])('reads the pasted form %j in one request, with no notice', async (pasted) => {
      mockGetWork.mockResolvedValue(makeRawWork());

      const result = await runToolContract(getWorkTool, { doi: pasted });

      expect(result.isError).toBeFalsy();
      expect(mockGetWork.mock.calls.map(([doi]) => doi)).toEqual(['10.1038/nature12373']);
      expect(result.structuredContent).not.toHaveProperty('notice');
    });

    it('finds a percent-encoded link after a 404 and names both DOIs, on both surfaces', async () => {
      const found = '10.1016/S0140-6736(20)31180-6';
      mockGetWork.mockImplementation((doi: string) =>
        Promise.resolve(doi === found ? makeRawWork({ DOI: found.toLowerCase() }) : null),
      );

      const result = await runToolContract(getWorkTool, {
        doi: 'https://doi.org/10.1016/S0140-6736%2820%2931180-6',
      });
      const notice =
        'No Crossref record was found for 10.1016/S0140-6736%2820%2931180-6; it was found as 10.1016/S0140-6736(20)31180-6.';

      expect(result.isError).toBeFalsy();
      expect(mockGetWork.mock.calls.map(([doi]) => doi)).toEqual([
        '10.1016/S0140-6736%2820%2931180-6',
        found,
      ]);
      expect(result.structuredContent).toMatchObject({ doi: found.toLowerCase(), notice });
      expect(renderedText(result.content.map(blockText).join('\n'))).toContain(notice);
    });

    it('names the cleaned DOI no agency has registered', async () => {
      mockGetWork.mockResolvedValue(null);
      mockLookup.mockResolvedValue({ kind: 'unregistered' });

      const result = await runToolContract(getWorkTool, {
        doi: 'https://doi.org/10.1038/nature99999%28x%29',
      });

      expect(result.isError).toBe(true);
      expect(mockLookup.mock.calls.map(([doi]) => doi)).toEqual(['10.1038/nature99999(x)']);
      expect(result.structuredContent).toMatchObject({
        error: {
          message:
            'No Crossref record for DOI: 10.1038/nature99999%28x%29 — no registration agency has registered 10.1038/nature99999(x).',
          data: { reason: 'doi_not_found', doi: '10.1038/nature99999%28x%29' },
        },
      });
    });

    it('still rejects a string that is not a DOI in any of those forms', () => {
      // Only wrapping comes off: a DOI is never searched for in other text.
      for (const bad of ['nature12373', 'https://doi.org/nature12373', '10.1038', 'doi:']) {
        expect(getWorkTool.input.safeParse({ doi: bad }).success, bad).toBe(false);
      }
    });
  });

  it('security: output does not leak CROSSREF_MAILTO env value', async () => {
    const originalMailto = process.env.CROSSREF_MAILTO;
    process.env.CROSSREF_MAILTO = 'secret@internal.example.com';
    try {
      const ctx = createMockContext({ errors: getWorkTool.errors });
      mockGetWork.mockResolvedValue(makeRawWork());

      const input = getWorkTool.input.parse({ doi: '10.1038/nature12373' });
      const result = await getWorkTool.handler(input, ctx);
      const blocks = getWorkTool.format!(result);
      const outputText = JSON.stringify(result) + blockText(blocks[0]);

      expect(outputText).not.toContain('secret@internal.example.com');
    } finally {
      if (originalMailto === undefined) delete process.env.CROSSREF_MAILTO;
      else process.env.CROSSREF_MAILTO = originalMailto;
    }
  });
});

describe('getWorkTool texts', () => {
  /** What a client loads says what comes back, not how many requests it took to read it. */
  it('names no request, status, or retired field in its description and schemas', () => {
    const texts = JSON.stringify([
      getWorkTool.description,
      z.toJSONSchema(getWorkTool.input, { io: 'input' }),
      z.toJSONSchema(wireSchema, { io: 'output' }),
    ]);
    expect(texts).not.toMatch(
      /second request|one request|\b404\b|\/works\/|subject classification/i,
    );
  });

  /** Every session loads the description, and the output schema already describes each field. */
  it('names the routes a caller takes next, and leaves the field list to the output schema', () => {
    const { description } = getWorkTool;
    for (const route of [
      'crossref_get_references',
      'crossref_get_member',
      'crossref_search_works',
      'OpenAlex',
      'publishedVersions',
      'an absent one does not prove there was none',
    ]) {
      expect(description).toContain(route);
    }
    expect(description.length).toBeLessThan(1500);
  });
});

describe('getWorkTool page-size clamp', () => {
  const CLAMP = 'limit 10001 is above the per-call cap of 10000, so 10000 was applied.';

  it('clamps limit above 10000: pages 10000 authors, reports cap 10000, and advances nextOffset by the page', async () => {
    mockGetWork.mockResolvedValue(makeRawWork({ author: makeAuthors(12_000) }));

    const result = await runToolContract(getWorkTool, {
      doi: '10.1038/nature12373',
      offset: 100,
      limit: 10_001,
    });

    const structured = result.structuredContent as {
      authors?: Array<{ given?: string }>;
      notice?: string;
    };
    expect(structured.authors).toHaveLength(10_000);
    expect(structured.authors?.[0]?.given).toBe('G100');
    expect(structured.authors?.at(-1)?.given).toBe('G10099');
    expect(result.structuredContent).toMatchObject({
      truncated: true,
      shown: 10_000,
      cap: 10_000,
      nextOffset: 10_100,
    });
    expect(structured.notice).toBe(
      `${CLAMP} Showing authors 101–10100 of 12000. Call again with offset=10100 for the next page.`,
    );
    const text = result.content.map(blockText).join('\n');
    expect(text).toContain(CLAMP);
    expect(text).toContain('G10099 F10099');
    expect(text).not.toContain('G10100 F10100');
  });

  it('returns a 5,156-author list whole at limit 10000, with no notice and no nextOffset', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({ DOI: '10.1103/PhysRevLett.114.191803', author: makeAuthors(5156) }),
    );

    const result = await runToolContract(getWorkTool, {
      doi: '10.1103/PhysRevLett.114.191803',
      limit: 10_000,
    });

    const structured = result.structuredContent as {
      authors?: Array<{ given?: string }>;
      authorCount?: number;
    };
    expect(structured.authors).toHaveLength(5156);
    expect(structured.authors?.at(-1)?.given).toBe('G5155');
    expect(structured.authorCount).toBe(5156);
    expect(result.structuredContent).not.toHaveProperty('nextOffset');
    expect(result.structuredContent).not.toHaveProperty('truncated');
    expect(result.structuredContent).not.toHaveProperty('notice');
    expect(result.content.map(blockText).join('\n')).toContain('G5155 F5155');
  });

  it('joins the clamp to the update notice and discloses it when the whole list fits', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        author: makeAuthors(3),
        'updated-by': [
          {
            DOI: '10.1038/retraction',
            type: 'retraction',
            source: 'publisher',
            updated: { 'date-parts': [[2020, 1, 1]] },
          },
        ],
      }),
    );

    const result = await runToolContract(getWorkTool, {
      doi: '10.1038/nature12373',
      limit: 10_001,
    });

    const structured = result.structuredContent as { notice?: string; truncated?: boolean };
    expect(structured.truncated).toBeUndefined();
    // The update text leads; the clamp follows it rather than overwriting it.
    expect(structured.notice).toBe(
      `Crossref records updates to this work: retraction (publisher). updatedBy names each notice DOI; call crossref_get_work with one to read it. ${CLAMP}`,
    );
  });
});

/**
 * The update entry shape and its line are shared with crossref_search_works. What
 * crossref_get_work advertises and renders for them is pinned here so sharing them changes
 * neither.
 */
describe('getWorkTool update entries', () => {
  const ENTRY_SCHEMA = {
    type: 'object',
    properties: {
      doi: {
        type: 'string',
        description:
          "DOI on the other side of the link: the notice, in updatedBy; the updated work, in updateTo. It is this work's own DOI when the update was made to this record in place.",
      },
      type: {
        type: 'string',
        description:
          'Crossref update type as deposited: correction, erratum, corrigendum, addendum, retraction, withdrawal, expression_of_concern, new_version, new_edition, or another code',
      },
      source: {
        type: 'string',
        description:
          'Who recorded the link: publisher, or retraction-watch for an entry Crossref carries from the Retraction Watch database',
      },
      recordId: {
        description: 'Retraction Watch record ID. Present only on retraction-watch entries.',
        type: 'string',
      },
      updated: {
        description: 'Date the update was issued',
        type: 'object',
        properties: {
          year: { description: 'Year', type: 'number' },
          month: { description: 'Month (1–12)', type: 'number' },
          day: { description: 'Day of month', type: 'number' },
        },
        additionalProperties: false,
      },
    },
    required: ['doi', 'type', 'source'],
    additionalProperties: false,
    description: 'Update link',
  };

  it('advertises updatedBy and updateTo in the same entry shape', () => {
    const schema = z.toJSONSchema(getWorkTool.output) as {
      properties: Record<string, { description?: string; items?: unknown }>;
    };

    expect(schema.properties.updatedBy?.items).toEqual(ENTRY_SCHEMA);
    expect(schema.properties.updateTo?.items).toEqual(ENTRY_SCHEMA);
    expect(schema.properties.updateTo?.description).toBe(
      'Works this record is an update notice for, in the entry shape updatedBy uses and in deposited order. Omitted when the record is not registered as a notice.',
    );
  });

  it('renders both sections with one line per entry, every field on it', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({
        'updated-by': [
          {
            DOI: '10.1016/s0140-6736(20)31324-6',
            type: 'retraction',
            label: 'Retraction',
            source: 'retraction-watch',
            'record-id': '23529',
            updated: { 'date-parts': [[2020, 6, 5]] },
          },
          { DOI: '10.1000/erratum', type: 'erratum', source: 'publisher' },
        ],
        'update-to': [
          {
            DOI: '10.1000/original',
            type: 'retraction',
            source: 'publisher',
            updated: { 'date-parts': [[2020, 5]] },
          },
        ],
      }),
    );

    const result = await runToolContract(getWorkTool, { doi: '10.1038/nature12373' });
    const text = result.content.map(blockText).join('\n');

    expect(text).toContain(
      [
        '',
        '**Updated by:**',
        '- 10.1016/s0140-6736(20)31324-6 — retraction (retraction-watch, record 23529), 2020-06-05',
        '- 10.1000/erratum — erratum (publisher)',
        '',
        '**Update notice for:**',
        '- 10.1000/original — retraction (publisher), 2020-05',
        '',
      ].join('\n'),
    );
    expect(result.structuredContent).toMatchObject({
      updatedBy: [
        {
          doi: '10.1016/s0140-6736(20)31324-6',
          type: 'retraction',
          source: 'retraction-watch',
          recordId: '23529',
          updated: { year: 2020, month: 6, day: 5 },
        },
        { doi: '10.1000/erratum', type: 'erratum', source: 'publisher' },
      ],
      updateTo: [
        {
          doi: '10.1000/original',
          type: 'retraction',
          source: 'publisher',
          updated: { year: 2020, month: 5 },
        },
      ],
    });
  });
});

/**
 * Each field of a trial number and an assertion on its own normalizer: identifiers, codes, and
 * addresses byte-exact, a value through the JATS pass since publishers deposit inline markup in
 * it, labels through the baseline pass. Shapes the captured records do not all carry are built
 * here: a trial stage, a value deposited across lines, a URL repeating its value, a label that
 * normalizes to nothing, and codes and addresses holding character references and space runs —
 * every captured one is already in normal form, so only these can tell byte-exact from normalized.
 */
describe('getWorkTool clinical trial numbers and assertions', () => {
  async function run(overrides: Record<string, unknown>) {
    mockGetWork.mockResolvedValue(makeRawWork(overrides));
    const result = await runToolContract(getWorkTool, { doi: '10.1038/nature12373' });
    expect(result.isError).toBeFalsy();
    wireSchema.parse(result.structuredContent);
    return {
      structured: result.structuredContent,
      lines: result.content.map(blockText).join('\n').split('\n'),
    };
  }

  it('relays a trial number, registry, and stage byte-exact on both surfaces', async () => {
    const { structured, lines } = await run({
      'clinical-trial-number': [
        {
          'clinical-trial-number': 'ISRCTN12345678',
          registry: '10.18810/isrctn',
          type: 'preResults',
        },
        { 'clinical-trial-number': 'nct00000001' },
      ],
    });

    expect(structured).toMatchObject({
      clinicalTrialNumbers: [
        { number: 'ISRCTN12345678', registry: '10.18810/isrctn', type: 'preResults' },
        { number: 'nct00000001' },
      ],
    });
    const heading = lines.indexOf('**Clinical trial numbers:**');
    expect(lines.slice(heading + 1, heading + 3)).toEqual([
      '- ISRCTN12345678 — 10.18810/isrctn (preResults)',
      '- nct00000001',
    ]);
  });

  it('reads a value deposited across lines and in markup as one line of plain text', async () => {
    const { structured, lines } = await run({
      assertion: [
        {
          name: 'Ethics',
          value: '  Line one\n   line two\r\n# not a heading\n- nor a bullet <i>x</i> &amp; y',
          label: ' A&amp;B\n label ',
          group: { name: 'Group_1', label: 'G &lt;1&gt;' },
          URL: 'https://example.org/a_b',
          explanation: { URL: 'https://example.org/why' },
          order: 3,
        },
      ],
    });

    expect((structured as { assertions: unknown[] }).assertions).toEqual([
      {
        name: 'Ethics',
        value: 'Line one line two # not a heading - nor a bullet x & y',
        label: 'A&B label',
        group: 'Group_1',
        groupLabel: 'G <1>',
        url: 'https://example.org/a_b',
        explanationUrl: 'https://example.org/why',
      },
    ]);
    const heading = lines.indexOf('**Assertions:**');
    expect(lines[heading + 1]).toBe(
      '- G <1> (Group_1) — A&B label (Ethics): Line one line two # not a heading - nor a bullet x & y — URL: https://example.org/a_b — explanation: https://example.org/why',
    );
    expect(lines.some((line) => /^(?:# not|- nor)/.test(line))).toBe(false);
  });

  /** The comparison reads the value as returned, so one deposited escaped or padded still repeats. */
  it('omits a url that repeats its normalized value, and keeps one that differs', async () => {
    const { structured } = await run({
      assertion: [
        {
          name: 'aims_and_scope_url',
          value: 'https://journal.example/aims',
          URL: 'https://journal.example/aims',
        },
        {
          name: 'aims_and_scope_url',
          value: '\n  https://journal.example/scope?a=1&amp;b=2\n',
          URL: 'https://journal.example/scope?a=1&b=2',
        },
        { name: 'related_data', value: 'Data', URL: 'https://doi.org/10.1000/data' },
      ],
    });

    expect((structured as { assertions: unknown[] }).assertions).toEqual([
      { name: 'aims_and_scope_url', value: 'https://journal.example/aims' },
      { name: 'aims_and_scope_url', value: 'https://journal.example/scope?a=1&b=2' },
      { name: 'related_data', value: 'Data', url: 'https://doi.org/10.1000/data' },
    ]);
  });

  /**
   * Codes, identifiers, and addresses are relayed as deposited — no reference decoded, no space
   * collapsed — while a label takes the baseline pass alone: references decoded and whitespace
   * collapsed, a tag-like run kept as text rather than stripped as markup.
   */
  it('relays every code, identifier, and address byte-exact, and each label through the baseline pass', async () => {
    const { structured } = await run({
      'clinical-trial-number': [
        {
          'clinical-trial-number': 'NCT&amp;0001  ',
          registry: ' 10.18810/a&amp;b',
          type: 'post  Results',
        },
      ],
      assertion: [
        {
          name: 'peer_review&amp;method ',
          value: 'v',
          label: ' <i>Peer</i>  review &amp; method',
          group: { name: ' peer  review', label: 'Group &amp; <b>label</b>' },
          URL: 'https://example.org/a?x=1&amp;y=2 ',
          explanation: { URL: ' https://example.org/why?p=1&amp;q=2' },
        },
      ],
    });

    const { clinicalTrialNumbers, assertions } = structured as {
      clinicalTrialNumbers: unknown[];
      assertions: unknown[];
    };
    expect(clinicalTrialNumbers).toEqual([
      { number: 'NCT&amp;0001  ', registry: ' 10.18810/a&amp;b', type: 'post  Results' },
    ]);
    expect(assertions).toEqual([
      {
        name: 'peer_review&amp;method ',
        value: 'v',
        label: '<i>Peer</i> review & method',
        group: ' peer  review',
        groupLabel: 'Group & <b>label</b>',
        url: 'https://example.org/a?x=1&amp;y=2 ',
        explanationUrl: ' https://example.org/why?p=1&amp;q=2',
      },
    ]);
  });

  it('omits a value, label, or group label that normalizes to nothing, keeping the entry', async () => {
    const { structured, lines } = await run({
      assertion: [
        { name: 'copyright' },
        { name: 'n', value: ' <p/> ', label: '&#160;', group: { name: 'g', label: '  ' } },
      ],
    });

    expect((structured as { assertions: unknown[] }).assertions).toEqual([
      { name: 'copyright' },
      { name: 'n', group: 'g' },
    ]);
    const heading = lines.indexOf('**Assertions:**');
    expect(lines.slice(heading + 1, heading + 3)).toEqual(['- copyright', '- g — n']);
  });

  it('escapes deposited text the way every other deposited value is escaped', async () => {
    const { structured, lines } = await run({
      assertion: [{ name: 'note', label: '*Note*', value: '*not* emphasis, _nor_ this, [a](b)' }],
    });

    expect((structured as { assertions: Array<{ value: string }> }).assertions[0]?.value).toBe(
      '*not* emphasis, _nor_ this, [a](b)',
    );
    const line = lines[lines.indexOf('**Assertions:**') + 1] ?? '';
    expect(line).toBe('- \\*Note\\* (note): \\*not\\* emphasis, \\_nor\\_ this, [a\\](b)');
    const html = commonmark(line);
    expect(html).not.toContain('<em>');
    expect(html).not.toContain('<a ');
    expect(renderedText(line)).toBe('*Note* (note): *not* emphasis, _nor_ this, [a](b)\n');
  });
});

/** A grant record holding `projects` as its deposited `project` elements. */
function makeGrant(
  projects: Array<Record<string, unknown>>,
  overrides: Record<string, unknown> = {},
) {
  return {
    DOI: '10.99999/grant-1',
    type: 'grant',
    award: 'G-1',
    publisher: 'A Funder',
    issued: { 'date-parts': [[2020, 1, 1]] },
    project: projects,
    ...overrides,
  };
}

/** Distinct, order-checkable investigators — `A0 F0`, `A1 F1`, … for tag `A`. */
function makeInvestigators(count: number, tag: string) {
  return Array.from({ length: count }, (_, i) => ({
    given: `${tag}${i}`,
    family: `F${i}`,
    affiliation: [],
  }));
}

type GrantResult = {
  projects?: Array<{
    titles?: Array<{ title: string; language?: string }>;
    descriptions?: Array<{ description: string; language?: string }>;
    leadInvestigators?: Array<{ given?: string }>;
    coLeadInvestigators?: Array<{ given?: string }>;
    investigators?: Array<{ given?: string }>;
    amount?: unknown;
    funding?: Array<{ amount?: unknown; funder: unknown }>;
  }>;
  investigatorCount?: number;
  offset?: number;
  nextOffset?: number;
  notice?: string;
  review?: unknown;
};

async function runGrant(
  raw: Record<string, unknown> & { DOI: string },
  args: Record<string, unknown> = {},
) {
  mockGetWork.mockResolvedValue(raw);
  const result = await runToolContract(getWorkTool, { doi: raw.DOI, ...args });
  expect(result.isError).toBeFalsy();
  return {
    structured: result.structuredContent as GrantResult,
    text: result.content.map(blockText).join('\n'),
  };
}

/** The bullets under `label` in a Markdown document, up to the blank line closing them. */
function bulletsUnder(text: string, label: string): string[] {
  const lines = text.split('\n');
  const start = lines.indexOf(label);
  if (start < 0) return [];
  const end = lines.indexOf('', start);
  return lines.slice(start + 1, end < 0 ? undefined : end);
}

describe('getWorkTool grants', () => {
  /**
   * Crossref's schema lets a grant deposit several projects, though every sampled grant deposits
   * one. The investigators of all of them form one list in deposited order, which offset and limit
   * page as one; a project with no investigator list sits between the others untouched.
   */
  const threeProjects = () =>
    makeGrant([
      { 'project-title': [{ title: 'First' }], investigator: makeInvestigators(3, 'A') },
      { 'project-title': [{ title: 'Middle' }], 'lead-investigator': makeInvestigators(1, 'L') },
      { 'project-title': [{ title: 'Last' }], investigator: makeInvestigators(4, 'B') },
    ]);

  it('pages the investigators of several projects as one list in deposited order', async () => {
    const pages: Array<{ parts: Array<string[] | undefined>; nextOffset?: number }> = [];
    for (const offset of [0, 2, 4, 6]) {
      const { structured } = await runGrant(threeProjects(), { offset, limit: 2 });
      expect(structured.investigatorCount).toBe(7);
      expect(structured.offset).toBe(offset);
      // The project depositing a lead and no investigator list keeps its lead on every page.
      expect(structured.projects?.[1]?.leadInvestigators?.map((i) => i.given)).toEqual(['L0']);
      pages.push({
        parts: (structured.projects ?? []).map((p) => p.investigators?.map((i) => i.given ?? '')),
        ...(structured.nextOffset !== undefined && { nextOffset: structured.nextOffset }),
      });
    }

    expect(pages).toEqual([
      { parts: [['A0', 'A1'], undefined, []], nextOffset: 2 },
      { parts: [['A2'], undefined, ['B0']], nextOffset: 4 },
      { parts: [[], undefined, ['B1', 'B2']], nextOffset: 6 },
      { parts: [[], undefined, ['B3']] },
    ]);
  });

  it('labels each project and the index its part of the page starts at, on content[]', async () => {
    const { structured, text } = await runGrant(threeProjects(), { offset: 2, limit: 2 });

    expect(structured.notice).toBe(
      'Showing investigators 3–4 of 7. Call again with offset=4 for the next page.',
    );
    expect(bulletsUnder(text, '**Project 1 of 3:**')).toEqual(['- Title: First']);
    expect(bulletsUnder(text, '**Project 3 of 3:**')).toEqual(['- Title: Last']);
    expect(bulletsUnder(text, '**Investigators:** showing 1 of 7, starting at index 2')).toEqual([
      '- A2 F2',
    ]);
    expect(bulletsUnder(text, '**Investigators:** showing 1 of 7, starting at index 3')).toEqual([
      '- B0 F0',
    ]);
    expect(bulletsUnder(text, '**Lead investigators:**')).toEqual(['- L0 F0']);
    // Each project's sections follow its own label, in deposited order.
    const order = [
      '**Project 1 of 3:**',
      '**Investigators:** showing 1 of 7, starting at index 2',
      '**Project 2 of 3:**',
      '**Lead investigators:**',
      '**Project 3 of 3:**',
      '**Investigators:** showing 1 of 7, starting at index 3',
    ].map((label) => text.split('\n').indexOf(label));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[0]).toBeGreaterThan(-1);
  });

  it('explains an offset past the end of every project, keeping each project', async () => {
    const { structured, text } = await runGrant(threeProjects(), { offset: 7, limit: 2 });

    expect(structured.projects?.map((p) => p.investigators?.length)).toEqual([0, undefined, 0]);
    expect(structured.notice).toBe(
      'Offset 7 is past the end of this investigator list (7 investigators). Request an offset below 7.',
    );
    expect(structured.nextOffset).toBeUndefined();
    expect(text).toContain('**Investigators:** showing 0 of 7, starting at index 7');
  });

  it('returns lead and co-lead investigators whole, whatever the page', async () => {
    const { structured } = await runGrant(
      makeGrant([
        {
          'project-title': [{ title: 'T' }],
          'lead-investigator': makeInvestigators(6, 'L'),
          'co-lead-investigator': makeInvestigators(4, 'C'),
          investigator: makeInvestigators(5, 'I'),
        },
      ]),
      { offset: 4, limit: 2 },
    );
    const [project] = structured.projects ?? [];

    expect(project?.leadInvestigators).toHaveLength(6);
    expect(project?.coLeadInvestigators).toHaveLength(4);
    expect(project?.investigators?.map((i) => i.given)).toEqual(['I4']);
    // Only the plain investigator list is counted and paged.
    expect(structured.investigatorCount).toBe(5);
    expect(structured.nextOffset).toBeUndefined();
  });

  it('shares one notice between the limit clamp and the investigator page', async () => {
    const { structured } = await runGrant(
      makeGrant([
        { 'project-title': [{ title: 'T' }], investigator: makeInvestigators(10_005, 'I') },
      ]),
      { limit: 10_001 },
    );

    expect(structured.projects?.[0]?.investigators).toHaveLength(10_000);
    expect(structured).toMatchObject({ nextOffset: 10_000, investigatorCount: 10_005 });
    expect(structured.notice).toBe(
      'limit 10001 is above the per-call cap of 10000, so 10000 was applied. Showing investigators 1–10000 of 10005. Call again with offset=10000 for the next page.',
    );
  });

  it('keeps the author paging notices exactly as they were', async () => {
    const pastEnd = createMockContext({ errors: getWorkTool.errors });
    mockGetWork.mockResolvedValue(makeRawWork({ DOI: '10.1038/x', author: makeAuthors(11) }));
    await getWorkTool.handler(getWorkTool.input.parse({ doi: '10.1038/x', offset: 500 }), pastEnd);
    expect(getEnrichment(pastEnd).notice).toBe(
      'Offset 500 is past the end of this author list (11 authors). Request an offset below 11.',
    );

    const cut = createMockContext({ errors: getWorkTool.errors });
    mockGetWork.mockResolvedValue(makeRawWork({ DOI: '10.1038/x', author: makeAuthors(30) }));
    await getWorkTool.handler(getWorkTool.input.parse({ doi: '10.1038/x', limit: 5 }), cut);
    expect(getEnrichment(cut)).toMatchObject({
      nextOffset: 5,
      truncated: true,
      shown: 5,
      cap: 5,
      notice: 'Showing authors 1–5 of 30. Call again with offset=5 for the next page.',
    });
  });

  it('pages an author list and an investigator list with the one window, should a record carry both', async () => {
    const { structured } = await runGrant(
      makeGrant([{ 'project-title': [{ title: 'T' }], investigator: makeInvestigators(3, 'I') }], {
        author: makeAuthors(3),
      }),
      { limit: 2 },
    );

    expect(structured).toMatchObject({ authorCount: 3, investigatorCount: 3, nextOffset: 2 });
    expect(structured.projects?.[0]?.investigators?.map((i) => i.given)).toEqual(['I0', 'I1']);
    expect(structured.notice).toBe(
      'Showing authors 1–2 of 3. Showing investigators 1–2 of 3. Call again with offset=2 for the next page.',
    );
  });

  it('returns a project depositing only a title, with no investigator count or page', async () => {
    const { structured, text } = await runGrant(makeGrant([{ 'project-title': [{ title: 'T' }] }]));

    expect(structured.projects).toEqual([{ titles: [{ title: 'T' }] }]);
    for (const key of ['investigatorCount', 'offset', 'notice', 'awardStart'])
      expect(structured).not.toHaveProperty(key);
    expect(bulletsUnder(text, '**Project:**')).toEqual(['- Title: T']);
    expect(text).not.toContain('**Investigators:**');
  });

  it('omits an empty investigator list like one never deposited', async () => {
    const { structured } = await runGrant(
      makeGrant([{ 'project-title': [{ title: 'T' }], investigator: [], 'lead-investigator': [] }]),
    );

    expect(structured.projects).toEqual([{ titles: [{ title: 'T' }] }]);
    expect(structured).not.toHaveProperty('investigatorCount');
  });

  it('keeps an investigator deposited with no name in its place, on both surfaces', async () => {
    const { structured, text } = await runGrant(
      makeGrant([
        {
          'project-title': [{ title: 'T' }],
          investigator: [
            { affiliation: [] },
            { given: 'Named', family: 'Person', affiliation: [{}] },
            { affiliation: [{ country: 'PT' }], 'alternate-name': ['  ', 'Alias &amp; Co'] },
          ],
        },
      ]),
    );

    expect(structured.projects?.[0]?.investigators).toEqual([
      {},
      { given: 'Named', family: 'Person', affiliation: [{}] },
      { affiliation: [{ country: 'PT' }], alternateNames: ['Alias & Co'] },
    ]);
    expect(structured.investigatorCount).toBe(3);
    expect(bulletsUnder(text, '**Investigators:** showing 3 of 3, starting at index 0')).toEqual([
      '- (unknown)',
      '- Named Person — (no name deposited)',
      '- (unknown) (also Alias & Co) — (no name deposited) (PT)',
    ]);
  });

  it('keeps an amount of 0 and a percentage of 0, and omits a null currency or percentage', async () => {
    const funder = { id: [{ id: '10.13039/1', 'id-type': 'DOI' }], name: 'F' };
    const { structured, text } = await runGrant(
      makeGrant([
        {
          'project-title': [{ title: 'T' }],
          'award-amount': { amount: 0, currency: null },
          funding: [
            {
              type: 'grant',
              'award-amount': { amount: 12.5, currency: 'EUR', percentage: null },
              funder,
            },
            { type: 'award', 'award-amount': { amount: 5, currency: null, percentage: 0 }, funder },
          ],
        },
      ]),
    );
    const [project] = structured.projects ?? [];

    expect(project?.amount).toEqual({ amount: 0 });
    expect(project?.funding?.map((f) => f.amount)).toEqual([
      { amount: 12.5, currency: 'EUR' },
      { amount: 5, percentage: 0 },
    ]);
    expect(bulletsUnder(text, '**Project:**')).toEqual([
      '- Title: T',
      '- Amount: 0',
      '- Funding: grant — F — 10.13039/1 — amount 12.5 EUR',
      '- Funding: award — F — 10.13039/1 — amount 5 (0%)',
    ]);
  });

  it("reads a funder's DOI and ROR from its identifiers by type, named or not", async () => {
    const { structured, text } = await runGrant(
      makeGrant([
        {
          'project-title': [{ title: 'T' }],
          funding: [
            { type: 'a', funder: { id: [{ id: 'https://ror.org/0abc', 'id-type': 'ror' }] } },
            {
              type: 'b',
              funder: {
                id: [
                  { id: '10.13039/2', 'id-type': 'doi' },
                  { id: 'https://ror.org/0def', 'id-type': 'ROR' },
                ],
              },
            },
            {
              type: 'c',
              funder: { id: [{ id: '0000 0001', 'id-type': 'ISNI' }], name: 'Named &amp; Co' },
            },
            { type: 'd', funder: { id: [{ id: '0000 0002', 'id-type': 'ISNI' }] } },
          ],
        },
      ]),
    );

    expect(structured.projects?.[0]?.funding?.map((f) => f.funder)).toEqual([
      { ror: 'https://ror.org/0abc' },
      { doi: '10.13039/2', ror: 'https://ror.org/0def' },
      { name: 'Named & Co' },
      {},
    ]);
    expect(bulletsUnder(text, '**Project:**').slice(1)).toEqual([
      '- Funding: a — https://ror.org/0abc',
      '- Funding: b — 10.13039/2 — https://ror.org/0def',
      '- Funding: c — Named & Co',
      '- Funding: d — (no name deposited)',
    ]);
  });

  it('removes markup from titles and descriptions as from work titles, and escapes them on content[]', async () => {
    const { structured, text } = await runGrant(
      makeGrant([
        {
          'project-title': [
            { title: 'Roots of <i>Arabidopsis</i> *in situ*', language: 'en' },
            { title: '  ', language: 'pt' },
          ],
          'project-description': [
            { description: '<p>Para one.</p><p>Para _two_.</p>' },
            { description: '&#x0D;' },
          ],
        },
      ]),
    );

    expect(structured.projects?.[0]).toEqual({
      titles: [{ title: 'Roots of Arabidopsis *in situ*', language: 'en' }],
      descriptions: [{ description: 'Para one. Para _two_.' }],
    });
    const bullets = bulletsUnder(text, '**Project:**');
    expect(bullets).toEqual([
      '- Title (en): Roots of Arabidopsis \\*in situ\\*',
      '- Description: Para one. Para \\_two\\_.',
    ]);
    expect(commonmark(bullets.join('\n'))).not.toContain('<em>');
  });

  it('reads the award start at the record level and each project date where deposited', async () => {
    const { structured, text } = await runGrant(
      makeGrant(
        [
          {
            'project-title': [{ title: 'T' }],
            'award-start': { 'date-parts': [[2021, 3]] },
            'award-planned-start': { 'date-parts': [[2021, 1, 1]] },
            'award-planned-end': { 'date-parts': [[2024, null]] },
          },
        ],
        { 'award-start': { 'date-parts': [[2021, 3, 2]] } },
      ),
    );

    expect(structured).toMatchObject({
      awardStart: { year: 2021, month: 3, day: 2 },
      projects: [
        {
          start: { year: 2021, month: 3 },
          plannedStart: { year: 2021, month: 1, day: 1 },
          plannedEnd: { year: 2024 },
        },
      ],
    });
    expect(text.split('\n')).toContain('**Award start:** 2021-03-02');
    expect(bulletsUnder(text, '**Project:**')).toContain(
      '- Dates: start 2021-03, planned start 2021-01-01, planned end 2024',
    );
  });

  it('escapes the award number and the codes it renders', async () => {
    const { text } = await runGrant(
      makeGrant(
        [
          {
            'project-title': [{ title: 'T', language: '*en*' }],
            funding: [{ type: '*grant*', scheme: '_S_', funder: { name: 'F', id: [] } }],
          },
        ],
        { award: '*A-1*' },
      ),
    );

    expect(text.split('\n')).toContain('**Award:** \\*A-1\\*');
    expect(bulletsUnder(text, '**Project:**')).toEqual([
      '- Title (\\*en\\*): T',
      '- Funding: \\*grant\\*, scheme \\_S\\_ — F',
    ]);
  });

  it('describes the investigator page on offset, limit, and published', () => {
    const shape = getWorkTool.input.shape;
    expect(shape.offset.description).toMatch(/investigator/);
    expect(shape.limit.description).toMatch(/investigator/);
    expect(getWorkTool.output.shape.published.description).toMatch(/award start/);
  });
});

describe('getWorkTool peer reviews', () => {
  it('relays every review field on both surfaces, the statement through the markup pass', async () => {
    const { structured, text } = await runGrant({
      DOI: '10.99999/review-1',
      type: 'peer-review',
      title: ['Referee report'],
      review: {
        stage: 'pre-publication',
        type: 'referee-report',
        'running-number': 'R*1',
        'revision-round': '0',
        recommendation: 'major-revision',
        'competing-interest-statement': 'None <i>declared</i>,\n  at all.',
        language: 'en',
      },
    });

    expect(structured.review).toEqual({
      stage: 'pre-publication',
      type: 'referee-report',
      runningNumber: 'R*1',
      revisionRound: '0',
      recommendation: 'major-revision',
      competingInterestStatement: 'None declared, at all.',
      language: 'en',
    });
    const lines = text.split('\n');
    expect(lines).toContain(
      '**Review:** type: referee-report; stage: pre-publication; running number: R\\*1; revision round: 0; recommendation: major-revision; language: en',
    );
    expect(lines).toContain('**Review competing interests:** None declared, at all.');
  });

  it('omits a review holding nothing it projects, and a statement that normalizes to nothing', async () => {
    const empty = await runGrant({ DOI: '10.99999/review-2', type: 'peer-review', review: {} });
    expect(empty.structured).not.toHaveProperty('review');
    expect(empty.text).not.toContain('**Review');

    const blank = await runGrant({
      DOI: '10.99999/review-3',
      type: 'peer-review',
      review: { stage: 'post-publication', 'competing-interest-statement': ' &#x0D; ' },
    });
    expect(blank.structured.review).toEqual({ stage: 'post-publication' });
    expect(blank.text).not.toContain('**Review competing interests:**');
  });
});

/**
 * The handler's side of the published-version lookup: which records ask, what they send, and how
 * each answer the service hands back reaches both surfaces. The failure classes themselves are
 * tabled at the service seam (`crossref-service.test.ts`) and driven end to end through the real
 * service in `get-work-records.test.ts`.
 */
describe('getWorkTool published versions', () => {
  const PREPRINT = '10.1101/2020.03.22.002386';
  const FILTER = `{"relation.type":"has-preprint","relation.object":"${PREPRINT}"}`;
  const FAILED = `The lookup for this preprint's published versions failed, so publishedVersions is omitted — which does not mean it has none. crossref_search_works with filter ${FILTER} runs the same lookup.`;
  const ARTICLE = {
    DOI: '10.1038/s41586-020-2286-9',
    type: 'journal-article',
    title: ['A SARS-CoV-2 protein interaction map reveals targets for drug repurposing'],
  };

  function makePreprint(overrides: Record<string, unknown> = {}) {
    return makeRawWork({
      DOI: PREPRINT,
      type: 'posted-content',
      subtype: 'preprint',
      'container-title': undefined,
      ...overrides,
    });
  }

  async function run(args: Record<string, unknown> = {}) {
    const result = await runToolContract(getWorkTool, { doi: PREPRINT, ...args });
    expect(result.isError).toBeFalsy();
    return {
      result,
      structured: result.structuredContent as Record<string, unknown>,
      lines: result.content.map(blockText).join('\n').split('\n'),
    };
  }

  it('asks once, ORing raw.DOI and mixed-case caller spelling, and returns the works on both surfaces', async () => {
    mockGetWork.mockResolvedValue(makePreprint({ DOI: '10.2196/preprints.17294' }));
    mockPublishedVersions.mockResolvedValue({ kind: 'found', total: 1, works: [ARTICLE] });

    const { structured, lines } = await run({ doi: 'https://doi.org/10.2196/PREPRINTS.17294' });

    expect(mockPublishedVersions).toHaveBeenCalledTimes(1);
    expect(mockPublishedVersions.mock.calls[0]?.[0]).toEqual([
      '10.2196/preprints.17294',
      '10.2196/PREPRINTS.17294',
    ]);
    expect(structured.publishedVersions).toEqual([
      {
        doi: '10.1038/s41586-020-2286-9',
        type: 'journal-article',
        title: 'A SARS-CoV-2 protein interaction map reveals targets for drug repurposing',
      },
    ]);
    expect(structured).not.toHaveProperty('notice');
    const label = lines.indexOf('**Published versions:**');
    expect(label).toBeGreaterThan(-1);
    expect(lines[label + 1]).toBe(
      '- 10.1038/s41586-020-2286-9 (journal-article) — A SARS-CoV-2 protein interaction map reveals targets for drug repurposing',
    );
    // Ahead of the author page, which can run to thousands of lines.
    expect(label).toBeLessThan(lines.findIndex((line) => line.startsWith('**Authors:**')));
  });

  it('returns an empty list and case-sensitivity notice on both surfaces when no work matches', async () => {
    mockGetWork.mockResolvedValue(makePreprint());

    const { result, structured, lines } = await run();
    const expectedNotice = `No published version was found matching relation.object ${PREPRINT}; Crossref's relation.object filter matches case-sensitively, so a deposit spelling the preprint DOI in another letter case is not found.`;

    expect(structured.publishedVersions).toEqual([]);
    expect(structured.notice).toBe(expectedNotice);
    expect(lines).toContain('**Published versions:** none found');
    expect(renderedText(result.content.map(blockText).join('\n'))).toContain(expectedNotice);

    // When two case-variant spellings were searched, both are named in the empty-result notice.
    const upper = '10.1101/2020.03.22.002386X';
    mockGetWork.mockResolvedValueOnce(makePreprint({ DOI: upper.toLowerCase() }));
    const both = await run({ doi: upper });
    expect(both.structured.notice).toBe(
      `No published version was found matching relation.object ${upper.toLowerCase()} or ${upper}; Crossref's relation.object filter matches case-sensitively, so a deposit spelling the preprint DOI in another letter case is not found.`,
    );
  });

  it('returns the first ten above ten, naming the total and the filter that lists them all', async () => {
    const works = Array.from({ length: 10 }, (_, i) => ({ DOI: `10.1000/a.${i}` }));
    mockGetWork.mockResolvedValue(makePreprint());
    mockPublishedVersions.mockResolvedValue({ kind: 'found', total: 14, works });

    const { result, structured, lines } = await run();
    const notice = `14 works name this preprint in has-preprint; publishedVersions holds the first 10. crossref_search_works with filter ${FILTER} lists every one.`;

    expect(structured.publishedVersions).toEqual(works.map((w) => ({ doi: w.DOI })));
    expect(structured.notice).toBe(notice);
    expect(lines).toContain('- 10.1000/a.9');
    expect(renderedText(result.content.map(blockText).join('\n'))).toContain(notice);
  });

  it('omits the field and says the lookup failed, on both surfaces, when it failed', async () => {
    mockGetWork.mockResolvedValue(makePreprint());
    mockPublishedVersions.mockResolvedValue({ kind: 'failed' });

    const { result, structured, lines } = await run();

    expect(structured).not.toHaveProperty('publishedVersions');
    expect(structured.notice).toBe(FAILED);
    expect(structured).toMatchObject({ doi: PREPRINT, title: 'Cas9 in mammals' });
    expect(lines.some((line) => line.startsWith('**Published versions:**'))).toBe(false);
    expect(renderedText(result.content.map(blockText).join('\n'))).toContain(FAILED);
  });

  it.each([
    ['a journal article', { type: 'journal-article' }],
    ['posted content of subtype other', { type: 'posted-content', subtype: 'other' }],
    ['posted content of subtype blog', { type: 'posted-content', subtype: 'blog' }],
    ['posted content depositing no subtype', { type: 'posted-content' }],
    ['a record of another type carrying subtype preprint', { type: 'report', subtype: 'preprint' }],
  ])('never asks for %s, and returns no publishedVersions', async (_label, fields) => {
    mockGetWork.mockResolvedValue(makeRawWork(fields));

    const { structured, lines } = await run({ doi: '10.1038/nature12373' });

    expect(mockPublishedVersions).not.toHaveBeenCalled();
    expect(structured).not.toHaveProperty('publishedVersions');
    expect(lines.some((line) => line.includes('Published versions'))).toBe(false);
  });

  it('keeps one notice — update text, lookup text, limit clamp, paging — in that order', async () => {
    mockGetWork.mockResolvedValue(
      makePreprint({
        author: makeAuthors(12_000),
        'updated-by': [{ DOI: '10.1101/withdrawn', type: 'withdrawal', source: 'publisher' }],
      }),
    );
    mockPublishedVersions.mockResolvedValue({ kind: 'failed' });

    const { structured } = await run({ limit: 10_001 });

    expect(structured.notice).toBe(
      [
        'Crossref records updates to this work: withdrawal (publisher). updatedBy names each notice DOI; call crossref_get_work with one to read it.',
        FAILED,
        'limit 10001 is above the per-call cap of 10000, so 10000 was applied.',
        'Showing authors 1–10000 of 12000.',
        'Call again with offset=10000 for the next page.',
      ].join(' '),
    );
    expect(structured).toMatchObject({ truncated: true, nextOffset: 10_000 });
  });

  it('puts the over-cap lookup text after the update text and before the clamp', async () => {
    mockGetWork.mockResolvedValue(
      makePreprint({
        'updated-by': [{ DOI: '10.1101/v2', type: 'new_version', source: 'publisher' }],
      }),
    );
    mockPublishedVersions.mockResolvedValue({
      kind: 'found',
      total: 11,
      works: Array.from({ length: 10 }, (_, i) => ({ DOI: `10.1000/a.${i}` })),
    });

    const { structured } = await run({ limit: 10_001 });

    expect(structured.notice).toBe(
      `Crossref records updates to this work: new_version (publisher). updatedBy names each notice DOI; call crossref_get_work with one to read it. 11 works name this preprint in has-preprint; publishedVersions holds the first 10. crossref_search_works with filter ${FILTER} lists every one. limit 10001 is above the per-call cap of 10000, so 10000 was applied.`,
    );
  });

  it('lists a work relations also names, deduplicating neither list', async () => {
    mockGetWork.mockResolvedValue(
      makePreprint({
        relation: {
          'is-preprint-of': [{ id: ARTICLE.DOI, 'id-type': 'doi', 'asserted-by': 'subject' }],
        },
      }),
    );
    mockPublishedVersions.mockResolvedValue({ kind: 'found', total: 1, works: [ARTICLE] });

    const { structured } = await run();

    expect(structured.relations).toEqual([
      { type: 'is-preprint-of', idType: 'doi', assertedBy: 'subject', ids: [ARTICLE.DOI] },
    ]);
    expect(structured.publishedVersions).toEqual([expect.objectContaining({ doi: ARTICLE.DOI })]);
  });

  it('omits a blank title of a published version, on both surfaces', async () => {
    mockGetWork.mockResolvedValue(makePreprint());
    mockPublishedVersions.mockResolvedValue({
      kind: 'found',
      total: 1,
      works: [{ DOI: '10.1000/b', type: 'journal-article', title: [''] }],
    });

    const { result, structured } = await run();

    expect(structured.publishedVersions).toEqual([{ doi: '10.1000/b', type: 'journal-article' }]);
    expect(result.content.map(blockText).join('\n').split('\n')).toContain(
      '- 10.1000/b (journal-article)',
    );
  });

  it('returns every title of a published version, each further one under its row', async () => {
    mockGetWork.mockResolvedValue(makePreprint());
    mockPublishedVersions.mockResolvedValue({
      kind: 'found',
      total: 3,
      works: [
        { DOI: '10.1590/a', type: 'journal-article', title: ['Vírus', '<i>*Virus*</i>', 'فيروس'] },
        { DOI: '10.1590/b', title: ['', 'Second'] },
        { DOI: '10.1590/c', title: ['Once', ' Once '] },
      ],
    });

    const { structured, lines } = await run();

    expect(structured.publishedVersions).toEqual([
      {
        doi: '10.1590/a',
        type: 'journal-article',
        title: 'Vírus',
        titles: ['Vírus', '*Virus*', 'فيروس'],
      },
      { doi: '10.1590/b', title: 'Second' },
      { doi: '10.1590/c', title: 'Once' },
    ]);
    const label = lines.indexOf('**Published versions:**');
    expect(lines.slice(label + 1, label + 7)).toEqual([
      '- 10.1590/a (journal-article) — Vírus',
      '  Other title: \\*Virus\\*',
      '  Other title: فيروس',
      '- 10.1590/b — Second',
      '- 10.1590/c — Once',
      '',
    ]);
  });

  it('removes markup from a title as work titles are, and escapes what is left on content[]', async () => {
    mockGetWork.mockResolvedValue(makePreprint());
    mockPublishedVersions.mockResolvedValue({
      kind: 'found',
      total: 1,
      works: [
        {
          DOI: '10.1000/b',
          type: 'journal-article',
          title: ['<i>In vivo</i> mapping of *starred* &amp; [bracketed] sites'],
        },
      ],
    });

    const { result, structured } = await run();
    const title = 'In vivo mapping of *starred* & [bracketed] sites';

    expect(structured.publishedVersions).toEqual([
      { doi: '10.1000/b', type: 'journal-article', title },
    ]);
    expect(renderedText(result.content.map(blockText).join('\n')).split('\n')).toContain(
      `10.1000/b (journal-article) — ${title}`,
    );
  });

  it('fails the call when the service fails it, and returns no record', async () => {
    mockGetWork.mockResolvedValue(makePreprint());
    mockPublishedVersions.mockRejectedValue(
      requestCancelled('Crossref published-version lookup cancelled by caller.'),
    );

    const result = await runToolContract(getWorkTool, { doi: PREPRINT });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
  });

  it('ORs raw.DOI and mixed-case caller spelling in one lookup for a preprint (#123)', async () => {
    const rawDoi = '10.1590/scielopreprints.4151';
    const callerDoi = '10.1590/SciELOPreprints.4151';
    mockGetWork.mockResolvedValue(makePreprint({ DOI: rawDoi }));
    mockPublishedVersions.mockResolvedValue({
      kind: 'found',
      total: 1,
      works: [{ DOI: '10.46471/gigabyte.62', type: 'journal-article', title: ['Published'] }],
    });

    const { structured } = await run({ doi: `https://doi.org/${callerDoi}` });

    expect(mockPublishedVersions).toHaveBeenCalledTimes(1);
    expect(mockPublishedVersions.mock.calls[0]?.[0]).toEqual([rawDoi, callerDoi]);
    expect(structured.publishedVersions).toEqual([
      { doi: '10.46471/gigabyte.62', type: 'journal-article', title: 'Published' },
    ]);
    expect(structured).not.toHaveProperty('notice');
  });

  it('sends only raw.DOI when the preprint was reached via an alias (#123 + #128)', async () => {
    const rawDoi = '10.1590/scielopreprints.4151';
    const aliasDoi = '10.1590/OLD-ALIAS.4151';
    mockGetWork.mockResolvedValue(makePreprint({ DOI: rawDoi, aliases: [aliasDoi.toLowerCase()] }));
    mockPublishedVersions.mockResolvedValue({
      kind: 'found',
      total: 1,
      works: [{ DOI: '10.46471/gigabyte.62', type: 'journal-article', title: ['Published'] }],
    });

    const { structured } = await run({ doi: aliasDoi });

    expect(mockPublishedVersions.mock.calls[0]?.[0]).toEqual([rawDoi]);
    expect(structured.notice).toBe(
      `Crossref has aliased ${aliasDoi} to ${rawDoi}; this is that DOI's record.`,
    );
  });

  it('names both searched spellings in failed and over-cap lookup notices (#123)', async () => {
    const rawDoi = '10.1590/scielopreprints.4151';
    const callerDoi = '10.1590/SciELOPreprints.4151';
    const expectedFilter = JSON.stringify({
      'relation.type': 'has-preprint',
      'relation.object': `${rawDoi},relation.object:${callerDoi}`,
    });
    mockGetWork.mockResolvedValue(makePreprint({ DOI: rawDoi }));

    mockPublishedVersions.mockResolvedValueOnce({ kind: 'failed' });
    const failed = await run({ doi: callerDoi });
    expect(failed.structured.notice).toContain(expectedFilter);

    const works = Array.from({ length: 10 }, (_, i) => ({ DOI: `10.1000/a.${i}` }));
    mockPublishedVersions.mockResolvedValueOnce({ kind: 'found', total: 12, works });
    const capped = await run({ doi: callerDoi });
    expect(capped.structured.notice).toContain(expectedFilter);
  });
});

describe('getWorkTool trailing punctuation retry (#127)', () => {
  it('retries a 404 without trailing sentence punctuation and emits a notice on both surfaces', async () => {
    const stripped = '10.1038/S41586-020-2649-2';
    mockGetWork
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(
        makeRawWork({ DOI: '10.1038/s41586-020-2649-2', title: ['Array programming with NumPy'] }),
      );

    const result = await runToolContract(getWorkTool, {
      doi: `https://doi.org/${stripped}.`,
    });
    expect(result.isError).toBeFalsy();
    expect(mockGetWork).toHaveBeenCalledTimes(2);
    expect(mockGetWork.mock.calls[0]?.[0]).toBe(`${stripped}.`);
    expect(mockGetWork.mock.calls[1]?.[0]).toBe(stripped);
    expect(mockLookup).not.toHaveBeenCalled();

    const expectedNotice = `No Crossref record was found for ${stripped}.; it was found as ${stripped}.`;
    expect(result.structuredContent).toMatchObject({
      doi: '10.1038/s41586-020-2649-2',
      notice: expectedNotice,
    });
    expect(result.content.map(blockText).join('\n')).toContain(expectedNotice);
  });

  it('strips unbalanced trailing delimiter runs like ). while keeping internal balanced parens', async () => {
    const stripped = '10.1016/S0140-6736(20)31180-6';
    mockGetWork
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(makeRawWork({ DOI: stripped.toLowerCase() }));

    const result = await runToolContract(getWorkTool, { doi: `${stripped}).` });
    expect(result.isError).toBeFalsy();
    expect(mockGetWork).toHaveBeenCalledTimes(2);
    expect(mockGetWork.mock.calls[1]?.[0]).toBe(stripped);
    expect((result.structuredContent as { notice?: string }).notice).toBe(
      `No Crossref record was found for ${stripped}).; it was found as ${stripped}.`,
    );
  });

  it('returns on first attempt with no retry or notice when a DOI ending in . or balanced ) is registered', async () => {
    const balanced = '10.1000/foo(bar)';
    mockGetWork.mockResolvedValueOnce(makeRawWork({ DOI: balanced }));
    const res1 = await runToolContract(getWorkTool, { doi: balanced });
    expect(mockGetWork).toHaveBeenCalledTimes(1);
    expect(res1.structuredContent).not.toHaveProperty('notice');

    mockGetWork.mockReset();
    mockGetWork.mockResolvedValueOnce(null);
    const res2 = await runToolContract(getWorkTool, { doi: balanced });
    expect(res2.isError).toBe(true);
    expect(mockGetWork).toHaveBeenCalledTimes(1);
    expect(mockLookup).toHaveBeenCalledWith(balanced, expect.anything(), CALL_SCOPE);
  });

  it('skips both retry and stripped doiRA lookup when stripping leaves an empty suffix (10.1038/.)', async () => {
    mockGetWork.mockResolvedValue(null);
    mockLookup.mockResolvedValue({ kind: 'unregistered' });

    const result = await runToolContract(getWorkTool, { doi: '10.1038/.' });

    expect(result.isError).toBe(true);
    expect(mockGetWork).toHaveBeenCalledTimes(1);
    expect(mockGetWork).toHaveBeenCalledWith('10.1038/.', expect.anything(), CALL_SCOPE);
    expect(mockLookup).toHaveBeenCalledTimes(1);
    expect(mockLookup).toHaveBeenCalledWith('10.1038/.', expect.anything(), CALL_SCOPE);
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'doi_not_found', doi: '10.1038/.' } },
    });
  });

  it('never retries on non-404 service errors', async () => {
    mockGetWork.mockRejectedValueOnce(new Error('upstream 503'));

    const result = await runToolContract(getWorkTool, { doi: '10.1038/s41586-020-2649-2.' });

    expect(result.isError).toBe(true);
    expect(mockGetWork).toHaveBeenCalledTimes(1);
    expect(mockLookup).not.toHaveBeenCalled();
  });

  it('on double miss, queries getDoiRegistration with the stripped DOI and names it when registered with DataCite', async () => {
    const raw = '10.5281/zenodo.3242074.';
    const stripped = '10.5281/zenodo.3242074';
    mockGetWork.mockResolvedValue(null);
    mockLookup.mockResolvedValue({
      kind: 'registered',
      agency: 'DataCite',
      citation: { title: 'Simple requirements.txt based example for repo2docker' },
    });

    const result = await runToolContract(getWorkTool, { doi: raw });

    expect(result.isError).toBe(true);
    expect(mockGetWork).toHaveBeenCalledTimes(2);
    expect(mockLookup).toHaveBeenCalledWith(stripped, expect.anything(), CALL_SCOPE);
    const { error } = result.structuredContent as {
      error: { message: string; data: Record<string, unknown> };
    };
    expect(error.data).toMatchObject({
      reason: 'doi_not_found',
      doi: raw,
      registrationAgency: 'DataCite',
      citation: { title: 'Simple requirements.txt based example for repo2docker' },
    });
    expect(error.message).toBe(
      `No Crossref record for DOI: ${raw} — ${stripped} is registered with DataCite, not Crossref. DataCite's citation: title "Simple requirements.txt based example for repo2docker".`,
    );
    expect(result.content.map(blockText).join('\n')).toContain(error.message);
  });

  it('passes post-strip resolvedDoi into #123 preprint lookup', async () => {
    const rawDoi = '10.1590/scielopreprints.4151';
    const callerDoi = '10.1590/SciELOPreprints.4151';
    mockGetWork.mockResolvedValueOnce(null).mockResolvedValueOnce(
      makeRawWork({
        DOI: rawDoi,
        type: 'posted-content',
        subtype: 'preprint',
        'container-title': undefined,
      }),
    );
    mockPublishedVersions.mockResolvedValue({
      kind: 'found',
      total: 1,
      works: [{ DOI: '10.46471/gigabyte.62', type: 'journal-article', title: ['Published'] }],
    });

    const result = await runToolContract(getWorkTool, { doi: `${callerDoi}.` });

    expect(result.isError).toBeFalsy();
    expect(mockPublishedVersions).toHaveBeenCalledWith(
      [rawDoi, callerDoi],
      expect.anything(),
      CALL_SCOPE,
    );
    expect((result.structuredContent as { notice?: string }).notice).toBe(
      `No Crossref record was found for ${callerDoi}.; it was found as ${callerDoi}.`,
    );
  });
});

describe('getWorkTool DOI aliases (#128)', () => {
  it('relays aliases as deposited (preserving duplicates and SICI angle brackets raw) right after DOI', async () => {
    const aliases = [
      '10.1016/j.rpd.2017.11.006',
      '10.1016/j.rpd.2017.11.006',
      '10.1892/0891-6640(2000)014<0418:eibraf>2.3.co;2',
    ];
    mockGetWork.mockResolvedValue(makeRawWork({ DOI: '10.3102/01623737004002141', aliases }));

    const result = await runToolContract(getWorkTool, { doi: '10.3102/01623737004002141' });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      doi: '10.3102/01623737004002141',
      aliases,
    });
    expect(result.structuredContent).not.toHaveProperty('notice');
    const lines = result.content.map(blockText).join('\n').split('\n');
    const doiIdx = lines.findIndex((line) => line.startsWith('**DOI:** '));
    expect(doiIdx).toBeGreaterThan(-1);
    expect(lines[doiIdx + 1]).toBe(`**Aliases:** ${aliases.join(', ')}`);
  });

  it('omits aliases when absent or empty', async () => {
    for (const aliases of [undefined, []]) {
      mockGetWork.mockResolvedValueOnce(makeRawWork({ aliases }));
      const result = await runToolContract(getWorkTool, { doi: '10.1038/nature12373' });
      expect(result.structuredContent).not.toHaveProperty('aliases');
      expect(result.content.map(blockText).join('\n')).not.toContain('**Aliases:**');
    }
  });

  it('emits an alias notice when resolvedDoi differs case-insensitively from raw.DOI', async () => {
    mockGetWork.mockResolvedValue(
      makeRawWork({ DOI: '10.3102/01623737004002141', aliases: ['10.2307/1164009'] }),
    );

    const result = await runToolContract(getWorkTool, {
      doi: 'https://doi.org/10.2307/1164009',
    });

    const expected =
      "Crossref has aliased 10.2307/1164009 to 10.3102/01623737004002141; this is that DOI's record.";
    expect(result.structuredContent).toMatchObject({
      doi: '10.3102/01623737004002141',
      aliases: ['10.2307/1164009'],
      notice: expected,
    });
    expect(result.content.map(blockText).join('\n')).toContain(expected);
  });

  it('emits no alias notice for case-only differences', async () => {
    mockGetWork.mockResolvedValue(makeRawWork({ DOI: '10.1038/nature12373' }));

    const result = await runToolContract(getWorkTool, { doi: '10.1038/NATURE12373' });

    expect(result.structuredContent).not.toHaveProperty('notice');
  });

  it('composes retry and alias notices in order for a dotted alias (10.2307/1164009.)', async () => {
    mockGetWork
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(
        makeRawWork({ DOI: '10.3102/01623737004002141', aliases: ['10.2307/1164009'] }),
      );

    const result = await runToolContract(getWorkTool, { doi: '10.2307/1164009.' });

    const expected =
      "No Crossref record was found for 10.2307/1164009.; it was found as 10.2307/1164009. Crossref has aliased 10.2307/1164009 to 10.3102/01623737004002141; this is that DOI's record.";
    expect(result.structuredContent).toMatchObject({
      doi: '10.3102/01623737004002141',
      aliases: ['10.2307/1164009'],
      notice: expected,
    });
    expect(result.content.map(blockText).join('\n')).toContain(expected);
  });
});
