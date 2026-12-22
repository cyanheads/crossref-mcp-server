/**
 * @fileoverview The `filter` string a works search sends, read off the query string: which pairs go
 * as the caller wrote them, which gain the spelling Crossref stores, and which lose the part of a
 * timestamp Crossref refuses.
 * @module tests/services/crossref/works-filter.test
 */

import { describe, expect, it } from 'vitest';
import { exactTitleNotice, hasCommaInValue } from '@/services/crossref/works-filter.js';
import { worksSearchParams } from '@/services/crossref/works-query.js';
import { expectLinearScaling, repeatTo } from '../../helpers/scaling.js';

/** The `filter` parameter sent for a caller's filter object. */
const sent = (filter: Record<string, string>) => worksSearchParams({ filter }).get('filter');

describe('a filter sent as given', () => {
  it.each<[Record<string, string>, string]>([
    [{ type: 'journal-article', 'has-abstract': 'true' }, 'type:journal-article,has-abstract:true'],
    [{ type: 'journal-article,type:book' }, 'type:journal-article,type:book'],
    [{ type: 'journal-article,' }, 'type:journal-article,'],
    [{ type: 'journal-article, type:book' }, 'type:journal-article, type:book'],
    // A piece with no colon is no title pair, however close it comes to one.
    [{ 'award.number': 'A,container-title&' }, 'award.number:A,container-title&'],
    // Crossref stores these three with the characters themselves, and matches them that way.
    [
      { doi: '10.1002/(sici)1097-0258(19990915/30)18:17/18<2353::aid-sim261>3.0.co;2-#' },
      'doi:10.1002/(sici)1097-0258(19990915/30)18:17/18<2353::aid-sim261>3.0.co;2-#',
    ],
    [{ 'award.number': 'R&D' }, 'award.number:R&D'],
    [
      {
        'license.url': 'https://scholar.google.co.id/citations?user=wxzwHfAAAAAJ&hl=id&authuser=3',
      },
      'license.url:https://scholar.google.co.id/citations?user=wxzwHfAAAAAJ&hl=id&authuser=3',
    ],
  ])('%j', (filter, expected) => {
    expect(sent(filter)).toBe(expected);
  });

  /**
   * Crossref refuses a filter with a piece that is no `key:value` pair, and its refusal quotes the
   * whole filter, so the caller reads back what they wrote.
   */
  it.each<[Record<string, string>, string]>([
    [
      { 'container-title': 'Astronomy & Astrophysics, Supplement' },
      'container-title:Astronomy & Astrophysics, Supplement',
    ],
    [
      {
        'container-title': 'Science & Justice',
        'from-created-date': '2025-06-01T10:00:00Z',
        'award.number': 'NNX,17',
      },
      'container-title:Science & Justice,from-created-date:2025-06-01T10:00:00Z,award.number:NNX,17',
    ],
    [
      { type: 'journal-article,', 'container-title': 'Science & Justice' },
      'type:journal-article,,container-title:Science & Justice',
    ],
  ])('%j, whose own comma has it refused', (filter, expected) => {
    expect(sent(filter)).toBe(expected);
  });

  it('is not what a comma ending the whole filter asks for, which Crossref reads past', () => {
    expect(sent({ type: 'journal-article', 'container-title': 'Science & Justice,' })).toBe(
      'type:journal-article,container-title:Science & Justice,container-title:Science &amp; Justice,',
    );
  });

  it('leaves the parameter out for an empty filter', () => {
    expect(sent({})).toBeNull();
  });
});

