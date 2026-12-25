/**
 * @fileoverview The titles a work deposits, tabled once at their shared seam: what the projection
 * returns, and the heading, works-list, and labelled lines every work tool renders from it. Each
 * case reads one deposit through all of them, so a rule the lines apply differently from the
 * projection fails here rather than on one tool alone. The works-list row the journal and funder
 * tools share is read through both, behind a fetch fake.
 * @module tests/tools/work-titles.test
 */

import { readFileSync } from 'node:fs';
import { createFetchMock, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderedText } from '../helpers/content.js';
import { singleRecord, textOf, workList } from '../helpers/crossref-responses.js';

vi.mock('@/config/server-config.js', () => ({
  getServerConfig: vi.fn().mockReturnValue({
    mailto: 'test@example.com',
    baseUrl: 'https://api.crossref.test',
    timeoutMs: 10_000,
  }),
}));

import { searchFundersTool, searchJournalsTool } from '@/mcp-server/tools/definitions/index.js';
import {
  furtherTitleLines,
  furtherTitleListLines,
  projectContainerTitles,
  projectSubtitle,
  projectTitles,
  subtitleLine,
  titleHeading,
  titleInList,
} from '@/mcp-server/tools/work-titles.js';
import { initCrossrefService } from '@/services/crossref/crossref-service.js';

const DOI = '10.5980/jpnjurol.91.396_1';

/** An article deposited with a title and a subtitle in French, English, and Spanish. */
const MASKO = (
  JSON.parse(
    readFileSync(new URL('../fixtures/works/10.7202_1116509ar.json', import.meta.url), 'utf8'),
  ) as { message: Record<string, unknown> }
).message;
const MASKO_TITLES = [
  'Une cartographie pour le Masko Cimakanic Aski',
  'A Map for the Masko Cimakanic Aski',
  'Una cartografía para el Masko Cimakanic Aski',
];

/** A record's titles as the projection returns them and as each line renders them. */
function read(deposit: Parameters<typeof projectTitles>[0]) {
  const titles = projectTitles(deposit);
  const row = { doi: DOI, ...titles };
  return {
    titles,
    heading: titleHeading(row),
    list: titleInList(row),
    lines: furtherTitleLines(titles),
    listLines: furtherTitleListLines(titles),
  };
}

