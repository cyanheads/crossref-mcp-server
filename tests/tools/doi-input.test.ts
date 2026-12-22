/**
 * @fileoverview The DOI inputs four tools share: what each schema advertises and takes under either
 * setting of `CROSSREF_NORMALIZE_INPUTS`, the log record and counter for a value only the looser
 * pattern admits, and the notice for a DOI found under another spelling. What each spelling reads
 * as is tabled in doi.test.ts.
 * @module tests/tools/doi-input.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { metrics } from '@opentelemetry/api';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DOI_RETRY_TEXT,
  doiDescription,
  doiFormsText,
  doiSchema,
  funderDoiSchema,
  isNormalizeInputsEnabled,
  readDoi,
  readFunderDoi,
  respelledDoiNotice,
} from '@/mcp-server/tools/doi-input.js';
import { installFakeMeter } from '../helpers/meter.js';
import { expectLinearScaling, repeatWhole } from '../helpers/scaling.js';

afterEach(() => {
  vi.unstubAllEnvs();
  metrics.disable();
});

/** Forms every release has taken. */
const STRICT_DOIS = [
  '10.1038/nature12373',
  'https://doi.org/10.1038/nature12373',
  'http://dx.doi.org/10.1038/nature12373',
  'DOI:10.1038/nature12373',
  '10.1002/(SICI)1097-4571(199806)49:8<693::AID-ASI4>3.0.CO;2-O',
  'https://doi.org/10.1016/S0140-6736%2820%2931180-6?utm_source=x',
];
/** Forms only the looser pattern takes. */
const LOOSE_DOIS = [
  ' 10.1038/nature12373 ',
  '\u200b10.1038/nature12373',
  'DOI: 10.1038/nature12373',
  'DOI 10.1038/nature12373',
  '(10.1038/nature12373)',
  '<https://doi.org/10.1038/nature12373>',
  '“10.1038/nature12373”',
  'doi.org/10.1038/nature12373',
  'https://www.doi.org/10.1038/nature12373',
  'https://doi.org/10.1038%2Fnature12373',
  '10.1038%2fnature12373',
];
const NOT_DOIS = [
  '',
  'nature12373',
  '10.1038',
  'https://doi.org/10.1038/',
  'https://notdoi.org/10.1038/nature12373',
  'https://www.nature.com/articles/10.1038/nature12373',
  '10.1038/nature12373 and 10.1038/nature12374',
];

const STRICT_FUNDERS = [
  '100000001',
  '10.13039/100000001',
  'https://doi.org/10.13039/100000001',
  'doi:10.13039/100000001',
];
const LOOSE_FUNDERS = [
  ' 100000001 ',
  'DOI: 10.13039/100000001',
  'www.doi.org/10.13039/100000001',
  '<https://doi.org/10.13039/100000001>',
  'https://doi.org/10.13039%2F100000001',
];
const NOT_FUNDERS = [
  '',
  '  ',
  'NSF',
  'doi:100000001',
  'https://doi.org/100000001',
  '100000001.',
  '10.1038/100000001',
];

const SCHEMAS = [
  {
    name: 'doi',
    schema: doiSchema,
    strict: STRICT_DOIS,
    loose: LOOSE_DOIS,
    refused: NOT_DOIS,
    loosePattern: String.raw`10\.\d{4,9}(?:\/|%2[Ff])\S`,
    strictPattern: String.raw`^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:)?10\.\d{4,9}\/\S+$`,
  },
  {
    name: 'funder_doi',
    schema: funderDoiSchema,
    strict: STRICT_FUNDERS,
    loose: LOOSE_FUNDERS,
    refused: NOT_FUNDERS,
    loosePattern: String.raw`^\D*(?:10\.13039(?:\/|%2[Ff]))?\d+\D*$`,
    strictPattern: String.raw`^(?:(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:)?10\.13039\/)?\d+$`,
  },
];

describe('isNormalizeInputsEnabled', () => {
  it.each([
    [undefined, true],
    ['', true],
    [`\${user_config.normalizeInputs}`, true],
    ['yes', true],
    ['false', false],
    ['0', false],
    ['off', false],
    // Refused with the variable's name at startup; importing a tool must not throw first.
    ['not-a-bool', true],
  ])('reads %s as %s', (raw, expected) => {
    vi.stubEnv('CROSSREF_NORMALIZE_INPUTS', raw);
    expect(isNormalizeInputsEnabled()).toBe(expected);
  });
});

