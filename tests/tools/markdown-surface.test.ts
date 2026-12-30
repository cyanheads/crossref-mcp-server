/**
 * @fileoverview `structuredContent` and `content[]` are two surfaces over the same values, and
 * a reader of the second must not lose what a reader of the first keeps. The escape that keeps
 * them in agreement is one rule at one boundary, so this file drives it over all eight tools at
 * once: a tool that renders a deposited value without it fails here rather than in a client.
 * @module tests/tools/markdown-surface.test
 */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { Parser } from 'commonmark';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { blockText, renderedText } from '../helpers/content.js';
import { openCall } from '../helpers/mock-service.js';

vi.mock('@/services/crossref/crossref-service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/crossref/crossref-service.js')>();
  return { ...actual, getCrossrefService: vi.fn() };
});

import { formatCitationsTool } from '@/mcp-server/tools/definitions/format-citations.tool.js';
import { getMemberTool } from '@/mcp-server/tools/definitions/get-member.tool.js';
import { getPrefixTool } from '@/mcp-server/tools/definitions/get-prefix.tool.js';
import { getReferencesTool } from '@/mcp-server/tools/definitions/get-references.tool.js';
import { getWorkTool } from '@/mcp-server/tools/definitions/get-work.tool.js';
import { searchFundersTool } from '@/mcp-server/tools/definitions/search-funders.tool.js';
import { searchJournalsTool } from '@/mcp-server/tools/definitions/search-journals.tool.js';
import { searchWorksTool } from '@/mcp-server/tools/definitions/search-works.tool.js';
import type { CitationBatch, CitationItemResult } from '@/services/crossref/citation-batch.js';
import { getCrossrefService } from '@/services/crossref/crossref-service.js';

/**
 * One probe, deposited the way a publisher deposits each of its parts, chosen so that both
 * normalization passes hand back the identical string: a lone escaped opener survives as literal
 * text on both, a doubly-escaped name the entity table lacks survives spelled as a reference, and
 * an asterisk is prose. It leads with an ordered-list marker, which is inert everywhere but
 * column zero — the one placement where a renderer consumes it rather than showing it.
 */
const DEPOSITED = '19. Wafers &lt;p&gt; at &amp;Eng; *starred*';
/** What both surfaces are about: the value normalization produced. */
const NORMALIZED = '19. Wafers <p> at &Eng; *starred*';
/** The same value, with every character a renderer would take for markup made inert. */
const ESCAPED = '19. Wafers \\<p> at \\&Eng; \\*starred\\*';
/**
 * The same again for a value that begins its line. A tool that renders one at column zero
 * through the inline escape alone emits a line starting with `ESCAPED` instead — which is what
 * the guard below fails on, whichever tool grows that line.
 */
const ESCAPED_AT_LINE_START = '19\\. Wafers \\<p> at \\&Eng; \\*starred\\*';

const service = {
  getWork: vi.fn(),
  getMember: vi.fn(),
  getPrefix: vi.fn(),
  searchWorks: vi.fn(),
  searchJournals: vi.fn(),
  searchFunders: vi.fn(),
  getJournalWorks: vi.fn(),
  getFunderWorks: vi.fn(),
  formatCitations: vi.fn(),
};

beforeEach(() => {
  for (const fn of Object.values(service)) fn.mockReset();
  vi.mocked(getCrossrefService).mockReturnValue({ ...service, openCall } as unknown as ReturnType<
    typeof getCrossrefService
  >);
});

/**
 * A work record with the probe in every free-text field a tool projects out of one — twice in a
 * list a tool renders past its first entry. A field relayed as deposited — an award number, an
 * edition, a license's or a link's content version — carries the normalized form instead, since no pass
 * runs on it to produce one.
 */