describe('title and original title', () => {
  it.each([
    {
      shape: 'a title alone',
      deposit: { title: ['Array programming with NumPy'] },
      titles: { title: 'Array programming with NumPy' },
      heading: 'Array programming with NumPy',
      list: 'Array programming with NumPy',
    },
    {
      shape: 'a translated title beside the original',
      deposit: {
        title: ['Agency Problem and Audit Effort'],
        'original-title': ['대리인문제와 감사노력'],
      },
      titles: {
        title: 'Agency Problem and Audit Effort',
        originalTitle: '대리인문제와 감사노력',
      },
      heading: 'Agency Problem and Audit Effort',
      list: 'Agency Problem and Audit Effort',
      lines: ['**Original title:** 대리인문제와 감사노력'],
      listLines: ['  Original title: 대리인문제와 감사노력'],
    },
    {
      shape: 'an original title that repeats the title',
      deposit: {
        title: ['The Oxford Handbook of Hegel'],
        'original-title': ['The Oxford Handbook of Hegel'],
      },
      titles: { title: 'The Oxford Handbook of Hegel' },
      heading: 'The Oxford Handbook of Hegel',
      list: 'The Oxford Handbook of Hegel',
    },
    {
      shape: 'an original title that repeats the title once markup and spacing are read',
      deposit: {
        title: ['Growth of <i>E. coli</i> &amp; yeast'],
        'original-title': ['Growth of E. coli\n  & yeast'],
      },
      titles: { title: 'Growth of E. coli & yeast' },
      heading: 'Growth of E. coli & yeast',
      list: 'Growth of E. coli & yeast',
    },
    {
      shape: 'a blank title beside an original title',
      deposit: {
        title: [''],
        'original-title': ['転移性腎細胞癌における第9,17染色体数異常の検討'],
      },
      titles: { originalTitle: '転移性腎細胞癌における第9,17染色体数異常の検討' },
      heading: '転移性腎細胞癌における第9,17染色体数異常の検討 (original title)',
      list: '転移性腎細胞癌における第9,17染色体数異常の検討 (original title)',
    },
    {
      shape: 'an original title and no title field, as a row that did not select one carries',
      deposit: { 'original-title': ['Uretroplastia dorsal'] },
      titles: { originalTitle: 'Uretroplastia dorsal' },
      heading: 'Uretroplastia dorsal (original title)',
      list: 'Uretroplastia dorsal (original title)',
    },
    {
      shape: 'a title holding only a space reference and an empty element',
      deposit: { title: [' &#160;<i/> '] },
      titles: {},
      heading: DOI,
      list: DOI,
    },
    {
      shape: 'a blank original title beside a title',
      deposit: { title: ['Meeting'], 'original-title': [' '] },
      titles: { title: 'Meeting' },
      heading: 'Meeting',
      list: 'Meeting',
    },
    {
      shape: 'empty lists',
      deposit: { title: [], 'original-title': [] },
      titles: {},
      heading: DOI,
      list: DOI,
    },
    {
      shape: 'null in place of either list',
      deposit: { title: null, 'original-title': null } as never,
      titles: {},
      heading: DOI,
      list: DOI,
    },
    { shape: 'neither field', deposit: {}, titles: {}, heading: DOI, list: DOI },
    {
      shape: 'a title in three languages',
      deposit: { title: ['Várzea', 'A <i>Complex</i> River', 'Un río\n  complejo'] },
      titles: { title: 'Várzea', titles: ['Várzea', 'A Complex River', 'Un río complejo'] },
      heading: 'Várzea',
      list: 'Várzea',
      lines: ['**Other title:** A Complex River', '**Other title:** Un río complejo'],
      listLines: ['  Other title: A Complex River', '  Other title: Un río complejo'],
    },
    {
      shape: 'an original title that repeats the second title',
      deposit: { title: ['Food Safety', 'Inocuidad'], 'original-title': ['Inocuidad'] },
      titles: {
        title: 'Food Safety',
        titles: ['Food Safety', 'Inocuidad'],
        originalTitle: 'Inocuidad',
      },
      heading: 'Food Safety',
      list: 'Food Safety',
      lines: ['**Other title:** Inocuidad', '**Original title:** Inocuidad'],
      listLines: ['  Other title: Inocuidad', '  Original title: Inocuidad'],
    },
    {
      shape: 'two titles beside an original title that repeats the first',
      deposit: { title: ['Food Safety', 'Inocuidad'], 'original-title': ['Food Safety'] },
      titles: { title: 'Food Safety', titles: ['Food Safety', 'Inocuidad'] },
      heading: 'Food Safety',
      list: 'Food Safety',
      lines: ['**Other title:** Inocuidad'],
      listLines: ['  Other title: Inocuidad'],
    },
    {
      shape: 'one title deposited twice, apart in markup and spacing alone',
      deposit: { title: ['Growth of <i>E. coli</i> &amp; yeast', ' Growth of E. coli\n & yeast'] },
      titles: { title: 'Growth of E. coli & yeast' },
      heading: 'Growth of E. coli & yeast',
      list: 'Growth of E. coli & yeast',
    },
    {
      shape: 'a title repeated after another, each once in deposited order',
      deposit: { title: ['B', 'A', '<b>B</b>', 'A'] },
      titles: { title: 'B', titles: ['B', 'A'] },
      heading: 'B',
      list: 'B',
      lines: ['**Other title:** A'],
      listLines: ['  Other title: A'],
    },
    {
      shape: 'titles apart in letter case, or one longer than the other',
      deposit: { title: ['On Growth', 'ON GROWTH', 'On Growth and Form'] },
      titles: { title: 'On Growth', titles: ['On Growth', 'ON GROWTH', 'On Growth and Form'] },
      heading: 'On Growth',
      list: 'On Growth',
      lines: ['**Other title:** ON GROWTH', '**Other title:** On Growth and Form'],
      listLines: ['  Other title: ON GROWTH', '  Other title: On Growth and Form'],
    },
    {
      shape: 'a blank title before the only one with text',
      deposit: { title: ['<i/> ', 'A strategy'] },
      titles: { title: 'A strategy' },
      heading: 'A strategy',
      list: 'A strategy',
    },
    {
      shape: 'a blank title before, between, and after two others',
      deposit: { title: ['', 'استراتيجية', ' ', 'A strategy', ''] },
      titles: { title: 'استراتيجية', titles: ['استراتيجية', 'A strategy'] },
      heading: 'استراتيجية',
      list: 'استراتيجية',
      lines: ['**Other title:** A strategy'],
      listLines: ['  Other title: A strategy'],
    },
    {
      shape: 'several titles, all blank, beside an original title',
      deposit: { title: ['', ' &#160;'], 'original-title': ['', 'Uretroplastia dorsal'] },
      titles: { originalTitle: 'Uretroplastia dorsal' },
      heading: 'Uretroplastia dorsal (original title)',
      list: 'Uretroplastia dorsal (original title)',
    },
    {
      shape: 'several titles, all blank, and no other',
      deposit: { title: ['', ' '] },
      titles: {},
      heading: DOI,
      list: DOI,
    },
  ])('reads $shape', ({ deposit, titles, heading, list, lines = [], listLines = [] }) => {
    expect(read(deposit)).toEqual({ titles, heading, list, lines, listLines });
  });

  /**
   * A `#` run closes a heading only where it ends the line. A title ends it and is escaped; an
   * original title is followed by its label and is not.
   */
  it('shows every character of a title in a heading and in a list line', () => {
    const deposited = 'Programming *fast* in F #';
    const titled = { doi: DOI, title: deposited };
    const original = { doi: DOI, originalTitle: deposited };
    expect(renderedText(`## ${titleHeading(titled)}`)).toBe(`${deposited}\n`);
    expect(renderedText(`### ${titleHeading(original)}`)).toBe(`${deposited} (original title)\n`);
    expect(renderedText(`- **${titleInList(titled)}** (2021)`)).toBe(`${deposited} (2021)\n`);
    expect(renderedText(`- **${titleInList(original)}** (2021)`)).toBe(
      `${deposited} (original title) (2021)\n`,
    );
    expect(
      renderedText(furtherTitleLines({ title: 'F', originalTitle: deposited }).join('\n')),
    ).toBe(`Original title: ${deposited}\n`);
  });

  /** Each title on a line of its own, whatever script or marker it opens with. */
  it('shows every character of a further title and subtitle, in deposited order', () => {
    const further = ['# 1. *Fast* [F](x) &amp; <T>', 'استراتيجية للتعلم (1) *'];
    const work = {
      title: 'F',
      titles: ['F', ...further],
      subtitle: 'S',
      subtitles: ['S', ...further],
    };
    const [first, second] = further;

    expect(renderedText(furtherTitleLines(work).join('\n')).split('\n')).toEqual([
      `Other title: ${first}`,
      `Other title: ${second}`,
      `Other subtitle: ${first}`,
      `Other subtitle: ${second}`,
      '',
    ]);
    expect(
      renderedText(['- **F**', '  DOI: 10.5555/f', ...furtherTitleListLines(work)].join('\n')),
    ).toBe(`F\nDOI: 10.5555/f\nOther title: ${first}\nOther title: ${second}\n`);
  });
});

