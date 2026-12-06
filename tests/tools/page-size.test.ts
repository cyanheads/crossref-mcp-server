/**
 * @fileoverview The page-size clamp and `CROSSREF_CLAMP_LIMITS` posture: by default oversized
 * values above a per-call cap are clamped with a notice, a structured `info` log, and a bounded
 * OTel counter; when `CROSSREF_CLAMP_LIMITS=false`, each input advertises its cap as `maximum`
 * and rejects values above it at schema validation.
 * @module tests/tools/page-size.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { type Attributes, type MeterProvider, metrics } from '@opentelemetry/api';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { allToolDefinitions } from '@/mcp-server/tools/definitions/index.js';
import {
  type ClampParamName,
  type ClampToolName,
  clampPageSize,
  GET_REFERENCES_LIMIT_CAP,
  GET_WORK_LIMIT_CAP,
  isClampLimitsEnabled,
  ROWS_CEILING,
  SEARCH_WORKS_AUTHOR_LIMIT_CAP,
  SEARCH_WORKS_OPT_IN_ROWS_CAP,
  SEARCH_WORKS_ROWS_CAP,
} from '@/mcp-server/tools/page-size.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  metrics.disable();
});

/**
 * Each cap is sized on one caller surface — `structuredContent`, the heavier on every page
 * measured — at Crossref's page maximum where the heaviest page measured there stays near 1 MB,
 * otherwise at the largest round size where it does.
 */
describe('page-size caps', () => {
  it.each([
    ['crossref_search_works rows with abstract or author selected', SEARCH_WORKS_ROWS_CAP, 500],
    [
      'crossref_search_works rows with funder, license, or link selected',
      SEARCH_WORKS_OPT_IN_ROWS_CAP,
      200,
    ],
    ['crossref_search_works authorLimit', SEARCH_WORKS_AUTHOR_LIMIT_CAP, 500],
    ['crossref_get_work limit', GET_WORK_LIMIT_CAP, 10_000],
    ['crossref_get_references limit', GET_REFERENCES_LIMIT_CAP, 4000],
    ['the rows cap on light searches', ROWS_CEILING, 1000],
  ])('%s is %d', (_label, actual, expected) => {
    expect(actual).toBe(expected);
  });
});

describe('isClampLimitsEnabled', () => {
  it.each([undefined, '', `\${user_config.clampLimits}`, 'true', '1', 'yes'])(
    'returns true for %s',
    (raw) => {
      vi.stubEnv('CROSSREF_CLAMP_LIMITS', raw);
      expect(isClampLimitsEnabled()).toBe(true);
    },
  );

  it.each(['false', '0', 'no', 'off', 'disabled'])('returns false for %s', (raw) => {
    vi.stubEnv('CROSSREF_CLAMP_LIMITS', raw);
    expect(isClampLimitsEnabled()).toBe(false);
  });

  it('falls back to true without throwing when CROSSREF_CLAMP_LIMITS is malformed', () => {
    vi.stubEnv('CROSSREF_CLAMP_LIMITS', 'not-a-bool');
    expect(() => isClampLimitsEnabled()).not.toThrow();
    expect(isClampLimitsEnabled()).toBe(true);
  });
});

describe('clampPageSize', () => {
  function installFakeMeter() {
    const adds: Array<{ metric: string; value: number; attributes?: Attributes | undefined }> = [];
    const provider: MeterProvider = {
      getMeter: () =>
        ({
          createCounter: (name: string) => ({
            add: (value: number, attributes?: Attributes) => {
              adds.push({ metric: name, value, attributes });
            },
          }),
        }) as ReturnType<MeterProvider['getMeter']>,
    };
    metrics.setGlobalMeterProvider(provider);
    return adds;
  }

  it.each([
    ['below the cap', 1, 500],
    ['one under the cap', 499, 500],
    ['at the cap', 500, 500],
    ['at the largest cap', 10_000, 10_000],
  ])('passes a value %s through with no notice, log, or metric', (_label, requested, cap) => {
    const adds = installFakeMeter();
    const info = vi.fn();
    expect(
      clampPageSize('rows', requested, cap, {
        tool: 'crossref_search_works',
        log: { info },
      }),
    ).toEqual({ value: requested });
    expect(info).not.toHaveBeenCalled();
    expect(adds).toEqual([]);
  });

  it.each<[ClampToolName, ClampParamName, number, number]>([
    ['crossref_search_works', 'rows', 501, 500],
    ['crossref_search_works', 'rows', 1500, 1000],
    ['crossref_search_journals', 'rows', 2000, 1000],
    ['crossref_search_funders', 'rows', 2000, 1000],
    ['crossref_search_works', 'authorLimit', 200_000, 500],
    ['crossref_get_work', 'limit', 200_000, 10_000],
    ['crossref_get_references', 'limit', 200_000, 4000],
  ])(
    'cuts %s %s %d to %d, logs structured fields, and increments a bounded counter',
    (tool, param, requested, cap) => {
      const adds = installFakeMeter();
      const info = vi.fn();

      expect(clampPageSize(param, requested, cap, { tool, log: { info } })).toEqual({
        value: cap,
        notice: `${param} ${requested} is above the per-call cap of ${cap}, so ${cap} was applied.`,
      });

      expect(info).toHaveBeenCalledTimes(1);
      expect(info).toHaveBeenCalledWith('Clamped page-size input to per-call cap', {
        tool,
        param,
        requested,
        applied: cap,
      });

      expect(adds).toEqual([
        {
          metric: 'crossref.page_size.clamped',
          value: 1,
          attributes: { 'mcp.tool.name': tool, param },
        },
      ]);
      // Cardinality guard: requested values never enter metric attributes.
      expect(adds[0]?.attributes).not.toHaveProperty('requested');
    },
  );
});

