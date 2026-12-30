/**
 * @fileoverview The readings of a typed name: the respellings worth searching once it matched
 * nothing, the other spellings of its apostrophe once one matched, and whether it is the same name
 * as a record's. Names are ones Crossref lists or a caller would type for one.
 * @module tests/services/crossref/name-query.test
 */

import { describe, expect, it } from 'vitest';
import {
  asksTheSame,
  canNameRecord,
  FUNDER_SPELLING,
  hasApostrophe,
  hasLetterOrDigit,
  JOURNAL_SPELLING,
  MEMBER_SPELLING,
  nameKey,
  otherApostrophes,
  respellings,
} from '@/services/crossref/name-query.js';
import { expectLinearScaling, repeatTo } from '../../helpers/scaling.js';

const journal = (query: string) => respellings(query, JOURNAL_SPELLING);
const funder = (query: string) => respellings(query, FUNDER_SPELLING);
const member = (query: string) => respellings(query, MEMBER_SPELLING);

/** `Women's Health` as each route's records hold it, commonest first. */
const CURLY = 'Women\u2019s Health';
const SPACED = 'Women s Health';
const DROPPED = 'Womens Health';
const MODIFIER = 'Women\u02bcs Health';
const STRAIGHT = "Women's Health";

describe('respellings', () => {
  it.each([
    ['straight', STRAIGHT, [CURLY, SPACED, DROPPED, MODIFIER], [CURLY, DROPPED, SPACED]],
    ['curly', CURLY, [SPACED, DROPPED, MODIFIER], [STRAIGHT, DROPPED, SPACED]],
    ['modifier', MODIFIER, [CURLY, SPACED, DROPPED], [STRAIGHT, CURLY, DROPPED, SPACED]],
    ['lone s', SPACED, [CURLY, DROPPED, MODIFIER], [STRAIGHT, CURLY, DROPPED]],
  ])('tries a %s apostrophe in every other spelling', (_label, query, onJournals, onFunders) => {
    expect(journal(query)).toEqual(onJournals);
    expect(funder(query)).toEqual(onFunders);
  });

  it.each([
    ['full-width', 'Women\uff07s Health'],
    ['reversed quote', 'Women\u201bs Health'],
    ['left quote', 'Women\u2018s Health'],
    ['turned comma', 'Women\u02bbs Health'],
  ])('reads a %s as an apostrophe', (_label, query) => {
    expect(journal(query)).toEqual([CURLY, SPACED, DROPPED, MODIFIER]);
    expect(funder(query)).toEqual([STRAIGHT, CURLY, DROPPED, SPACED]);
  });

  it.each([
    ['acute accent', 'Women\u00b4s Health'],
    ['prime', 'Women\u2032s Health'],
    ['backtick', 'Women`s Health'],
  ])('does not send the space Crossref already read a %s as', (_label, query) => {
    expect(journal(query)).toEqual([CURLY, DROPPED, MODIFIER]);
    expect(funder(query)).toEqual([STRAIGHT, CURLY, DROPPED]);
  });

  it.each([
    ["O'Neill", ['O\u2019Neill', 'O Neill', 'ONeill', 'O\u02bcNeill']],
    [
      "T'ang Studies",
      ['T\u2019ang Studies', 'T ang Studies', 'Tang Studies', 'T\u02bcang Studies'],
    ],
    [
      "Vitamin D's Role",
      ['Vitamin D\u2019s Role', 'Vitamin D s Role', 'Vitamin Ds Role', 'Vitamin D\u02bcs Role'],
    ],
    ["Qur'an", ['Qur\u2019an', 'Qur an', 'Quran', 'Qur\u02bcan']],
    [
      "Women's and Children's Health",
      [
        'Women\u2019s and Children\u2019s Health',
        'Women s and Children s Health',
        'Womens and Childrens Health',
        'Women\u02bcs and Children\u02bcs Health',
      ],
    ],
  ])('respells every apostrophe of %s alike', (query, forms) => {
    expect(journal(query)).toEqual(forms);
  });

  it.each([
    ["L'Ann\u00e9e", ['L\u2019Ann\u00e9e', 'L Ann\u00e9e', 'L\u02bcAnn\u00e9e']],
    ["Revue d'histoire", ['Revue d\u2019histoire', 'Revue d histoire', 'Revue d\u02bchistoire']],
    ["L'\u00c9COLE", ['L\u2019\u00c9COLE', 'L \u00c9COLE', 'L\u02bc\u00c9COLE']],
    ["l'E\u0301cole", ['l\u2019\u00c9cole', 'l \u00c9cole', 'l\u02bc\u00c9cole']],
    [
      "Children's Rights in Cote d'Ivoire",
      [
        'Children\u2019s Rights in Cote d\u2019Ivoire',
        'Children s Rights in Cote d Ivoire',
        'Children\u02bcs Rights in Cote d\u02bcIvoire',
      ],
    ],
  ])('never runs the elided article of %s into its word', (query, forms) => {
    expect(journal(query)).toEqual(forms);
  });

  it.each([
    ['IIBM S Journal of Management', 'IIBM\u2019S Journal of Management'],
    ['WOMEN S HEALTH', 'WOMEN\u2019S HEALTH'],
    ['Journal of Children s', 'Journal of Children\u2019s'],
  ])('reads the s of %s as cut from its word', (query, form) => {
    expect(journal(query)[0]).toBe(form);
  });

  it.each([
    ['initials', 'T S Eliot'],
    ['a middle initial', 'James S McDonnell Foundation'],
    ['a middle initial after an accented word', 'Jos\u00e9 S Garc\u00eda'],
    ['a series letter', 'Ecological Chemistry and Engineering S'],
    ['initials joined by an ampersand', 'Institute for S&T Policy'],
    ['a dotted initial', 'Journal of s. Research'],
    ['a word that opens with s', 'Women sport'],
    ['an s that opens the name', 's Health'],
    ['a digit before the s', 'Vitamin 12 s'],
  ])('reads no apostrophe into %s', (_label, query) => {
    expect(journal(query)).toEqual([]);
    expect(funder(query)).toEqual([]);
    expect(hasApostrophe(query)).toBe(false);
  });

  it('finds the possessive beside initials it leaves alone', () => {
    expect(journal('U S -Japan Women s Journal')[0]).toBe('U S -Japan Women\u2019s Journal');
  });

  it('keeps the apostrophe typed when the rest of the name is what fails', () => {
    expect(journal('Women\u02bcs & Newborns')).toEqual([
      'Women\u02bcs Newborns',
      'Women\u2019s Newborns',
      'Women s Newborns',
      'Womens Newborns',
    ]);
    expect(journal('Women s & Newborns').slice(0, 2)).toEqual([
      'Women s Newborns',
      'Women\u2019s Newborns',
    ]);
    expect(funder('Children\u2019s & Family Fund')).toEqual([
      'Children\u2019s Family Fund',
      "Children's Family Fund",
      'Childrens Family Fund',
      'Children s Family Fund',
    ]);
  });

  it.each([
    ['full-width letters', '\uff2e\uff41\uff54\uff55\uff52\uff45', 'Nature'],
    ['a ligature', 'Scienti\ufb01c Reports', 'Scientific Reports'],
    ['an accent typed apart', 'Anales de Psicologi\u0301a', 'Anales de Psicolog\u00eda'],
    ['a zero-width space', 'Nature\u200b Medicine', 'Nature Medicine'],
    ['a soft hyphen', 'Bio\u00adchemistry', 'Biochemistry'],
    ['a joiner in a Latin word', 'Auf\u200cl\u200dage', 'Auflage'],
    ['a direction mark', '\u200eNature\u200f', 'Nature'],
    ['line breaks', 'Nature\n  Medicine', 'Nature Medicine'],
    [
      'symbols standing alone',
      'Nature | Culture \u2022 Society / Law',
      'Nature Culture Society Law',
    ],
  ])('puts %s in standard form', (_label, query, form) => {
    expect(journal(query)).toEqual([form]);
    expect(funder(query)).toEqual([form]);
  });

  it('keeps the joiners that spell an Indic or Persian name', () => {
    const name =
      '\u0c87\u0ca8\u0ccd\u200c\u0cb8\u0ccd\u0c9f\u0cbf\u0c9f\u0ccd\u0caf\u0cc2\u0c9f\u0ccd';
    expect(funder(name)).toEqual([]);
    expect(funder(`${name} & ${name}`)).toEqual([`${name} ${name}`]);
  });

  it.each([
    'Nature',
    'Anales de Psicologia',
    'R&D',
    'HIV/AIDS',
    'Max\u2013Planck\u2013Gesellschaft',
    'J. Biol. Chem.',
    'St. Jude',
    'Physica D. A European Journal',
    'Version 1.2.3',
  ])('has nothing to respell in %s', (query) => {
    expect(journal(query)).toEqual([]);
    expect(funder(query)).toEqual([]);
  });

  it.each([
    ['U.S. Department of Energy', 'US Department of Energy'],
    ['U. S. Department of Energy', 'US Department of Energy'],
    ['U.S Department of Energy', 'US Department of Energy'],
    ['Department of Energy (U.S.A.)', 'Department of Energy (USA)'],
    ['W.K.Kellogg Foundation', 'WK Kellogg Foundation'],
    ['Deutsche Diabetes-Gesellschaft e.V.', 'Deutsche Diabetes-Gesellschaft eV'],
    ['U.S.-China Foundation', 'US-China Foundation'],
  ])('joins the initials of %s on either route', (query, form) => {
    expect(funder(query)).toEqual([form]);
    expect(journal(query)).toEqual([form]);
  });

  it('tries the reading of initials each route holds first', () => {
    expect(journal('A.M.A. Archives of Neurology & Psychiatry')).toEqual([
      'A.M.A. Archives of Neurology Psychiatry',
      'AMA Archives of Neurology Psychiatry',
    ]);
    expect(funder('U.S. Fish & Wildlife Service')).toEqual([
      'US Fish Wildlife Service',
      'U.S. Fish Wildlife Service',
    ]);
  });

  /** `Duncker & Humblot GmbH` is found by neither its `&` nor an "and". */
  it('leaves "and" out of a member name alone', () => {
    expect(member('Duncker and Humblot')).toEqual(['Duncker Humblot']);
    expect(member('Duncker AND Humblot')).toEqual(['Duncker Humblot']);
    expect(member('And Press')).toEqual([]);
    expect(member('Duncker und Humblot')).toEqual(['Duncker Humblot']);
    expect(journal('Soil Science and Plant Nutrition')).toEqual([]);
    expect(funder('Bill and Melinda Gates Foundation')).toEqual([]);
  });

  it('leaves the initials out of a member name once joining them fails', () => {
    expect(member('U.S. Fish and Wildlife Service')).toEqual([
      'US Fish Wildlife Service',
      'Fish Wildlife Service',
    ]);
    expect(member('A.N.Severtsov Institute')).toEqual([
      'AN Severtsov Institute',
      'Severtsov Institute',
    ]);
    expect(member('S.A.')).toEqual(['SA']);
  });

  it('sends no more than four, the apostrophes ahead of the initials', () => {
    expect(funder('U.S. Children\u2019s & Family Fund')).toEqual([
      'US Children\u2019s Family Fund',
      "US Children's Family Fund",
      'US Childrens Family Fund',
      'US Children s Family Fund',
    ]);
    expect(journal("U.S. Women's & Children's Health")).toEqual([
      'U.S. Women\u2019s Children\u2019s Health',
      'U.S. Women s Children s Health',
      'U.S. Womens Childrens Health',
      'U.S. Women\u02bcs Children\u02bcs Health',
    ]);
    expect(journal('Hawai\u2018i & Pacific')).toEqual([
      'Hawai\u2018i Pacific',
      'Hawai\u2019i Pacific',
      'Hawai i Pacific',
      'Hawaii Pacific',
    ]);
  });

  it.each(['&', "'", ' \u200b ', '\u2013 + \u2014', "' & '"])('makes no query of %j', (query) => {
    expect(journal(query)).toEqual([]);
    expect(funder(query)).toEqual([]);
  });
});