describe('subtitle', () => {
  it.each<
    [string, string[] | null | undefined, ReturnType<typeof projectSubtitle>, string?, string[]?]
  >([
    [
      'a subtitle',
      ['A <b>realist</b> review'],
      { subtitle: 'A realist review' },
      '*A realist review*',
    ],
    ['a blank entry', [''], {}],
    ['a whitespace entry', ['\n '], {}],
    ['blank entries alone', ['', ' '], {}],
    ['an empty list', [], {}],
    ['no field', undefined, {}],
    ['a null list', null, {}],
    [
      'subtitles in two languages',
      ['First', '<i>Erste</i>'],
      { subtitle: 'First', subtitles: ['First', 'Erste'] },
      '*First*',
      ['**Other subtitle:** Erste'],
    ],
    ['one subtitle deposited twice', ['First', '<i>First</i>'], { subtitle: 'First' }, '*First*'],
    ['a blank entry before a subtitle', [' ', 'Erste'], { subtitle: 'Erste' }, '*Erste*'],
  ])('reads %s', (_, subtitle, projected, line, further = []) => {
    const read = projectSubtitle({ subtitle } as Parameters<typeof projectSubtitle>[0]);
    expect(read).toEqual(projected);
    expect(subtitleLine(read)).toBe(line);
    expect(furtherTitleLines(read)).toEqual(further);
  });
});

