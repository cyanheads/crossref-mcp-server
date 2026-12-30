/**
 * @fileoverview The editor's label Crossref prints for a work with no editor, taken out of the
 * citations it rendered on 2026-12-25: `10.1126/science.1225829`, which has authors and no editor,
 * where 51 of 155 styles sampled printed one, and `10.1038/463854a`, which has neither, where 74 of
 * 84 did.
 * @module tests/services/crossref/blank-editor.test
 */

import { describe, expect, it } from 'vitest';
import { dropBlankEditor, holdsBlankLabel } from '@/services/crossref/blank-editor.js';
import { expectLinearScaling, repeatTo } from '../../helpers/scaling.js';

describe('dropBlankEditor', () => {
  /** Each pair is the text either side of the label, as one style wrote it. */
  it.each([
    ['modern-language-association', 'Science, edited by , vol. 337', 'Science, vol. 337'],
    ['harvard-cite-them-right', 'Science. Edited by , 337(6096)', 'Science, 337(6096)'],
    ['american-medical-association', 'Immunity. , ed. Science. 2012', 'Immunity. Science. 2012'],
    ['american-sociological-association', 'Immunity” edited by . Science', 'Immunity”. Science'],
    ['american-political-science-association', 'Immunity” ed. . Science', 'Immunity”. Science'],
    ['academy-of-management-perspectives', 'Immunity”. Edited by . Science', 'Immunity”. Science'],
    ['the-american-journal-of-geriatric-psychiatry', 'Immunity. Edited by. Sci', 'Immunity. Sci'],
    ['cse-citation-name', 'Immunity , editor. Science. 2012', 'Immunity. Science. 2012'],
    ['journal-of-natural-history', 'Immunity., editor. Science', 'Immunity. Science'],
    ['phytotaxa', 'Immunity. (ed.). Science 337', 'Immunity. Science 337'],
    ['south-african-journal-of-animal-science', 'Immunity (, Ed.). Science', 'Immunity. Science'],
    ['journal-of-international-business-studies', 'Immunity. (, Ed.)Science', 'Immunity. Science'],
    ['quaderni-materialisti', 'Immunity,” (edited by) , Science', 'Immunity,” Science'],
    ['sage-harvard', 'Immunity. Science (ed.) 337(6096)', 'Immunity. Science 337(6096)'],
    ['iso690-author-date-fr-no-abstract', 'Immunity. (éd.), Science', 'Immunity. Science'],
    ['china-information', 'Immunity. in (ed). Science 337', 'Immunity. in Science 337'],
    ['continuity-and-change', 'Immunity”, in ed., Science 337', 'Immunity”, in Science 337'],
    ['din-1505-2', 'Immunity. In: (ed.) Science vol. 337', 'Immunity. In: Science vol. 337'],
    [
      'american-chemical-society',
      'Politics; , Ed.; Bloomsbury, 2026',
      'Politics; Bloomsbury, 2026',
    ],
    ['spie-journals', 'Science 337(6096), Ed., 816–821', 'Science 337(6096), 816–821'],
    [
      'comision-economica',
      'No. 6096, ed. , American Association',
      'No. 6096, American Association',
    ],
  ])('%s: a label inside', (_style, printed, expected) => {
    expect(dropBlankEditor(`Jinek M. Title: ${printed}`)).toBe(`Jinek M. Title: ${expected}`);
  });

  it.each([
    ['apa', '(Ed.). (2010). News briefing. Nature', '(2010). News briefing. Nature'],
    ['modern-language-association', ', editor. “News Briefing.” Nature', '“News Briefing.” Nature'],
    ['american-society-of-civil-engineers', ', ed. 2010. “News.”', '2010. “News.”'],
    ['opuscula', 'ed. 2010. “News briefing,” Nature', '2010. “News briefing,” Nature'],
    ['elsevier-vancouver, numbered', '[2] , editor. News briefing', '[2] News briefing'],
    ['plos, numbered', '12. , editor. News briefing', '12. News briefing'],
    ['shock', '1. (Ed): News briefing', '1. News briefing'],
    ['journal-of-the-american-heart-association', '1., ed. News briefing', '1. News briefing'],
  ])('%s: a label where the names would open the citation', (_style, printed, expected) => {
    expect(dropBlankEditor(printed)).toBe(expected);
  });

  it('takes out more than one', () => {
    expect(dropBlankEditor(', ed. 2010. “News.” Nature, edited by , vol. 463')).toBe(
      '2010. “News.” Nature, vol. 463',
    );
  });

  it.each([
    'Yong, Ed. “How Science Beat the Virus.” The Atlantic, 2021.',
    'Yong, Ed, and Ed Smith. 2021. “A Title.” Science 1: 2.',
    'Ed Yong, “How Science Beat the Virus,” The Atlantic, 2021.',
    'Yong E. Letter to the Editor. Nature 463, 854 (2010).',
    'Yong E. Editorial. Edited volumes by the reader. Nature, 2nd ed. 2010.',
    'Medina, E. Edición. Nature (2010).',
  ])('leaves %j as it is', (citation) => {
    expect(dropBlankEditor(citation)).toBe(citation);
  });

  it.each([' ', ' ,', '( ', ', ed', ' in', '1 ('])(
    'reads a long run of %j in linear time',
    (unit) => {
      expectLinearScaling((size) => repeatTo(unit, size), dropBlankEditor);
    },
    0,
  );
});

describe('holdsBlankLabel', () => {
  it.each([
    ['Review of Smith, J. (ed.), The Handbook', true],
    ['The works of Bacon , ed. Spedding', true],
    ['Letter to the Editor', false],
    ['Editorial', false],
    ['Edited by history', false],
  ])('%j is %s', (title, expected) => {
    expect(holdsBlankLabel(title)).toBe(expected);
  });
});