describe('otherApostrophes', () => {
  const common = (query: string) => ({ query, common: true });
  const rare = (query: string) => ({ query, common: false });

  it.each([
    ['curly', CURLY, [common(SPACED), rare(DROPPED), rare(MODIFIER)]],
    ['a space', SPACED, [common(CURLY), rare(DROPPED), rare(MODIFIER)]],
    ['no mark', DROPPED, [common(CURLY), common(SPACED), rare(MODIFIER)]],
    ['the modifier', MODIFIER, [common(CURLY), common(SPACED), rare(DROPPED)]],
  ])('lists what a journal search answered under %s leaves out', (_label, matched, others) => {
    expect(otherApostrophes(STRAIGHT, matched, JOURNAL_SPELLING)).toEqual(others);
  });

  it('lists the funder spellings with the straight and curly ones as the common two', () => {
    expect(otherApostrophes(CURLY, CURLY, FUNDER_SPELLING)).toEqual([
      common(STRAIGHT),
      rare(DROPPED),
      rare(SPACED),
    ]);
  });

  it('lists no spelling that runs an elided article into its word', () => {
    expect(otherApostrophes('L\u2019Homme', 'L\u2019Homme', JOURNAL_SPELLING)).toEqual([
      common('L Homme'),
      rare('L\u02bcHomme'),
    ]);
    expect(
      otherApostrophes("Fondation de l'Avenir", "Fondation de l'Avenir", FUNDER_SPELLING),
    ).toEqual([common('Fondation de l\u2019Avenir'), rare('Fondation de l Avenir')]);
  });

  it.each(["Nurses' Health", 'Nurses\u2019 Health'])(
    'lists only the modifier for %s, whose last apostrophe Crossref drops',
    (query) => {
      expect(otherApostrophes(query, query, JOURNAL_SPELLING)).toEqual([
        rare('Nurses\u02bc Health'),
      ]);
      expect(otherApostrophes(query, query, FUNDER_SPELLING)).toEqual([]);
      expect(journal(query)).toEqual(['Nurses\u02bc Health']);
      expect(funder(query)).toEqual([]);
    },
  );

  it('still lists every spelling of an apostrophe inside a word beside one at its end', () => {
    const query = "Nurses' and Women's Health";
    expect(otherApostrophes(query, query, FUNDER_SPELLING)).toEqual([
      common('Nurses\u2019 and Women\u2019s Health'),
      rare('Nurses and Womens Health'),
      rare('Nurses and Women s Health'),
    ]);
  });

  it('counts a mark Crossref reads as a space as the spaced spelling', () => {
    const typed = 'Women\u00b4s Health';
    expect(otherApostrophes(typed, typed, JOURNAL_SPELLING)).toEqual([
      common(CURLY),
      rare(DROPPED),
      rare(MODIFIER),
    ]);
  });

  it('changes the apostrophe alone, in the words and initials of the query that matched', () => {
    const typed = "U.S. Women's & Family Fund";
    const queries = (matched: string) =>
      otherApostrophes(typed, matched, FUNDER_SPELLING).map(({ query }) => query);

    expect(queries("US Women's Family Fund")).toEqual([
      'US Women\u2019s Family Fund',
      'US Womens Family Fund',
      'US Women s Family Fund',
    ]);
    expect(queries("U.S. Women's Family Fund")[0]).toBe('U.S. Women\u2019s Family Fund');
    expect(queries(typed)[0]).toBe('U.S. Women\u2019s & Family Fund');
  });

  it.each(['Nature', 'T S Eliot', 'Astronomy & Astrophysics', 'U.S. Catholic Historian'])(
    'has nothing to list for %s',
    (query) => {
      expect(otherApostrophes(query, query, JOURNAL_SPELLING)).toEqual([]);
      expect(otherApostrophes(query, query, FUNDER_SPELLING)).toEqual([]);
    },
  );
});

