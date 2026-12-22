/**
 * @fileoverview The titles a work deposits, tabled once at their shared seam: what the projection
 * returns, and the heading, works-list, and labelled lines every work tool renders from it. Each
 * case reads one deposit through all of them, so a rule the lines apply differently from the
 * projection fails here rather than on one tool alone.
 * @module tests/tools/work-titles.test
 */

import { describe, expect, it } from 'vitest';
import {
  originalTitleLine,
  originalTitleListLine,
  projectContainerTitles,
  projectSubtitle,
  projectTitles,
  subtitleLine,
  titleHeading,
  titleInList,
} from '@/mcp-server/tools/work-titles.js';
import { renderedText } from '../helpers/content.js';

const DOI = '10.5980/jpnjurol.91.396_1';

/** A record's titles as the projection returns them and as each line renders them. */
function read(deposit: Parameters<typeof projectTitles>[0]) {
  const titles = projectTitles(deposit);
  const row = { doi: DOI, ...titles };
  return {
    titles,
    heading: titleHeading(row),
    list: titleInList(row),
    line: originalTitleLine(titles),
    listLine: originalTitleListLine(titles),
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
      line: '**Original title:** 대리인문제와 감사노력',
      listLine: '  Original title: 대리인문제와 감사노력',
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
    { shape: 'neither field', deposit: {}, titles: {}, heading: DOI, list: DOI },
    {
      shape: 'a title in two languages',
      deposit: { title: ['Food Safety', 'Inocuidad'], 'original-title': ['Inocuidad'] },
      titles: { title: 'Food Safety', originalTitle: 'Inocuidad' },
      heading: 'Food Safety',
      list: 'Food Safety',
      line: '**Original title:** Inocuidad',
      listLine: '  Original title: Inocuidad',
    },
  ])('reads $shape', ({ deposit, titles, heading, list, line, listLine }) => {
    expect(read(deposit)).toEqual({ titles, heading, list, line, listLine });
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
    expect(renderedText(originalTitleLine({ title: 'F', originalTitle: deposited }) ?? '')).toBe(
      `Original title: ${deposited}\n`,
    );
  });
});

describe('subtitle', () => {
  it.each([
    [
      'a subtitle',
      ['A <b>realist</b> review'],
      { subtitle: 'A realist review' },
      '*A realist review*',
    ],
    ['a blank first entry', [''], {}, undefined],
    ['a whitespace entry', ['\n '], {}, undefined],
    ['an empty list', [], {}, undefined],
    ['no field', undefined, {}, undefined],
    ['subtitles in two languages', ['First', 'Erste'], { subtitle: 'First' }, '*First*'],
  ])('reads %s', (_, subtitle, projected, line) => {
    const read = projectSubtitle({ subtitle } as Parameters<typeof projectSubtitle>[0]);
    expect(read).toEqual(projected);
    expect(subtitleLine(read)).toBe(line);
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