function probeWork() {
  return {
    DOI: '10.1000/probe',
    type: 'journal-article',
    title: [DEPOSITED, `${DEPOSITED} translated`],
    subtitle: [DEPOSITED, `${DEPOSITED} translated`],
    'original-title': [`${DEPOSITED} original`],
    'container-title': [DEPOSITED, DEPOSITED],
    'edition-number': NORMALIZED,
    publisher: DEPOSITED,
    'publisher-location': DEPOSITED,
    abstract: DEPOSITED,
    published: { 'date-parts': [[2024, 1, 1]] },
    event: { name: DEPOSITED, acronym: DEPOSITED, location: DEPOSITED },
    subtype: DEPOSITED,
    'group-title': DEPOSITED,
    institution: [
      { name: DEPOSITED, place: [DEPOSITED], department: [DEPOSITED], acronym: [DEPOSITED] },
      { name: DEPOSITED },
    ],
    degree: [DEPOSITED, DEPOSITED],
    author: [{ given: DEPOSITED, family: DEPOSITED, affiliation: [{ name: DEPOSITED }] }],
    editor: [{ given: DEPOSITED, family: DEPOSITED, affiliation: [{ name: DEPOSITED }] }],
    translator: [{ given: DEPOSITED, family: DEPOSITED, affiliation: [{ name: DEPOSITED }] }],
    contributor: [
      {
        given: DEPOSITED,
        family: DEPOSITED,
        affiliation: [{ name: DEPOSITED }],
        role: [{ role: NORMALIZED }],
      },
    ],
    funder: [{ name: DEPOSITED, award: [NORMALIZED] }],
    license: [{ URL: 'https://example.com/license', 'content-version': NORMALIZED }],
    link: [
      {
        URL: 'https://example.com/full.pdf',
        'content-type': 'application/pdf',
        'content-version': NORMALIZED,
      },
    ],
    reference: [
      {
        key: 'ref1',
        unstructured: DEPOSITED,
        author: DEPOSITED,
        'journal-title': DEPOSITED,
        'article-title': DEPOSITED,
        'volume-title': DEPOSITED,
        'series-title': DEPOSITED,
      },
    ],
  };
}

const worksPage = { totalResults: 1, items: [probeWork()] };

/** The `CallToolResult` every surface's `run()` resolves to — both wire surfaces in one object. */
type ToolRunResult = Awaited<ReturnType<typeof runToolContract>>;

/**
 * Every tool, with whatever upstream shape it reads, and the input that makes it render its
 * free-text fields. The journal and funder searches resolve a single record by identifier so
 * the works list is reachable without tripping the ambiguity guard.
 */
const SURFACES: Array<{ name: string; arrange: () => void; run: () => Promise<ToolRunResult> }> = [
  {
    name: 'crossref_get_work',
    arrange: () => service.getWork.mockResolvedValue(probeWork()),
    run: () => runToolContract(getWorkTool, { doi: '10.1000/probe' }),
  },
  {
    name: 'crossref_get_references',
    arrange: () => service.getWork.mockResolvedValue(probeWork()),
    run: () => runToolContract(getReferencesTool, { doi: '10.1000/probe' }),
  },
  {
    name: 'crossref_search_works',
    arrange: () => service.searchWorks.mockResolvedValue(worksPage),
    run: () => runToolContract(searchWorksTool, { query: 'probe' }),
  },
  {
    name: 'crossref_search_works with authorDetails',
    arrange: () => service.searchWorks.mockResolvedValue(worksPage),
    run: () => runToolContract(searchWorksTool, { query: 'probe', authorDetails: true }),
  },
  {
    name: 'crossref_search_works selecting funder, license, and link',
    arrange: () => service.searchWorks.mockResolvedValue(worksPage),
    run: () =>
      runToolContract(searchWorksTool, {
        query: 'probe',
        fields: ['title', 'funder', 'license', 'link'],
      }),
  },
  {
    name: 'crossref_search_journals',
    arrange: () => {
      service.searchJournals.mockResolvedValue({
        totalResults: 1,
        items: [
          {
            title: DEPOSITED,
            ISSN: ['1234-5678'],
            publisher: DEPOSITED,
            counts: { 'total-dois': 7 },
          },
        ],
      });
      service.getJournalWorks.mockResolvedValue(worksPage);
    },
    run: () => runToolContract(searchJournalsTool, { issn: '1234-5678', include_works: true }),
  },
  {
    name: 'crossref_search_funders',
    arrange: () => {
      service.searchFunders.mockResolvedValue({
        totalResults: 1,
        items: [
          {
            id: '100000001',
            name: DEPOSITED,
            'alt-names': [DEPOSITED],
            location: DEPOSITED,
            uri: 'http://dx.doi.org/10.13039/100000001',
            'work-count': 3,
          },
        ],
      });
      service.getFunderWorks.mockResolvedValue(worksPage);
    },
    run: () => runToolContract(searchFundersTool, { funder_doi: '100000001', include_works: true }),
  },
  {
    name: 'crossref_get_member',
    arrange: () =>
      service.getMember.mockResolvedValue({
        id: 297,
        'primary-name': DEPOSITED,
        names: [DEPOSITED, `${DEPOSITED} Press`],
        location: DEPOSITED,
        prefixes: ['10.1000'],
      }),
    run: () => runToolContract(getMemberTool, { member_id: 297 }),
  },
  {
    name: 'crossref_get_prefix',
    arrange: () =>
      service.getPrefix.mockResolvedValue({
        prefix: 'http://id.crossref.org/prefix/10.1000',
        name: DEPOSITED,
        member: 'http://id.crossref.org/member/297',
      }),
    run: () => runToolContract(getPrefixTool, { prefix: '10.1000' }),
  },
];