it.each([
  ['Women\u00b4s Health', SPACED, true],
  ['Women`s Health', 'Women\u2032s Health', true],
  [CURLY, STRAIGHT, false],
  [CURLY, SPACED, false],
])('says whether %j and %j ask Crossref the same: %s', (a, b, same) => {
  expect(asksTheSame(a, b)).toBe(same);
});

describe('nameKey', () => {
  const same = (a: string, b: string) => nameKey(a) === nameKey(b);

  it.each([
    ['NANO', 'Nano'],
    ['Anales de Psicologia', 'Anales de Psicolog\u00eda'],
    ['Astronomy & Astrophysics', 'Astronomy and Astrophysics'],
    ['Astronomy \uff06 Astrophysics', 'ASTRONOMY AND ASTROPHYSICS'],
    ['Lancet', 'The Lancet'],
    ['\u201cThe Lancet\u201d', 'the lancet'],
    ["Women's Health", 'Women s Health'],
    ['Women\u2019s Health', 'Women\u02bcs Health'],
    ['Women\u00b4s Health', 'Womens Health'],
    ['Chemistry \u2013 A European Journal', 'Chemistry - A European Journal'],
    ['U.S. Department of Energy', 'US Department of Energy'],
    ['Bio Medicine', 'BioMedicine'],
    ['Stra\u00dfe', 'STRASSE'],
    ['B\u0130L\u0130M', 'Bilim'],
    ['I\u015f\u0131k', 'I\u015eIK'],
    ['\u039f\u0394\u039f\u03a3 \u0391', '\u03bf\u03b4\u03cc\u03c2 \u03b1'],
    ['\u0cb5\u0cbf\u200c\u0c9c', '\u0cb5\u0cbf\u0c9c'],
  ])('reads %s and %s as one name', (a, b) => {
    expect(same(a, b)).toBe(true);
  });

  it.each([
    ['Science', 'Sciences'],
    ['Science', 'Science (New York, N.Y.)'],
    ['Lancet', 'The Lancet Oncology'],
    ['Nature + Culture', 'Nature and Culture'],
    ['The', 'Theory'],
    // One vowel sign apart: "ki" and "ku" in Kannada, then in Devanagari.
    ['\u0c95\u0cbf', '\u0c95\u0cc1'],
    ['\u0915\u093f', '\u0915\u0941'],
  ])('tells %s from %s', (a, b) => {
    expect(same(a, b)).toBe(false);
  });

  it('keeps a name that is only an article, and gives symbols no key', () => {
    expect(nameKey('The')).toBe('THE');
    expect(nameKey('---')).toBe('');
    expect(nameKey(' \u201c\u2019\u201d ')).toBe('');
  });
});