describe('a title filter whose value holds &, <, or >', () => {
  it.each([
    ['Science & Justice', 'Science &amp; Justice'],
    ['A < B > C', 'A &lt; B &gt; C'],
    ['http://isrctn.org/>', 'http://isrctn.org/&gt;'],
    ['R&D Management', 'R&amp;D Management'],
    ['Trailing &', 'Trailing &amp;'],
    // The ampersands a reference begins with stay; only the bare one is escaped.
    ['Law &amp; Order & Justice', 'Law &amp; Order &amp; Justice'],
    ['Caf&#233; & Bar', 'Caf&#233; &amp; Bar'],
    // `&D;` names no character, so its ampersand is one somebody typed.
    ['R&D; Reports', 'R&amp;D; Reports'],
    ['Physics: Theory & Practice', 'Physics: Theory &amp; Practice'],
  ])('sends %j beside the spelling Crossref stores', (given, stored) => {
    expect(sent({ 'container-title': given })).toBe(
      `container-title:${given},container-title:${stored}`,
    );
    expect(sent({ 'group-title': given })).toBe(`group-title:${given},group-title:${stored}`);
  });

  it.each([
    'Nature',
    'Science &amp; Justice',
    'http://isrctn.org/&gt;',
    'Women&#8217;s Health',
    'Women&#x2019;s Health',
    'Women’s Health',
    'Anales de Psicología – Suplemento',
  ])('sends %j as given', (title) => {
    expect(sent({ 'container-title': title })).toBe(`container-title:${title}`);
    expect(sent({ 'group-title': title })).toBe(`group-title:${title}`);
  });

  it('reads each pair of an OR value on its own', () => {
    expect(
      sent({
        'container-title':
          'Nature,container-title:Science & Justice,container-title:Astronomy &amp; Astrophysics,container-title:A<B',
      }),
    ).toBe(
      'container-title:Nature,container-title:Science & Justice,container-title:Science &amp; Justice,container-title:Astronomy &amp; Astrophysics,container-title:A<B,container-title:A&lt;B',
    );
  });

  it('reads a title pair written inside another value, and leaves that value alone', () => {
    expect(
      sent({ 'award.number': 'R&D,container-title:Science & Justice', type: 'journal-article' }),
    ).toBe(
      'award.number:R&D,container-title:Science & Justice,container-title:Science &amp; Justice,type:journal-article',
    );
  });
});

describe('a filter that takes a DOI', () => {
  /** Crossref compares a DOI character for character, so a pasted one matches only once read. */
  it.each<[string, string[]]>([
    [
      '10.1016/S0140-6736%2820%2931180-6',
      ['10.1016/S0140-6736%2820%2931180-6', '10.1016/S0140-6736(20)31180-6'],
    ],
    [
      'https://doi.org/10.1016/S0140-6736%2820%2931180-6',
      ['10.1016/S0140-6736%2820%2931180-6', '10.1016/S0140-6736(20)31180-6'],
    ],
    [
      'https://doi.org/10.1038/nature12373?utm=x',
      ['10.1038/nature12373?utm=x', '10.1038/nature12373'],
    ],
    ['10.1038/nature12373.', ['10.1038/nature12373.', '10.1038/nature12373']],
    ['<https://doi.org/10.1038/nature12373>', ['10.1038/nature12373']],
    ['10.1016%2Fj.cell.2016.01.043', ['10.1016/j.cell.2016.01.043']],
    ['https://dx.doi.org/10.1038/nature12373', ['10.1038/nature12373']],
    ['doi:10.1038/nature12373', ['10.1038/nature12373']],
    [' 10.1038/nature12373 ', ['10.1038/nature12373']],
  ])('sends %j as the DOI it names, typed spelling first', (given, spellings) => {
    expect(sent({ doi: given })).toBe(spellings.map((doi) => `doi:${doi}`).join(','));
    expect(sent({ updates: given })).toBe(spellings.map((doi) => `updates:${doi}`).join(','));
  });

  it.each([
    '10.1038/nature12373',
    '10.1016/S0140-6736(20)31180-6',
    // No DOI in it, so Crossref's refusal quotes what was typed.
    '10.1038',
    'nature12373',
    'https://example.org/10.1038/nature12373',
    // Decoded, its comma would end the pair and leave a piece Crossref refuses.
    '10.1000/a%2Cb',
  ])('sends %j as given', (doi) => {
    expect(sent({ doi })).toBe(`doi:${doi}`);
  });

  it('reads each pair of an OR value on its own, and no DOI under another key', () => {
    expect(
      sent({
        doi: '10.1038/nature12373,doi:https://doi.org/10.1000/a%28b%29',
        'relation.object': '10.1000/a%28b%29',
      }),
    ).toBe(
      'doi:10.1038/nature12373,doi:10.1000/a%28b%29,doi:10.1000/a(b),relation.object:10.1000/a%28b%29',
    );
  });
});

