/**
 * @fileoverview The editor's label Crossref prints for a work with no editor, taken out of the
 * citations it rendered on 2026-12-25: `10.1126/science.1225829`, which has authors and no editor,
 * where 51 of 155 styles sampled printed one, and `10.1038/463854a`, which has neither, where 74 of
 * 84 did.
 * @module tests/services/crossref/blank-editor.test
 */

import { describe, expect, it } from 'vitest';
import {
  dropBlankEditor,
  holdsBlankLabel,
  opensWithLabel,
} from '@/services/crossref/blank-editor.js';
import { expectLinearScaling, repeatTo } from '../../helpers/scaling.js';

/** A citation read whole, from a label that opens it on, as one that opens with the title is. */
const dropAnywhere = (citation: string) => dropBlankEditor(citation, [citation], [], false);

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
    expect(dropBlankEditor(`Jinek M. Title: ${printed}`, ['Title'], ['Science'], true)).toBe(
      `Jinek M. Title: ${expected}`,
    );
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
    expect(opensWithLabel(printed)).toBe(true);
    expect(dropBlankEditor(printed, ['News briefing'], ['Nature'], false)).toBe(expected);
    // The first author's name on a work that has one, and either on a work not known to have none.
    expect(dropBlankEditor(printed, ['News briefing'], ['Nature'], true)).toBe(printed);
    expect(dropBlankEditor(printed, ['News briefing'], ['Nature'], undefined)).toBe(printed);
  });

  /** What the label follows can itself end in the label's word, as `10.53591/iqd.v6i02.345` does. */
  it.each([
    ['american-medical-association', 'Letter from the Editor. , ed. Ingeniería', 'Ingeniería'],
    ['american-medical-association', 'Letter from the editor. , ed. Ingeniería', 'Ingeniería'],
    ['cse-citation-name', 'Letter from the Editor , editor. Ingeniería', 'Ingeniería'],
  ])('%s: the label alone, after %j', (_style, printed, container) => {
    const title = printed.slice(0, 'Letter from the Editor'.length);
    expect(dropBlankEditor(`1. Duque FJ. ${printed}. 2024`, [title], [container], true)).toBe(
      `1. Duque FJ. ${title}. ${container}. 2024`,
    );
  });

  it('takes out more than one', () => {
    const printed = ', ed. 2010. “News.” Nature, edited by , vol. 463';
    expect(dropBlankEditor(printed, ['News'], ['Nature'], false)).toBe(
      '2010. “News.” Nature, vol. 463',
    );
  });

  /** Names deposited with the word in them, as the works named print them. */
  it.each([
    [
      '10.14195/978-989-26-1861-6, chicago-author-date',
      'Lorson, Peter C. (ed. ), Susana (ed. ) Jorge, and Ellen (ed. ) Haustein. 2019. European Public Sector Accouting.',
      'Lorson, Peter C. (ed. ), Susana (ed. ) Jorge, and Ellen (ed. ) Haustein. 2019. European Public Sector Accouting.',
      ['European public sector accouting'],
      [],
    ],
    [
      '10.1016/s0003-2670(00)80242-1, harvard-cite-them-right',
      'Bertrand (Eds.), O. (1991) “Protein-dye interactions: developments and applications,” Analytica Chimica Acta. Edited by , 245.',
      'Bertrand (Eds.), O. (1991) “Protein-dye interactions: developments and applications,” Analytica Chimica Acta, 245.',
      ['Protein-dye interactions: developments and applications'],
      ['Analytica Chimica Acta'],
    ],
    [
      '10.1088/0952-4746/18/3/027, modern-language-association',
      '(eds), L. Wei et al. “High Levels of Natural Radiation.” Journal of Radiological Protection, edited by , vol. 18.',
      '(eds), L. Wei et al. “High Levels of Natural Radiation.” Journal of Radiological Protection, vol. 18.',
      ['High Levels of Natural Radiation'],
      ['Journal of Radiological Protection'],
    ],
    [
      'a style that prints the container and not the title',
      'Bertrand (Eds.), O. Science, edited by , 337.',
      'Bertrand (Eds.), O. Science, 337.',
      ['A title'],
      ['Science'],
    ],
    [
      'a style that prints neither',
      'Bertrand (Eds.), O. 1991, edited by , 337.',
      'Bertrand (Eds.), O. 1991, edited by , 337.',
      ['A title'],
      ['Science'],
    ],
    [
      'a title that a name holds',
      'Bart (ed.), O. Art. Science, edited by , 337.',
      'Bart (ed.), O. Art. Science, 337.',
      ['Art'],
      ['Science'],
    ],
  ])('leaves the names before the title alone: %s', (_name, printed, expected, titles, holders) => {
    expect(dropBlankEditor(printed, titles, holders, true)).toBe(expected);
  });

  /** Styles that print the title and then the authors, or the authors again, as each prints them. */
  it.each([
    [
      'art-libraries-society-of-north-america-arlisna-reviews',
      '“Comprehensive Mass Metrology” by Peter C. (ed.) Lorson, and Susana (Ed.) Jorge. Edited by . Science. 11.',
      '“Comprehensive Mass Metrology” by Peter C. (ed.) Lorson, and Susana (Ed.) Jorge. Science. 11.',
    ],
    [
      'gost-r-7-0-5-2008-numeric-alphabetical',
      '1. Bertrand (Eds.) O. Comprehensive Mass Metrology / O. Bertrand (Eds.), Coimbra, 2020.',
      '1. Bertrand (Eds.) O. Comprehensive Mass Metrology / O. Bertrand (Eds.), Coimbra, 2020.',
    ],
    [
      'spip-cite',
      '<cite|journal|title=Comprehensive Mass Metrology |authors=Lorson, Peter C. (ed.); Jorge, Susana M., ed. |journal=Science >',
      '<cite|journal|title=Comprehensive Mass Metrology |authors=Lorson, Peter C. (ed.); Jorge, Susana M., ed. |journal=Science >',
    ],
    [
      'an author the title opens with',
      'World Health Organization (ed.). World Health Organization report. Science, edited by , 3.',
      'World Health Organization (ed.). World Health Organization report. Science, 3.',
    ],
    [
      'a blank label past the names',
      'Comprehensive Mass Metrology. Bertrand (Eds.) O. In: (ed.), Science (ed.), 11.',
      'Comprehensive Mass Metrology. Bertrand (Eds.) O. In: Science, 11.',
    ],
  ])('leaves the names after the title alone: %s', (_name, printed, expected) => {
    const titles = ['Comprehensive Mass Metrology', 'World Health Organization report'];
    expect(dropBlankEditor(printed, titles, ['Science'], true)).toBe(expected);
  });

  it.each([
    ['the title', 'Smith J. Comprehensive Mass Metrology (ed.), 11.', 'Metrology, 11.'],
    [
      'the title, before its number',
      'Smith J. Comprehensive Mass Metrology (, Ed.). 11.',
      'Metrology. 11.',
    ],
    [
      'a publisher, the label with a comma',
      'Smith J. Comprehensive Mass Metrology. Coimbra ( , Ed.). 11.',
      'Coimbra. 11.',
    ],
    [
      'what holds the work',
      'Smith J. Comprehensive Mass Metrology. Science (Eds.), 11.',
      'Science, 11.',
    ],
    ['`by`', 'Smith J. Comprehensive Mass Metrology. Edited by (editor). 11.', 'Metrology. 11.'],
  ])('takes out brackets right after %s', (_name, printed, end) => {
    const left = dropBlankEditor(printed, ['Comprehensive Mass Metrology'], ['Science'], true);
    expect(left.endsWith(end)).toBe(true);
  });

  it.each([
    'Yong, Ed. “How Science Beat the Virus.” The Atlantic, 2021.',
    'Yong, Ed, and Ed Smith. 2021. “A Title.” Science 1: 2.',
    'Ed Yong, “How Science Beat the Virus,” The Atlantic, 2021.',
    'Lucas, Richard E., Ed Diener, and Eunkook Suh. 1996. “Discriminant Validity.”',
    'Lucas, Richard E., Ed. Diener, and Eunkook Suh. 1996. “Discriminant Validity.”',
    'Smith, J., Editors, E., & Jones, A. (2020). A title. Nature.',
    'Editors, E. (2020). Front Matter. UCLA Criminal Justice Law Review, 4(1).',
    'Editors. 2012. “Notes on Contributors.” Comparative and International Education.',
    '2. Editors. Notes on Contributors. Comparative and International Education.',
    'Editor, T. (2010). A title. Nature.',
    'Smith J. Letter to the Editor , Science 337 (2012).',
    'Smith J. A title. In Editor & Publisher, 2010.',
    'Yong E. Letter to the Editor. Nature 463, 854 (2010).',
    'Yong E. Editorial. Edited volumes by the reader. Nature, 2nd ed. 2010.',
    'Medina, E. Edición. Nature (2010).',
  ])('leaves %j as it is', (citation) => {
    expect(dropAnywhere(citation)).toBe(citation);
  });

  it.each([' ', ' ,', '( ', ', ed', ' in', '1 (', ' Lee (ed.)', ' J., ed.,'])(
    'reads a long run of %j in linear time',
    (unit) => {
      expectLinearScaling(
        (size) => repeatTo(unit, size),
        (run) => {
          dropBlankEditor(run, [], [], false);
          dropBlankEditor(`T ${run}`, ['T'], [], false);
        },
      );
    },
    0,
  );
});

describe('a title looked for in a long citation', () => {
  it('is found, or not, in linear time', () => {
    const title = 'a'.repeat(20);
    expectLinearScaling(
      (size) => `x${repeatTo('a', size - 1)}`,
      (run) => dropBlankEditor(run, [title, `${title.slice(1)}b`], [], true),
    );
  }, 0);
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