describe('the Markdown surface of every tool', () => {
  /**
   * The structured surface carries the deposit as normalization produced it, and the Markdown
   * surface carries the same characters made inert. A single field rendered without the escape
   * puts the raw form back into `content[]` and fails the second assertion.
   */
  for (const surface of SURFACES) {
    it(`${surface.name} escapes every deposited value it renders`, async () => {
      surface.arrange();
      const result = await surface.run();
      const text = result.content.map(blockText).join('\n');

      expect(JSON.stringify(result.structuredContent)).toContain(NORMALIZED);
      expect(text).toContain(ESCAPED);
      expect(text).not.toContain(NORMALIZED);
    });
  }

  /**
   * A deposited value placed at column zero is read as a block construct, and the renderer eats
   * the marker that opened it — a heading, a quote, or a list item where the deposit held a
   * hyphen or the number of a century. Only one line on the whole surface places one there
   * today; this is what fails when the next one is written with the inline escape alone.
   */
  it('never puts a deposited value at column zero without the block escape', async () => {
    for (const surface of SURFACES) {
      surface.arrange();
      const result = await surface.run();
      const lines = result.content.flatMap((block) => blockText(block).split('\n'));
      expect(
        lines.filter((line) => line.startsWith(ESCAPED)),
        surface.name,
      ).toEqual([]);
    }
  });

  /** The one line that does place one there renders it with the marker made inert. */
  it('escapes the block marker on the abstract crossref_get_work renders at column zero', async () => {
    service.getWork.mockResolvedValue(probeWork());
    const result = await runToolContract(getWorkTool, { doi: '10.1000/probe' });
    const lines = result.content.flatMap((block) => blockText(block).split('\n'));

    expect(lines).toContain(ESCAPED_AT_LINE_START);
  });

  /**
   * Everyone but the authors is rendered in a section of their own, through the same line an
   * author is — the probe above fails if any of them skips the escape, and this pins that each
   * line is the one under its own label rather than the author line counted again.
   */
  it.each([
    ['editors', '**Editors:**', ''],
    ['translators', '**Translators:**', ''],
    ['contributors', '**Contributors:**', ` [roles: ${ESCAPED}]`],
  ])('escapes the %s crossref_get_work renders, under their label', async (field, label, roles) => {
    service.getWork.mockResolvedValue(probeWork());
    const result = await runToolContract(getWorkTool, { doi: '10.1000/probe' });
    const lines = result.content.flatMap((block) => blockText(block).split('\n'));
    const at = lines.indexOf(label);

    expect(result.structuredContent).toMatchObject({
      [field]: [{ given: NORMALIZED, family: NORMALIZED, affiliation: [{ name: NORMALIZED }] }],
    });
    expect(at).toBeGreaterThan(-1);
    expect(lines[at + 1]).toBe(`- ${ESCAPED} ${ESCAPED}${roles} — ${ESCAPED}`);
  });

  /** Each deposited string on a line of its own, read back from the line that names it. */
  it('escapes the original title, edition, and publisher location crossref_get_work renders', async () => {
    service.getWork.mockResolvedValue(probeWork());
    const result = await runToolContract(getWorkTool, { doi: '10.1000/probe' });
    const lines = result.content.flatMap((block) => blockText(block).split('\n'));

    expect(result.structuredContent).toMatchObject({
      originalTitle: `${NORMALIZED} original`,
      editionNumber: NORMALIZED,
      publisherLocation: NORMALIZED,
    });
    expect(lines).toContain(`**Original title:** ${ESCAPED} original`);
    expect(lines).toContain(`**Edition:** ${ESCAPED}`);
    expect(lines).toContain(`**Publisher location:** ${ESCAPED}`);
  });

  /** A title past the first renders on every tool that returns a work's title. */
  it('escapes every further title and subtitle', async () => {
    const further = [NORMALIZED, `${NORMALIZED} translated`];
    const surfaces: Record<string, { structured: unknown; lines: string[] }> = {
      crossref_get_work: {
        structured: { titles: further, subtitles: further },
        lines: [
          `**Other title:** ${ESCAPED} translated`,
          `**Other subtitle:** ${ESCAPED} translated`,
        ],
      },
      crossref_search_works: {
        structured: { works: [{ titles: further, subtitles: further }] },
        lines: [
          `**Other title:** ${ESCAPED} translated`,
          `**Other subtitle:** ${ESCAPED} translated`,
        ],
      },
      crossref_search_journals: {
        structured: { recentWorks: [{ titles: further }] },
        lines: [`  Other title: ${ESCAPED} translated`],
      },
      crossref_search_funders: {
        structured: { fundedWorks: [{ titles: further }] },
        lines: [`  Other title: ${ESCAPED} translated`],
      },
    };
    for (const [name, expected] of Object.entries(surfaces)) {
      const surface = SURFACES.find((s) => s.name === name);
      surface?.arrange();
      const result = await surface?.run();
      const text = result?.content.map(blockText).join('\n') ?? '';

      expect(result?.structuredContent, name).toMatchObject(expected.structured as object);
      expect(
        text.split('\n').filter((line) => line.includes('Other ')),
        name,
      ).toEqual(expected.lines);
      expect(renderedText(text), name).toContain(`title: ${NORMALIZED} translated\n`);
    }
  });

  /** The same titles, and the people, where a search row renders them on lines of its own. */
  it('escapes the subtitle, original title, editors, and contributors crossref_search_works renders', async () => {
    service.searchWorks.mockResolvedValue(worksPage);
    const result = await runToolContract(searchWorksTool, { query: 'probe' });
    const lines = result.content.flatMap((block) => blockText(block).split('\n'));

    expect(result.structuredContent).toMatchObject({
      works: [
        {
          subtitle: NORMALIZED,
          originalTitle: `${NORMALIZED} original`,
          editors: [{ given: NORMALIZED, family: NORMALIZED }],
        },
      ],
    });
    expect(lines).toContain(`*${ESCAPED}*`);
    expect(lines).toContain(`**Original title:** ${ESCAPED} original`);
    expect(lines).toContain(`**Editors:** ${ESCAPED} ${ESCAPED}`);
    expect(lines).toContain(`**Contributors:** ${ESCAPED} ${ESCAPED} (${ESCAPED})`);
    expect(renderedText(lines.join('\n')).split('\n')).toContain(NORMALIZED);
  });

  /**
   * A citation locator is relayed as deposited — not normalized, since it is a number a reader
   * copies — but it is still a string the publisher typed, and both work tools render it on the
   * same line through the same escape.
   */
  it('escapes a deposited locator on both work tools', async () => {
    const record = { ...probeWork(), volume: '12', issue: '3 *Suppl*', page: '<i>e1</i>' };
    service.getWork.mockResolvedValue(record);
    service.searchWorks.mockResolvedValue({ ...worksPage, items: [record] });

    const results = {
      crossref_get_work: await runToolContract(getWorkTool, { doi: '10.1000/probe' }),
      crossref_search_works: await runToolContract(searchWorksTool, { query: 'probe' }),
    };
    expect(results.crossref_get_work.structuredContent).toMatchObject({
      volume: '12',
      issue: '3 *Suppl*',
      page: '<i>e1</i>',
    });
    expect(results.crossref_search_works.structuredContent).toMatchObject({
      works: [{ volume: '12', issue: '3 *Suppl*', page: '<i>e1</i>' }],
    });
    for (const [name, result] of Object.entries(results)) {
      expect(result.content.map(blockText).join('\n'), name).toContain(
        '**Volume:** 12 | **Issue:** 3 \\*Suppl\\* | **Pages:** \\<i>e1\\</i>',
      );
    }
  });

  /**
   * An award number and a license content version are relayed as deposited, unnormalized, and
   * both are strings a publisher typed: `10.1103/physrevlett.128.081804` deposits the award
   * `2016R1\-D1A1B\-01010135`, which a CommonMark reader shows without its backslashes unless they
   * are escaped. Whatever `structuredContent` carries, a reader of `content[]` reads back — on
   * both work tools, which render funders and licenses through the same lines.
   */
  it('reads back every award number and license content version as deposited', async () => {
    const record = {
      DOI: '10.1103/physrevlett.128.081804',
      funder: [
        {
          name: 'National Research Foundation of Korea',
          DOI: '10.13039/501100003725',
          award: ['2016R1\\-D1A1B\\-01010135', 'H2020 *MSCA* [ERC]', 'GA\\', '<b>R01</b>'],
        },
      ],
      license: [{ URL: 'https://example.com/license', 'content-version': '*accepted*' }],
    };
    // Literals, not the deposited array: an expectation sharing it moves with it.
    const expected = {
      funders: [
        { award: ['2016R1\\-D1A1B\\-01010135', 'H2020 *MSCA* [ERC]', 'GA\\', '<b>R01</b>'] },
      ],
      licenses: [{ url: 'https://example.com/license', contentVersion: '*accepted*' }],
    };
    service.searchWorks.mockResolvedValue({ ...worksPage, items: [record] });
    service.getWork.mockResolvedValue(record);

    const results = {
      crossref_search_works: await runToolContract(searchWorksTool, {
        query: 'probe',
        fields: ['funder', 'license'],
      }),
      crossref_get_work: await runToolContract(getWorkTool, { doi: record.DOI }),
    };

    expect(results.crossref_search_works.structuredContent).toMatchObject({ works: [expected] });
    expect(results.crossref_get_work.structuredContent).toMatchObject(expected);
    for (const [name, result] of Object.entries(results)) {
      const read = renderedText(result.content.map(blockText).join('\n')).split('\n');
      expect(read, name).toContain(
        'National Research Foundation of Korea — 10.13039/501100003725 (2016R1\\-D1A1B\\-01010135, H2020 *MSCA* [ERC], GA\\, <b>R01</b>)',
      );
      expect(read, name).toContain('https://example.com/license [*accepted*]');
    }
  });

  /**
   * The other half of the contract: the escape adds backslashes and never anything else, so
   * the two surfaces still hold the same characters.
   */
  it('adds nothing to content[] but the escapes', async () => {
    for (const surface of SURFACES) {
      surface.arrange();
      const result = await surface.run();
      const text = result.content.map(blockText).join('\n');
      expect(text.replaceAll('\\', ''), surface.name).toContain(NORMALIZED);
    }
  });

  /**
   * A facet value is relayed as Crossref indexes it, unnormalized, and it opens its list item's
   * content, where a block marker is consumed — an affiliation deposited as `-` is a real value —
   * so it takes the line-start escape, and a CommonMark reader reads back what
   * `structuredContent` carries, as one flat list. `[unlisted]`, an affiliation value Crossref
   * indexes, is followed on its line by `: <count>`, which together read as a link reference
   * definition: the item renders empty unless its bracket is escaped.
   */
  it('escapes every facet value crossref_search_works renders, block markers included', async () => {
    const raw = [NORMALIZED, '-', '# Heading', '> quoted', '1.', 'A&amp;B', '[unlisted]'];
    const values = raw.map((value, i) => ({ value, count: raw.length - i }));
    service.searchWorks.mockResolvedValue({
      totalResults: 9,
      items: [],
      facets: [{ name: 'affiliation', values }],
    });

    const result = await runToolContract(searchWorksTool, {
      query: 'probe',
      rows: 0,
      facets: { affiliation: '*' },
    });

    expect(result.structuredContent).toMatchObject({ facets: [{ name: 'affiliation', values }] });
    const markdown = blockText(result.content[0]);
    expect(markdown.split('\n')).toContain(`- ${ESCAPED_AT_LINE_START}: 7`);
    const read = renderedText(markdown).split('\n');
    for (const { value, count } of values) expect(read).toContain(`${value}: ${count}`);
    const kinds: string[] = [];
    const walker = new Parser().parse(markdown).walker();
    for (let step = walker.next(); step; step = walker.next()) {
      if (step.entering) kinds.push(step.node.type);
    }
    expect(kinds.filter((kind) => kind === 'item')).toHaveLength(raw.length);
    expect(kinds.filter((kind) => kind === 'list')).toHaveLength(1);
    expect(kinds).not.toContain('heading');
    expect(kinds).not.toContain('block_quote');
  });

  /**
   * Normalization never touches a facet value, so an affiliation indexed over several lines keeps
   * its line breaks, and each line after one begins a Markdown line of its own: a `- ` or `2. `
   * there opens a new item, a `# ` a heading, and a blank line ends the item. Each value has to
   * read back as one item, its lines intact, inside one list.
   */
  it('keeps a facet value that runs over several lines inside its one list item', async () => {
    const cases: Array<[value: string, read: string]> = [
      [
        'Department of Basic Medical Sciences, College of Medicine,\nQU Health, Qatar University, Doha\nQatar',
        'Department of Basic Medical Sciences, College of Medicine,\nQU Health, Qatar University, Doha\nQatar: 6',
      ],
      ['University of X\n- Department of Y', 'University of X\n- Department of Y: 5'],
      ['Hospital A\r\n2. Clinic B', 'Hospital A\n2. Clinic B: 4'],
      ['Institute\r# Lab', 'Institute\n# Lab: 3'],
      ['Centre\n\n> Annex', 'Centre\n> Annex: 2'],
      ['Faculty\n  - Unit', 'Faculty\n- Unit: 1'],
    ];
    const values = cases.map(([value], i) => ({ value, count: cases.length - i }));
    service.searchWorks.mockResolvedValue({
      totalResults: 9,
      items: [],
      facets: [{ name: 'affiliation', values }],
    });

    const result = await runToolContract(searchWorksTool, {
      query: 'probe',
      rows: 0,
      facets: { affiliation: '*' },
    });

    expect(result.structuredContent).toMatchObject({ facets: [{ name: 'affiliation', values }] });
    const markdown = blockText(result.content[0]);
    expect(markdown).toContain('- University of X\n  \\- Department of Y: 5');
    const read = renderedText(markdown);
    for (const [, expected] of cases) expect(read).toContain(`\n${expected}\n`);
    const kinds: string[] = [];
    const walker = new Parser().parse(markdown).walker();
    for (let step = walker.next(); step; step = walker.next()) {
      if (step.entering) kinds.push(step.node.type);
    }
    expect(kinds.filter((kind) => kind === 'item')).toHaveLength(cases.length);
    expect(kinds.filter((kind) => kind === 'list')).toHaveLength(1);
    expect(kinds).not.toContain('heading');
    expect(kinds).not.toContain('block_quote');
  });

  /**
   * A value ending in a backslash, on a label line another line follows: CommonMark reads the
   * backslash before the line break as a hard break and drops it.
   */
  it('keeps a trailing backslash on a label line another line follows', async () => {
    service.getWork.mockResolvedValue({ ...probeWork(), publisher: 'Foo\\' });
    const result = await runToolContract(getWorkTool, { doi: '10.1000/probe' });
    const lines = renderedText(result.content.map(blockText).join('\n')).split('\n');

    expect(result.structuredContent).toMatchObject({ publisher: 'Foo\\' });
    expect(lines).toContain('Publisher: Foo\\');
  });
});