it.each([
  ['7', true],
  ['\u2163', true],
  ['\u81ea\u7136', true],
  ['\u0cb5\u0cbf\u0c9c\u0ccd\u0c9e\u0cbe\u0ca8', true],
  ['---', false],
  ['\u{1f600}', false],
  ['\u0301', false],
  ['', false],
])('finds a letter or digit in %j: %s', (text, found) => {
  expect(hasLetterOrDigit(text)).toBe(found);
});

it.each([
  ['7', true],
  ['R&D', true],
  ['\u00ae', true],
  ['\u2122', true],
  ['\u2605', true],
  ['---', false],
  ['&', false],
  ['\u20ac', false],
  ['\u{1f9ec}', false],
  ['\u{1f1fa}\u{1f1f8}', false],
  ['\u0301', false],
])('takes %j as a query that can name a record: %s', (query, expected) => {
  expect(canNameRecord(query)).toBe(expected);
});

describe('runs in time linear in the text', () => {
  const inputs: [string, (size: number) => string][] = [
    ['one long word', (size) => repeatTo('a', size)],
    ['dotted initials', (size) => repeatTo('U.', size)],
    ['spaced initials', (size) => repeatTo('U. ', size)],
    ['initials that stop short', (size) => repeatTo('U.S.ab ', size)],
    ['apostrophes', (size) => repeatTo("a'", size)],
    ['elided articles', (size) => repeatTo("l'ab ", size)],
    ['articles with no word after them', (size) => repeatTo("l'a'", size)],
    ['joiners', (size) => repeatTo('a\u200c\u200c', size)],
    ['spaces', (size) => repeatTo(' ', size)],
    ['spaces after a word', (size) => `ab${repeatTo(' ', size - 3)}t`],
    ['possessives cut from their words', (size) => repeatTo('ab s ', size)],
    ['possessives cut from words in capitals', (size) => repeatTo('AB S ', size)],
    ['accents after a capital', (size) => `AB${repeatTo('\u0301', size - 4)} S`],
    ['one long line that ends in a break', (size) => `${repeatTo('a ', size - 1)}\n`],
    ['breaks throughout', (size) => repeatTo('a\r\n', size)],
  ];

  it.each(inputs)('respellings: %s', { timeout: 0 }, (_label, make) => {
    expectLinearScaling(make, (text) => respellings(text, FUNDER_SPELLING));
  });

  it.each(inputs)('otherApostrophes: %s', { timeout: 0 }, (_label, make) => {
    expectLinearScaling(make, (text) => otherApostrophes(text, text, JOURNAL_SPELLING));
  });

  it.each(inputs)('nameKey: %s', { timeout: 0 }, (_label, make) => {
    expectLinearScaling(make, nameKey);
  });
});