describe('a date bound', () => {
  it.each([
    ['2025-06-01T10:00:00Z', '2025-06-01T10:00:00'],
    ['2025-06-01T10:00:00.000Z', '2025-06-01T10:00:00'],
    ['2025-06-01T10:00:00.123456Z', '2025-06-01T10:00:00'],
    ['2025-06-01T10:00:00+00:00', '2025-06-01T10:00:00'],
    ['2025-06-01T10:00:00.123456+00:00', '2025-06-01T10:00:00'],
    ['2025-06-01T10:00:00.5', '2025-06-01T10:00:00'],
    // Crossref also reads a time given to the minute or the hour.
    ['2025-06-01T10:00Z', '2025-06-01T10:00'],
    ['2025-06-01T10Z', '2025-06-01T10'],
  ])('sends %j as %j', (given, expected) => {
    expect(sent({ 'from-created-date': given })).toBe(`from-created-date:${expected}`);
    expect(sent({ 'until-online-pub-date': given })).toBe(`until-online-pub-date:${expected}`);
    expect(sent({ 'from-event-start-date': given })).toBe(`from-event-start-date:${expected}`);
  });

  it.each([
    '2025',
    '2025-06',
    '2025-06-01',
    '2025-06-01T10:00:00',
    '2025-06-01T10:00:00+02:00',
    '2025-06-01T10:00:00.5+02:00',
    '2025-06-01T10:00:00-05:00',
    // Half a minute, not a fraction of a second: dropping it would move the bound.
    '2025-06-01T10:00.5Z',
    '2025-06-01Z',
    'last week',
  ])('sends %j as given', (value) => {
    expect(sent({ 'from-created-date': value })).toBe(`from-created-date:${value}`);
  });

  it('reads both bounds of a range written as one value', () => {
    expect(
      sent({
        'from-created-date': '2025-06-01T10:00:00Z,until-created-date:2025-06-02T10:00:00.250Z',
      }),
    ).toBe('from-created-date:2025-06-01T10:00:00,until-created-date:2025-06-02T10:00:00');
  });

  it('leaves a timestamp under any other key alone', () => {
    expect(sent({ 'award.number': '2025-06-01T10:00:00Z' })).toBe(
      'award.number:2025-06-01T10:00:00Z',
    );
  });
});

describe('a comma inside a filter value', () => {
  it.each([
    'Science, Technology, & Human Values',
    'Physics, Chemistry: A Journal',
    'Physics,Chemistry: A Journal',
    'journal-article, type:book',
    'journal-article,book',
    'journal-article,type:book,monograph',
    'NNX,17',
    'NNX,17:AB',
    'journal-article,',
  ])('is found in %j', (value) => {
    expect(hasCommaInValue({ type: 'book', 'award.number': value })).toBe(true);
  });

  it.each([
    'Nature',
    'journal-article,type:book',
    'NNX17,award.number:NNX18',
    '2025-01-01,until-created-date:2025-06-02T10:00:00',
    // A misspelled key is still a key: its own rejection says what to write.
    'journal-article,has_abstract:true',
    'journal-article,type:',
  ])('is not found in %j', (value) => {
    expect(hasCommaInValue({ type: value })).toBe(false);
  });
});

describe('the notice for a title filter that matched nothing', () => {
  const CONTAINER =
    'The container-title filter matches only a whole title exactly as Crossref stores it, letter case included; filter on issn, or pass queryContainerTitle, for a looser match.';
  const GROUP =
    "The group-title filter matches only a whole group title exactly as Crossref stores it, letter case included; crossref_get_work returns a work's own as groupTitle.";

  it.each<[Record<string, string> | undefined, string | undefined]>([
    [{ 'container-title': 'science' }, CONTAINER],
    [{ type: 'book', 'container-title': 'science' }, CONTAINER],
    [{ issn: '0028-0836,container-title:science' }, CONTAINER],
    [{ 'group-title': 'chemistry' }, GROUP],
    [{ 'group-title': 'chemistry', 'container-title': 'science' }, `${CONTAINER} ${GROUP}`],
    [{ type: 'book' }, undefined],
    [{ 'award.number': 'container-title:science' }, undefined],
    [{}, undefined],
    [undefined, undefined],
  ])('%j', (filter, expected) => {
    expect(exactTitleNotice(filter)).toBe(expected);
  });
});

describe('the cost of a long filter value', () => {
  it.each<[string, (size: number) => string]>([
    ['one unbroken word', (size) => `&${'a'.repeat(size - 1)}`],
    ['one word ending in a break', (size) => `&${'a'.repeat(size - 2)},`],
    ['ampersands throughout', (size) => repeatTo('&a', size)],
    ['commas throughout', (size) => repeatTo(',container-title:a & b', size)],
    ['digits throughout', (size) => repeatTo('&#1', size)],
  ])(
    'grows with its length for %s',
    (_name, make) => {
      expectLinearScaling(make, (value) => sent({ 'container-title': value }));
      expectLinearScaling(make, (value) => hasCommaInValue({ 'container-title': value }));
    },
    0,
  );

  it('grows with its length for a date bound', () => {
    expectLinearScaling(
      (size) => `2025-06-01T10:00:00.${'0'.repeat(size - 21)}x`,
      (value) => sent({ 'from-created-date': value }),
    );
    expectLinearScaling(
      (size) => repeatTo('from-date-date', size),
      (key) => sent({ [key]: '2025-06-01T10:00:00Z' }),
    );
  }, 0);
});