/** What a CommonMark reader shows as the text of each heading in a Markdown document. */
function headingTexts(markdown: string): string[] {
  const walker = new Parser().parse(markdown).walker();
  const headings: string[] = [];
  let open: string | undefined;
  for (let step = walker.next(); step; step = walker.next()) {
    const { node, entering } = step;
    if (node.type === 'heading') {
      if (entering) open = '';
      else {
        headings.push(open ?? '');
        open = undefined;
      }
    } else if (open !== undefined && node.type === 'text') {
      open += node.literal ?? '';
    }
  }
  return headings;
}

/**
 * A run of `#` that ends a heading line after a space is the heading's closing sequence, which a
 * renderer drops. Each tool renders one deposited name as a heading, and each has to keep it.
 */
describe('the heading every tool renders from a deposited name', () => {
  const CLOSING = 'Programming in F #';

  const HEADINGS: Array<{
    name: string;
    field: string;
    arrange: () => void;
    run: () => Promise<ToolRunResult>;
  }> = [
    {
      name: 'crossref_get_work',
      field: 'title',
      arrange: () => service.getWork.mockResolvedValue({ ...probeWork(), title: [CLOSING] }),
      run: () => runToolContract(getWorkTool, { doi: '10.1000/probe' }),
    },
    {
      name: 'crossref_search_works',
      field: 'title',
      arrange: () =>
        service.searchWorks.mockResolvedValue({
          ...worksPage,
          items: [{ ...probeWork(), title: [CLOSING] }],
        }),
      run: () => runToolContract(searchWorksTool, { query: 'probe' }),
    },
    {
      name: 'crossref_get_member',
      field: 'primaryName',
      arrange: () => service.getMember.mockResolvedValue({ id: 297, 'primary-name': CLOSING }),
      run: () => runToolContract(getMemberTool, { member_id: 297 }),
    },
    {
      name: 'crossref_search_journals',
      field: 'title',
      arrange: () =>
        service.searchJournals.mockResolvedValue({
          totalResults: 1,
          items: [{ title: CLOSING, ISSN: ['1234-5678'] }],
        }),
      run: () => runToolContract(searchJournalsTool, { query: 'probe' }),
    },
    {
      name: 'crossref_search_funders',
      field: 'name',
      arrange: () =>
        service.searchFunders.mockResolvedValue({
          totalResults: 1,
          items: [{ id: '100000001', name: CLOSING }],
        }),
      run: () => runToolContract(searchFundersTool, { query: 'probe' }),
    },
  ];

  for (const heading of HEADINGS) {
    it(`${heading.name} keeps the trailing # of its ${heading.field} heading`, async () => {
      heading.arrange();
      const result = await heading.run();

      expect(JSON.stringify(result.structuredContent)).toContain(`"${heading.field}":"${CLOSING}"`);
      expect(headingTexts(result.content.map(blockText).join('\n'))).toContain(CLOSING);
    });
  }
});