describe.each(SCHEMAS)('the $name schema', (row) => {
  it('advertises a plain string with the looser pattern by default', () => {
    expect(z.toJSONSchema(row.schema(), { io: 'input' })).toEqual({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'string',
      pattern: row.loosePattern,
    });
  });

  it('takes every form by default, each one admitted by the advertised pattern', () => {
    const advertised = new RegExp(row.loosePattern, 'u');
    for (const value of [...row.strict, ...row.loose]) {
      // Checked, never rewritten: the handler reads the argument as it was sent.
      expect(row.schema().safeParse(value), value).toEqual({ success: true, data: value });
      expect(value).toMatch(advertised);
    }
  });

  it('refuses what names no single identifier, with one message', () => {
    for (const value of row.refused) {
      const { success, error } = row.schema().safeParse(value);
      expect(success, value).toBe(false);
      expect(error?.issues, value).toHaveLength(1);
      expect(error?.issues[0]?.message).toMatch(/^(?:DOI must be "10\."|Funder DOI must be the)/);
    }
  });

  it('goes back to the strict pattern when normalizing is off', () => {
    vi.stubEnv('CROSSREF_NORMALIZE_INPUTS', 'false');
    const schema = row.schema();
    expect(z.toJSONSchema(schema, { io: 'input' })).toMatchObject({
      type: 'string',
      pattern: row.strictPattern,
    });
    for (const value of row.strict) expect(schema.safeParse(value).success, value).toBe(true);
    for (const value of [...row.loose, ...row.refused]) {
      expect(schema.safeParse(value).success, value).toBe(false);
    }
  });

  it.each<[string, (size: number) => string]>([
    ['one long value ending in a break', (size) => `10.13039/${repeatWhole('1', size - 10)}\n`],
    ['prefixes with no slash', (size) => repeatWhole('10.123456789 ', size)],
    ['breaks throughout', (size) => repeatWhole('1a\r\n', size)],
  ])(
    'checks %s in linear time',
    (_label, make) => {
      const schema = row.schema();
      expectLinearScaling(make, (value) => schema.safeParse(value));
    },
    0,
  );
});

describe('readDoi and readFunderDoi', () => {
  it('reads a form every release has taken with no log record or metric', () => {
    const adds = installFakeMeter();
    const info = vi.fn();
    const pasted = 'https://doi.org/10.1016/S0140-6736%2820%2931180-6';

    expect(readDoi('doi', pasted, { tool: 'crossref_get_work', log: { info } })).toEqual({
      doi: '10.1016/S0140-6736%2820%2931180-6',
      retryDoi: '10.1016/S0140-6736(20)31180-6',
    });
    expect(
      readFunderDoi('doi:10.13039/100000001', { tool: 'crossref_search_funders', log: { info } }),
    ).toBe('10.13039/100000001');
    expect(info).not.toHaveBeenCalled();
    expect(adds).toEqual([]);
  });

  it('logs and counts each value only the looser pattern admits', () => {
    const adds = installFakeMeter();
    const info = vi.fn();
    const citations = { tool: 'crossref_format_citations', log: { info } } as const;

    expect(readDoi('dois', 'DOI: 10.1038/nature12373', citations)).toEqual({
      doi: '10.1038/nature12373',
    });
    expect(readDoi('dois', '(10.1038/171737a0)', citations)).toEqual({ doi: '10.1038/171737a0' });
    expect(readFunderDoi(' 100000001', { tool: 'crossref_search_funders', log: { info } })).toBe(
      '100000001',
    );

    expect(info.mock.calls).toEqual([
      [
        'Read a DOI input from a pasted form',
        {
          tool: 'crossref_format_citations',
          param: 'dois',
          given: 'DOI: 10.1038/nature12373',
          read: '10.1038/nature12373',
        },
      ],
      [
        'Read a DOI input from a pasted form',
        {
          tool: 'crossref_format_citations',
          param: 'dois',
          given: '(10.1038/171737a0)',
          read: '10.1038/171737a0',
        },
      ],
      [
        'Read a DOI input from a pasted form',
        {
          tool: 'crossref_search_funders',
          param: 'funder_doi',
          given: ' 100000001',
          read: '100000001',
        },
      ],
    ]);
    // Bounded attributes only: the value never reaches the metric.
    const counted = (tool: string, param: string) => ({
      metric: 'crossref.doi_input.normalized',
      value: 1,
      attributes: { 'mcp.tool.name': tool, param },
    });
    expect(adds).toEqual([
      counted('crossref_format_citations', 'dois'),
      counted('crossref_format_citations', 'dois'),
      counted('crossref_search_funders', 'funder_doi'),
    ]);
  });
});

describe('respelledDoiNotice', () => {
  const A = { typed: '10.1016/S0140-6736%2820%2931180-6', found: '10.1016/S0140-6736(20)31180-6' };
  const B = { typed: '10.1038/171737a0.', found: '10.1038/171737a0' };

  it('names both spellings of one DOI', () => {
    expect(respelledDoiNotice([A])).toBe(
      'No Crossref record was found for 10.1016/S0140-6736%2820%2931180-6; it was found as 10.1016/S0140-6736(20)31180-6.',
    );
  });

  it('lists the pairs of several', () => {
    expect(respelledDoiNotice([A, B])).toBe(
      'No Crossref record was found for 2 DOIs as given; each was found as the DOI after its arrow: 10.1016/S0140-6736%2820%2931180-6 → 10.1016/S0140-6736(20)31180-6; 10.1038/171737a0. → 10.1038/171737a0.',
    );
  });

  it('has nothing to say about none', () => {
    expect(respelledDoiNotice([])).toBeUndefined();
  });
});

describe('the description text', () => {
  it('names the forms the schema takes under either setting', () => {
    expect(doiFormsText()).toContain('www.doi.org');
    vi.stubEnv('CROSSREF_NORMALIZE_INPUTS', 'false');
    expect(doiFormsText()).toBe(
      'A resolver-wrapped form ("https://doi.org/…", "https://dx.doi.org/…", "doi:…") is accepted and unwrapped.',
    );
    // The retry does not depend on the setting, so neither does the sentence about it.
    expect(doiDescription()).toContain(DOI_RETRY_TEXT);
  });
});