/**
 * The six page-size inputs: tool, input, minimum accepted integer, per-call caps named in the
 * description, schema maximum when `CROSSREF_CLAMP_LIMITS=false`, and unchanged default.
 */
const PAGE_SIZE_INPUTS = [
  {
    tool: 'crossref_search_works',
    field: 'rows',
    floor: 0,
    caps: [500, 200, 1000],
    strictMax: 1000,
    fallback: 20,
  },
  {
    tool: 'crossref_search_journals',
    field: 'rows',
    floor: 1,
    caps: [1000],
    strictMax: 1000,
    fallback: 10,
  },
  {
    tool: 'crossref_search_funders',
    field: 'rows',
    floor: 1,
    caps: [1000],
    strictMax: 1000,
    fallback: 10,
  },
  {
    tool: 'crossref_search_works',
    field: 'authorLimit',
    floor: 1,
    caps: [500],
    strictMax: 500,
    fallback: 25,
  },
  {
    tool: 'crossref_get_work',
    field: 'limit',
    floor: 1,
    caps: [10_000],
    strictMax: 10_000,
    fallback: 25,
  },
  {
    tool: 'crossref_get_references',
    field: 'limit',
    floor: 1,
    caps: [4000],
    strictMax: 4000,
    fallback: 100,
  },
] as const;

const REQUIRED: Record<string, Record<string, unknown>> = {
  crossref_search_works: { query: 'CRISPR' },
  crossref_search_journals: { query: 'Nature' },
  crossref_search_funders: { query: 'National Science Foundation' },
  crossref_get_work: { doi: '10.1038/nature12373' },
  crossref_get_references: { doi: '10.1038/nature12373' },
};

function definitionOf(name: string, definitions = allToolDefinitions) {
  const definition = definitions.find((d) => d.name === name);
  if (!definition) throw new Error(`${name} is not registered`);
  return definition;
}

describe.each(PAGE_SIZE_INPUTS)('$tool $field schema (default clamp mode)', (input) => {
  const { tool, field, floor, caps, strictMax, fallback } = input;
  const [cap] = caps;
  const definition = definitionOf(tool);

  it(`states its per-call caps of ${caps.join(' and ')} and clamp notice in its description`, () => {
    const schema = z.toJSONSchema(definition.input, { io: 'input' }) as {
      properties: Record<string, { description?: string }>;
    };
    const description = schema.properties[field]?.description ?? '';
    for (const each of caps) expect(description).toContain(`${floor}–${each}`);
    expect(description).toContain(`${cap} and says so in notice`);
    expect(description).not.toContain('100000');
  });

  it(`advertises an unbounded integer from ${floor} with its default unchanged`, () => {
    const schema = z.toJSONSchema(definition.input, { io: 'input' }) as {
      properties: Record<string, Record<string, unknown>>;
      required?: string[];
    };
    expect(schema.properties[field]).toMatchObject({
      type: 'integer',
      minimum: floor,
      maximum: Number.MAX_SAFE_INTEGER,
      default: fallback,
    });
    expect(schema.required ?? []).not.toContain(field);
  });

  it.each([floor - 1, -5, 2.5])(`still refuses invalid ${field} %s`, (value) => {
    expect(definition.input.safeParse({ ...REQUIRED[tool], [field]: value }).success).toBe(false);
  });

  it.each([strictMax, strictMax + 1, 200_000])(
    `accepts oversized ${field} %d so the handler clamps it`,
    (value) => {
      const parsed = definition.input.safeParse({ ...REQUIRED[tool], [field]: value });
      expect(parsed.success).toBe(true);
      expect((parsed.data as Record<string, unknown>)[field]).toBe(value);
    },
  );
});

describe('CROSSREF_CLAMP_LIMITS=false strict schema rejection', () => {
  it.each(PAGE_SIZE_INPUTS)(
    '$tool $field advertises maximum $strictMax and rejects above it',
    async ({ tool, field, floor, strictMax, fallback }) => {
      vi.resetModules();
      vi.stubEnv('CROSSREF_CLAMP_LIMITS', 'false');
      const { allToolDefinitions: strictTools } = await import(
        '@/mcp-server/tools/definitions/index.js'
      );
      const definition = definitionOf(tool, strictTools);

      const schema = z.toJSONSchema(definition.input, { io: 'input' }) as {
        additionalProperties?: boolean;
        properties: Record<string, Record<string, unknown>>;
      };
      expect(schema.additionalProperties).toBe(false);
      expect(schema.properties[field]).toMatchObject({
        type: 'integer',
        minimum: floor,
        maximum: strictMax,
        default: fallback,
      });

      expect(
        definition.input.safeParse({ ...REQUIRED[tool], [field]: strictMax + 1 }).success,
      ).toBe(false);
      const atMax =
        tool === 'crossref_search_works' && field === 'rows'
          ? { ...REQUIRED[tool], fields: ['DOI'], [field]: strictMax }
          : { ...REQUIRED[tool], [field]: strictMax };
      expect(definition.input.safeParse(atMax).success).toBe(true);
    },
  );
});