/** Extract every fenced/indented `code_block` node's `{ info, literal }` from a CommonMark doc. */
function codeBlocks(markdown: string): Array<{ info: string; literal: string }> {
  const blocks: Array<{ info: string; literal: string }> = [];
  const walker = new Parser().parse(markdown).walker();
  for (let step = walker.next(); step; step = walker.next()) {
    if (step.entering && step.node.type === 'code_block') {
      blocks.push({ info: step.node.info ?? '', literal: step.node.literal ?? '' });
    }
  }
  return blocks;
}

/** A formatted batch whose update check found nothing. */
const batchOf = (results: CitationItemResult[]): CitationBatch => ({
  results,
  numbering: 'none',
  repeats: [],
  updateCheckFailed: false,
});

describe('crossref_format_citations Markdown parity', () => {
  it('round-trips bibtex citations inside dynamic-length backtick fences including triple and quad backticks', async () => {
    const bibtex =
      '@article{TEST_2024,\n  title={Code ```fence``` and ````quad```` with <p> &amp; *stars*},\n  note={trailing \\}\n}';
    service.formatCitations.mockResolvedValue(
      batchOf([{ doi: '10.1000/bib', status: 'ok', citation: bibtex, updates: [] }]),
    );

    const result = await runToolContract(formatCitationsTool, {
      dois: ['10.1000/bib'],
      format: 'bibtex',
    });

    expect(result.structuredContent).toEqual({
      format: 'bibtex',
      results: [{ doi: '10.1000/bib', status: 'ok', citation: bibtex }],
    });
    const markdown = result.content.map(blockText).join('\n');
    expect(markdown).toContain('`````bibtex\n');
    const blocks = codeBlocks(markdown);
    expect(blocks).toEqual([{ info: 'bibtex', literal: `${bibtex}\n` }]);
  });

  it('round-trips ris citations verbatim including trailing space on ER  -  and triple backticks', async () => {
    const ris = 'TY  - JOUR\nTI  - Embedded ```backticks``` title\nER  - ';
    service.formatCitations.mockResolvedValue(
      batchOf([{ doi: '10.1000/ris', status: 'ok', citation: ris, updates: [] }]),
    );

    const result = await runToolContract(formatCitationsTool, {
      dois: ['10.1000/ris'],
      format: 'ris',
    });

    expect(result.structuredContent).toEqual({
      format: 'ris',
      results: [{ doi: '10.1000/ris', status: 'ok', citation: ris }],
    });
    const markdown = result.content.map(blockText).join('\n');
    expect(markdown).toContain('````ris\n');
    const blocks = codeBlocks(markdown);
    expect(blocks).toEqual([{ info: 'ris', literal: `${ris}\n` }]);
  });

  it('escapes column-zero block openers and inline markup on text citations so CommonMark reads them back verbatim', async () => {
    const multiline =
      '1. Author, A. (2024). Wafers <p> at &Eng; *starred*.\n- Continuation line with [1]: ref and trailing\\';
    service.formatCitations.mockResolvedValue(
      batchOf([
        { doi: '10.1000/text1', status: 'ok', citation: NORMALIZED, updates: [] },
        { doi: '10.1000/text2', status: 'ok', citation: multiline, updates: [] },
      ]),
    );

    const result = await runToolContract(formatCitationsTool, {
      dois: ['10.1000/text1', '10.1000/text2'],
      format: 'text',
      style: 'nature',
    });

    const markdown = result.content.map(blockText).join('\n');
    expect(markdown).toContain(ESCAPED_AT_LINE_START);
    expect(markdown).not.toContain(NORMALIZED);

    const read = renderedText(markdown);
    expect(read).toContain(NORMALIZED);
    expect(read).toContain(multiline);

    // No citation line should have been turned into a CommonMark list or blockquote.
    const kinds: string[] = [];
    const walker = new Parser().parse(markdown).walker();
    for (let step = walker.next(); step; step = walker.next()) {
      if (step.entering) kinds.push(step.node.type);
    }
    expect(kinds).not.toContain('list');
    expect(kinds).not.toContain('block_quote');
  });

  it('prevents 4-space/tab indented lines after blank lines and trailing-space underlines from becoming code blocks, headings, or thematic breaks', async () => {
    const indented = 'Author, A. (2024).\n\n    Indented *italic* line\n\n\tTabbed *bold* line';
    const setextTrailing = 'Author, B. (2024).\n--- \n=== \n-- -';
    service.formatCitations.mockResolvedValue(
      batchOf([
        { doi: '10.1000/indent', status: 'ok', citation: indented, updates: [] },
        { doi: '10.1000/setext', status: 'ok', citation: setextTrailing, updates: [] },
      ]),
    );

    const result = await runToolContract(formatCitationsTool, {
      dois: ['10.1000/indent', '10.1000/setext'],
      format: 'text',
      style: 'apa',
    });

    const markdown = result.content.map(blockText).join('\n');
    expect(codeBlocks(markdown)).toEqual([]);

    const kinds: string[] = [];
    const walker = new Parser().parse(markdown).walker();
    for (let step = walker.next(); step; step = walker.next()) {
      if (step.entering) kinds.push(step.node.type);
    }
    expect(kinds.filter((k) => k === 'heading')).toHaveLength(2);
    expect(kinds).not.toContain('thematic_break');

    const read = renderedText(markdown);
    expect(read).toContain('Indented *italic* line');
    expect(read).toContain('Tabbed *bold* line');
    expect(read).not.toContain('\\*italic\\*');
    expect(read).toContain('---');
    expect(read).toContain('===');
    expect(read).toContain('-- -');
  });

  it('escapes per-item error messages while keeping doi, status, and reason intact', async () => {
    service.formatCitations.mockResolvedValue(
      batchOf([
        {
          doi: '10.1000/missing',
          status: 'error',
          reason: 'doi_not_found',
          message: 'No Crossref record for DOI: 10.1000/missing *check* <tag>',
        },
      ]),
    );

    const result = await runToolContract(formatCitationsTool, {
      dois: ['10.1000/missing'],
      format: 'text',
    });

    const markdown = result.content.map(blockText).join('\n');
    const read = renderedText(markdown);
    expect(read).toContain(
      'Reason: doi_not_found — No Crossref record for DOI: 10.1000/missing *check* <tag>',
    );
  });
});
