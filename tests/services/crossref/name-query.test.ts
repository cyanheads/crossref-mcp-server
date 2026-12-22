/**
 * @fileoverview The two readings of a typed name: the respellings worth searching once it matched
 * nothing, and whether it is the same name as a record's. Names are ones Crossref lists or a caller
 * would type for one.
 * @module tests/services/crossref/name-query.test
 */

import { describe, expect, it } from 'vitest';
import {
  canNameRecord,
  FUNDER_SPELLING,
  hasLetterOrDigit,
  JOURNAL_SPELLING,
  nameKey,
  respellings,
} from '@/services/crossref/name-query.js';
import { expectLinearScaling, repeatTo } from '../../helpers/scaling.js';

const journal = (query: string) => respellings(query, JOURNAL_SPELLING).queries;
const funder = (query: string) => respellings(query, FUNDER_SPELLING).queries;

describe('respellings', () => {
  it.each([
    ['straight', "Women's Health"],
    ['acute accent', 'Women\u00b4s Health'],
    ['prime', 'Women\u2032s Health'],
    ['backtick', 'Women`s Health'],
    ['full-width', 'Women\uff07s Health'],
    ['reversed quote', 'Women\u201bs Health'],
    ['left quote', 'Women\u2018s Health'],
    ['modifier apostrophe', 'Women\u02bcs Health'],
    ['turned comma', 'Women\u02bbs Health'],
  ])('reads a %s as an apostrophe', (_label, query) => {
    expect(journal(query)).toEqual(['Women\u2019s Health', 'Women s Health']);
    expect(funder(query)).toEqual(
      query === "Women's Health"
        ? ['Women\u2019s Health']
        : ["Women's Health", 'Women\u2019s Health'],
    );
  });

  it('keeps the apostrophe typed when the rest of the name is what fails', () => {
    expect(journal('Women\u02bcs & Newborns')).toEqual([
      'Women\u02bcs Newborns',
      'Women\u2019s Newborns',
    ]);
    expect(funder('Children\u2019s & Family Fund')).toEqual([
      'Children\u2019s Family Fund',
      "Children's Family Fund",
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
    expect(respellings(query, JOURNAL_SPELLING)).toEqual({ queries: [], byApostrophe: [] });
    expect(respellings(query, FUNDER_SPELLING)).toEqual({ queries: [], byApostrophe: [] });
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

  it('sends no more than two, the apostrophes ahead of the initials', () => {
    expect(funder('U.S. Children\u2019s & Family Fund')).toEqual([
      'US Children\u2019s Family Fund',
      "US Children's Family Fund",
    ]);
    expect(journal("U.S. Women's & Children's Health")).toEqual([
      'U.S. Women\u2019s Children\u2019s Health',
      'U.S. Women s Children s Health',
    ]);
  });

  it.each(['&', "'", ' \u200b ', '\u2013 + \u2014', "' & '"])('makes no query of %j', (query) => {
    expect(respellings(query, JOURNAL_SPELLING)).toEqual({ queries: [], byApostrophe: [] });
    expect(respellings(query, FUNDER_SPELLING)).toEqual({ queries: [], byApostrophe: [] });
  });

  it('lists the query under each apostrophe a record can hold, less the one typed', () => {
    expect(respellings("Women's Health", JOURNAL_SPELLING).byApostrophe).toEqual([
      'Women\u2019s Health',
      'Women s Health',
    ]);
    expect(respellings("Alzheimer's Association", FUNDER_SPELLING).byApostrophe).toEqual([
      'Alzheimer\u2019s Association',
    ]);
    expect(respellings('Astronomy & Astrophysics', JOURNAL_SPELLING).byApostrophe).toEqual([]);
  });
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
    ['joiners', (size) => repeatTo('a\u200c\u200c', size)],
    ['spaces', (size) => repeatTo(' ', size)],
    ['one long line that ends in a break', (size) => `${repeatTo('a ', size - 1)}\n`],
    ['breaks throughout', (size) => repeatTo('a\r\n', size)],
  ];

  it.each(inputs)('respellings: %s', { timeout: 0 }, (_label, make) => {
    expectLinearScaling(make, (text) => respellings(text, FUNDER_SPELLING));
  });

  it.each(inputs)('nameKey: %s', { timeout: 0 }, (_label, make) => {
    expectLinearScaling(make, nameKey);
  });
});