/** The journal and funder works lists render one row, so both are read through their tools. */
describe.each([
  {
    name: 'crossref_search_journals',
    list: 'recentWorks',
    record: { path: '/journals/0031-9007', body: { title: 'PRL', ISSN: ['0031-9007'] } },
    worksPath: '/works',
    run: () => runToolContract(searchJournalsTool, { issn: '0031-9007', include_works: true }),
  },
  {
    name: 'crossref_search_funders',
    list: 'fundedWorks',
    record: { path: '/funders/100000001', body: { id: '100000001', name: 'NSF' } },
    worksPath: '/funders/100000001/works',
    run: () => runToolContract(searchFundersTool, { funder_doi: '100000001', include_works: true }),
  },
])('$name works-list titles', ({ list, record, worksPath, run }) => {
  const http = createFetchMock();

  beforeEach(() => {
    http.reset();
    http.install();
    initCrossrefService();
  });

  afterEach(() => {
    http.restore();
  });

  it('carries every title of a row on both surfaces, and none beside a single one', async () => {
    const at = (path: string) => (request: Request) => new URL(request.url).pathname === path;
    http.route({ match: at(record.path), respond: () => singleRecord(record.body) });
    http.route({
      match: at(worksPath),
      respond: () =>
        workList([
          MASKO,
          { DOI: '10.5555/one', title: ['One', '<i>One</i>'], type: 'journal-article' },
          { DOI: '10.5555/blank-first', title: ['', 'Second'], 'original-title': ['Zweite'] },
          { DOI: '10.35802/220488', type: 'grant', title: null, 'original-title': null },
        ]),
    });

    const result = await run();

    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as Record<string, unknown>;
    expect(structured[list]).toMatchObject([{ titles: MASKO_TITLES }, {}, {}, {}]);
    expect((structured[list] as object[]).slice(1)).toEqual([
      { doi: '10.5555/one', title: 'One', type: 'journal-article' },
      { doi: '10.5555/blank-first', title: 'Second', originalTitle: 'Zweite' },
      { doi: '10.35802/220488', type: 'grant' },
    ]);
    expect(textOf(result)).toContain(
      [
        `- **${MASKO_TITLES[0]}** (2025) | Cited: 0`,
        '  DOI: 10.7202/1116509ar | Type: journal-article | Registered: 2025-03-17T17:40:57Z',
        `  Other title: ${MASKO_TITLES[1]}`,
        `  Other title: ${MASKO_TITLES[2]}`,
        '- **One**',
        '  DOI: 10.5555/one | Type: journal-article',
        '- **Second**',
        '  DOI: 10.5555/blank-first',
        '  Original title: Zweite',
        '- **10.35802/220488**',
      ].join('\n'),
    );
  });
});

/** `["…", ""]` is a live deposit: a book series beside a blank second entry. */
describe('container titles', () => {
  it.each([
    ['one title', ['<i>Nature</i>'], ['Nature']],
    ['a series and its volume', ['LNCS', 'ECCV &amp; 2020'], ['LNCS', 'ECCV & 2020']],
    ['a blank entry after a title', ['Developments', ''], ['Developments']],
    ['a blank entry before a title', [' ', 'Developments'], ['Developments']],
    ['a blank entry alone', [''], undefined],
    ['an empty list', [], undefined],
    ['no field', undefined, undefined],
  ])('reads %s', (_, deposited, titles) => {
    expect(
      projectContainerTitles({ 'container-title': deposited } as Parameters<
        typeof projectContainerTitles
      >[0]),
    ).toEqual(titles === undefined ? {} : { containerTitle: titles[0], containerTitles: titles });
  });
});
