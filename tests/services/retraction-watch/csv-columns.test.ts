/**
 * @fileoverview The streaming CSV reader, over ten records as Crossref publishes them and over the
 * forms CSV allows that the current file happens not to use. A chunk can end at any byte, so the
 * records are read split at every one of them.
 * @module tests/services/retraction-watch/csv-columns.test
 */

import { describe, expect, it } from 'vitest';
import { CsvColumnReader } from '@/services/retraction-watch/csv-columns.js';
import { CSV, REASONS } from '../../helpers/retraction-watch.js';
import { expectLinearScaling, repeatWhole } from '../../helpers/scaling.js';

const encode = (text: string) => new TextEncoder().encode(text);

/** Every pair `chunks` hold under two columns, in order. */
function pairs(
  chunks: Iterable<Uint8Array | string>,
  [key, value]: readonly [string, string] = ['id', 'why'],
): Array<[string, string]> {
  const read: Array<[string, string]> = [];
  const reader = new CsvColumnReader([key, value], ([k = '', v = '']) => read.push([k, v]));
  for (const chunk of chunks) reader.push(typeof chunk === 'string' ? encode(chunk) : chunk);
  reader.end();
  return read;
}

/** `bytes` cut into chunks of `size`. */
function* cut(bytes: Uint8Array, size: number) {
  for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size);
}

const COLUMNS = ['Record ID', 'Reason'] as const;
/** The published form of each list: every reason ended by a semicolon. */
const PUBLISHED = Object.keys(REASONS)
  .map((id): [string, string] => [
    id,
    `${id === '73537' ? ';' : ''}${REASONS[id]?.map((reason) => `${reason};`).join('')}`,
  ])
  .sort();

describe('the published records', () => {
  it('read whole', () => {
    expect(pairs([CSV], COLUMNS).sort()).toEqual(PUBLISHED);
  });

  it('read the same split in two at any byte', () => {
    for (let at = 1; at < CSV.length; at++) {
      const read = pairs([CSV.subarray(0, at), CSV.subarray(at)], COLUMNS).sort();
      if (JSON.stringify(read) !== JSON.stringify(PUBLISHED)) {
        expect(read, `split at byte ${at}`).toEqual(PUBLISHED);
      }
    }
  });

  it.each([1, 2, 3, 7, 1000])('read the same in chunks of %d bytes', (size) => {
    expect(pairs(cut(CSV, size), COLUMNS).sort()).toEqual(PUBLISHED);
  });

  it('give a quoted value with its commas, doubled quotes, and accents', () => {
    const institutions = new Map(pairs(cut(CSV, 1), ['Record ID', 'Institution']));
    expect(institutions.get('227')).toBe(
      'Department of Neurological and Visual Sciences, Section of Human Physiology, University of Verona; Operational units of Neurology Hospital Borgo Trento, Verona; Department of Psychology, University "La Sapienza" University and Research Centre of Neuropsychology, IRCCS, Saint Lucia Foundation, Rome, Italy',
    );
    const titles = new Map(pairs(cut(CSV, 1), ['Record ID', 'Title']));
    expect(titles.get('75037')).toBe(
      'Innovations beyond the Classical Framework in the Dual Space 𝔻3',
    );
    expect(titles.get('44587')).toBe('ℤ𝑝ℤ𝑝2-linear codes: rank and kernel');
  });

  it('refuse a body cut anywhere inside its last record', () => {
    const lastRecord = CSV.lastIndexOf(0x0a, CSV.length - 2) + 1;
    // A cut on either side of the last comma leaves every value of the record in place.
    for (let at = lastRecord + 1; at < CSV.length - 1; at++) {
      expect(() => pairs([CSV.subarray(0, at)], COLUMNS), `cut at byte ${at}`).toThrow(
        /^(CSV record 10 has \d+ values under a header of 21\.|The CSV body ends inside a quoted value\.)$/,
      );
    }
  });
});

describe('the forms CSV allows', () => {
  it.each<[string, string[], Array<[string, string]>]>([
    ['columns in another order', ['x,why,y,id\n1,a,2,7\n'], [['7', 'a']]],
    [
      'CRLF line endings',
      ['id,why\r\n1,a\r\n2,b\r\n'],
      [
        ['1', 'a'],
        ['2', 'b'],
      ],
    ],
    ['a CRLF split between chunks', ['id,why\r', '\n1,a\r', '\n'], [['1', 'a']]],
    [
      'CR line endings',
      ['id,why\r1,a\r2,b\r'],
      [
        ['1', 'a'],
        ['2', 'b'],
      ],
    ],
    [
      'no final line ending',
      ['id,why\n1,a\n2,b'],
      [
        ['1', 'a'],
        ['2', 'b'],
      ],
    ],
    [
      'blank lines',
      ['id,why\n\n1,a\n\n\n2,b\n\n'],
      [
        ['1', 'a'],
        ['2', 'b'],
      ],
    ],
    ['a line break inside quotes', ['id,n,why\n1,"a\nb\r\nc",z\n'], [['1', 'z']]],
    ['a kept value with line breaks', ['id,why\n1,"a\nb\r\nc"\n'], [['1', 'a\nb\r\nc']]],
    ['a kept value with commas', ['id,why\n1,"a,b"\n'], [['1', 'a,b']]],
    ['doubled quotes', ['id,why\n1,"a ""b"" c"\n'], [['1', 'a "b" c']]],
    ['a value of doubled quotes alone', ['id,why\n1,""""""\n'], [['1', '""']]],
    [
      'doubled quotes split between chunks',
      ['id,why\n1,"a "', '"b"', '" c"\n'],
      [['1', 'a "b" c']],
    ],
    ['an empty quoted value', ['id,why\n1,""\n'], [['1', '']]],
    ['an empty value', ['id,why\n1,\n'], [['1', '']]],
    ['quotes inside a value that opens without one', ['id,why\n1,a "b"\n'], [['1', 'a "b"']]],
    ['quoted column names', ['"id","why"\n1,a\n'], [['1', 'a']]],
    ['a byte-order mark', ['\ufeffid,why\n1,a\n'], [['1', 'a']]],
    ['a byte-order mark before a quoted name', ['\ufeff"id",why\n1,a\n'], [['1', 'a']]],
  ])('%s', (_form, chunks, expected) => {
    expect(pairs(chunks)).toEqual(expected);
  });

  it('any number of columns, in the order asked for', () => {
    const read: string[][] = [];
    const reader = new CsvColumnReader(['c', 'a', 'b'], (values) => read.push([...values]));
    reader.push(encode('a,x,b,c\n1,-,2,3\n4,-,,6\n'));
    reader.end();
    expect(read).toEqual([
      ['3', '1', '2'],
      ['6', '4', ''],
    ]);
  });

  it('a byte-order mark split between chunks', () => {
    expect(pairs(cut(encode('\ufeff"id",why\n1,a\n'), 1))).toEqual([['1', 'a']]);
  });

  it('a value longer than the reader first makes room for', () => {
    const long = 'é'.repeat(5000);
    expect(pairs(cut(encode(`id,why\n1,"${long}"\n2,b\n`), 999))).toEqual([
      ['1', long],
      ['2', 'b'],
    ]);
  });
});

describe('a body that is not the whole file', () => {
  it.each([
    ['nothing', ''],
    ['blank lines', '\n\r\n'],
    ['a header alone', 'id,why\n'],
  ])('%s has no records', (_body, text) => {
    expect(() => pairs([text])).toThrow('The CSV body has no records.');
  });

  it.each([
    ['one column', 'id,because\n1,a\n', '"why"'],
    ['the other column', 'ID,why\n1,a\n', '"id"'],
    ['both, in an HTML page', '<!DOCTYPE html>\n<html lang="en">\n', '"id", "why"'],
  ])('lacks %s', (_body, text, missing) => {
    expect(() => pairs([text])).toThrow(`The CSV header lacks ${missing}.`);
  });

  it.each([
    ['fewer', 'id,why,n\n1,a,x\n2,b\n', 'CSV record 2 has 2 values under a header of 3.'],
    ['more', 'id,why\n1,a,x\n', 'CSV record 1 has 3 values under a header of 2.'],
  ])('has a record with %s values than its header', (_more, text, message) => {
    expect(() => pairs([text])).toThrow(message);
  });

  it('ends inside a quoted value', () => {
    expect(() => pairs(['id,why\n1,a\n2,"b\n3,c\n'])).toThrow(
      'The CSV body ends inside a quoted value.',
    );
  });
});

describe('the time it takes', () => {
  /** Read whatever `text` holds, to the error a body of no shape ends in. */
  const read = (text: string) => {
    try {
      pairs([text]);
    } catch {
      // Only the time matters here.
    }
  };
  const HEAD = 'id,why\n';

  it.each<[string, (size: number) => string]>([
    ['one long line ending in a break', (n) => `${HEAD}1,${'a'.repeat(n - 10)}\n`],
    ['breaks throughout', (n) => HEAD + repeatWhole('1,a\n', n - HEAD.length)],
    ['blank lines', (n) => HEAD + '\n'.repeat(n - HEAD.length)],
    ['breaks throughout a quoted value', (n) => `${HEAD}1,"${'\n'.repeat(n - 12)}"\n`],
    ['a quote never closed', (n) => `${HEAD}1,"${repeatWhole('a,\n', n - 10)}`],
    ['doubled quotes', (n) => `${HEAD}1,"${repeatWhole('""', n - 12)}"\n`],
    ['commas', (n) => HEAD + ','.repeat(n - HEAD.length)],
    ['a header of commas', (n) => ','.repeat(n)],
  ])('grows with the length of %s', { timeout: 0 }, (_shape, make) => {
    expectLinearScaling(make, read);
  });

  it('grows with the length of a value read a byte at a time', { timeout: 0 }, () => {
    expectLinearScaling(
      (n) => `${HEAD}1,"${'a'.repeat(n - 12)}"\n`,
      (text) => pairs(cut(encode(text), 1)),
    );
  });
});
