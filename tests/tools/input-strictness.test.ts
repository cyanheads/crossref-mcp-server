/**
 * @fileoverview The argument contract every tool advertises, and what happens to an argument
 * it never declared. Both are framework behavior rather than anything this server writes, and
 * both are wire-visible: `tools/list` publishes the schema a client validates against, and an
 * undeclared key is refused by name instead of being silently dropped on the way to the handler.
 * A tool that ever needs an open argument set opts out explicitly, and this file is what fails
 * when one is opened by accident. The keys a tool declares as aliases are the exception that
 * proves it: `crossref_search_works` takes Crossref's own parameter names, and a tool that returns
 * one list takes either name the tools here give its page size, each rewritten to the declared key
 * before strict validation, so they reach the handler without being advertised.
 * @module tests/tools/input-strictness.test
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createFetchMock, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { blockText } from '../helpers/content.js';
import {
  entityList,
  singleRecord,
  type ToolResult,
  textOf,
  workList,
} from '../helpers/crossref-responses.js';

vi.mock('@/config/server-config.js', () => ({
  getServerConfig: vi.fn().mockReturnValue({
    mailto: 'test@example.com',
    baseUrl: 'https://api.crossref.test',
    timeoutMs: 10_000,
  }),
}));

import {
  allToolDefinitions,
  getReferencesTool,
  getWorkTool,
  searchFundersTool,
  searchJournalsTool,
  searchWorksTool,
} from '@/mcp-server/tools/definitions/index.js';
import { initCrossrefService } from '@/services/crossref/crossref-service.js';

/** The advertised bytes: what a client reads out of `tools/list` for one tool. */
function advertisedInputSchema(definition: (typeof allToolDefinitions)[number]) {
  return z.toJSONSchema(definition.input, { io: 'input' }) as {
    $schema?: string;
    type?: string;
    additionalProperties?: boolean;
    properties?: Record<string, unknown>;
    required?: string[];
  };
}

/** A key no tool declares, distinctive enough to find in whichever surface reports it. */
const UNDECLARED_KEY = 'crossrefUndeclaredProbe';

/**
 * One set of arguments per tool that satisfies its required fields, so the only thing left
 * to fail on is the probe key. A tool whose required set grows fails here, loudly, rather
 * than passing on an input error it was never meant to raise.
 */
const VALID_INPUT: Record<string, Record<string, unknown>> = {
  crossref_get_work: { doi: '10.1038/nature12373' },
  crossref_get_references: { doi: '10.1038/nature12373' },
  crossref_get_member: { member_id: 297 },
  crossref_get_prefix: { prefix: '10.1038' },
  crossref_search_works: { query: 'CRISPR' },
  crossref_search_journals: { query: 'Nature' },
  crossref_search_funders: { query: 'National Science Foundation' },
  crossref_format_citations: { dois: ['10.1038/171737a0'], format: 'bibtex' },
};

describe('the argument contract every tool advertises', () => {
  it('covers every registered tool, so a new one cannot skip this file', () => {
    expect(Object.keys(VALID_INPUT).sort()).toEqual(allToolDefinitions.map((d) => d.name).sort());
  });

  for (const definition of allToolDefinitions) {
    it(`${definition.name} advertises a closed 2020-12 object`, () => {
      const schema = advertisedInputSchema(definition);

      expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
      expect(schema.type).toBe('object');
      // The half a client acts on: any key outside `properties` is not accepted.
      expect(schema.additionalProperties).toBe(false);
      expect(Object.keys(schema.properties ?? {}).length).toBeGreaterThan(0);
    });

    it(`${definition.name} refuses an undeclared argument on both surfaces`, async () => {
      const result = await runToolContract(definition, {
        ...VALID_INPUT[definition.name],
        [UNDECLARED_KEY]: 'ignored',
      } as never);

      expect(result.isError).toBe(true);

      // structuredContent: the failure envelope, classified as caller input rather than
      // an upstream or internal fault, and naming the key it refused.
      const error = (
        result.structuredContent as {
          error?: { code?: number; message?: string; data?: { reason?: string } };
        }
      ).error;
      /**
       * `InvalidParams` rather than `ValidationError`: an argument rejection goes through
       * `parseToolArguments`, the same call the production handler factory makes, so this is
       * the code, message, and text a client actually receives. `reason` is what a client
       * branches on — it separates a malformed call from every upstream failure this server
       * declares, which share the envelope but not the caller's next move.
       */
      expect(error?.code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(error?.data?.reason).toBe('invalid_arguments');
      expect(error?.message).toContain(UNDECLARED_KEY);

      /**
       * content[]: a text-only client reads the same refusal, naming the same key. Asserted
       * by containment — the framework appends a synthesized `Recovery:` line and closes the
       * block with the reason and retryability, so the text is a superset of the refusal
       * rather than a fixed string.
       */
      const text = blockText(result.content?.[0]);
      expect(text).toContain(UNDECLARED_KEY);
      expect(text).toContain('invalid_arguments');
    });
  }

  /**
   * Every count and position these tools take is a whole number upstream: Crossref refuses a
   * fractional `rows` as an unstructured 400. Advertising `integer` puts that on the schema a
   * client validates against, and refuses the value before any request is made.
   */
  it('advertises every numeric argument as an integer', () => {
    for (const definition of allToolDefinitions) {
      const properties = advertisedInputSchema(definition).properties ?? {};
      for (const [name, property] of Object.entries(properties)) {
        expect((property as { type?: string }).type, `${definition.name}.${name}`).not.toBe(
          'number',
        );
      }
    }
  });

  it.each([
    ['crossref_search_works', 'rows'],
    ['crossref_search_works', 'offset'],
    ['crossref_search_journals', 'rows'],
    ['crossref_search_funders', 'rows'],
  ])('%s refuses a fractional %s on both surfaces', async (name, field) => {
    const definition = allToolDefinitions.find((d) => d.name === name);
    if (!definition) throw new Error(`${name} is not registered`);
    const property = advertisedInputSchema(definition).properties?.[field] as
      | { type?: string }
      | undefined;
    expect(property?.type).toBe('integer');

    const result = await runToolContract(definition, {
      ...VALID_INPUT[name],
      [field]: 1.5,
    } as never);

    expect(result.isError).toBe(true);
    const error = (
      result.structuredContent as { error?: { code?: number; data?: { reason?: string } } }
    ).error;
    expect(error?.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(error?.data?.reason).toBe('invalid_arguments');
    const text = blockText(result.content?.[0]);
    expect(text).toContain(field);
    expect(text).toContain('invalid_arguments');
  });

  /**
   * The other half of strictness: it bounds only what was never declared. An optional field
   * left out is still a valid call, and no upstream request is needed to prove it — a schema
   * rejection never reaches the handler, so this asserts the absence of that rejection.
   */
  it('accepts a call that omits every optional argument', () => {
    for (const definition of allToolDefinitions) {
      const parsed = definition.input.safeParse(VALID_INPUT[definition.name]);
      expect(parsed.success, definition.name).toBe(true);
    }
  });
});

/**
 * Crossref's REST API names the field selection `select` and the field queries `query.title`
 * and its siblings — the names this server sends upstream. A caller who knows that API sends
 * them, and each reaches the handler as the declared key, through the real service behind a
 * fetch fake so the request that leaves the server is the observable.
 */
describe('crossref_search_works accepts Crossref parameter names', () => {
  const http = createFetchMock();
  const WORKS = /^https:\/\/api\.crossref\.test\/works\?/;

  beforeEach(() => {
    http.reset();
    http.install();
    initCrossrefService();
    http.route({
      match: WORKS,
      respond: () =>
        workList([{ DOI: '10.1038/s41586-020-2649-2', title: ['Array programming with NumPy'] }]),
    });
  });

  afterEach(() => {
    http.restore();
  });

  /** The query string of the one request the call made. */
  function sent(): URLSearchParams {
    expect(http.calls).toHaveLength(1);
    return new URL(http.calls[0]?.request.url ?? '').searchParams;
  }

  /** The failure envelope on structuredContent, and the refusal text on content[]. */
  function refusal(result: ToolResult) {
    expect(result.isError).toBe(true);
    const error = (
      result.structuredContent as {
        error?: { code?: number; message?: string; data?: { reason?: string } };
      }
    ).error;
    expect(error?.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(error?.data?.reason).toBe('invalid_arguments');
    expect(http.calls).toHaveLength(0);
    return { structured: JSON.stringify(error), text: textOf(result) };
  }

  it('reaches the handler as fields when the selection is sent as select', async () => {
    const result = await runToolContract(searchWorksTool, {
      query: 'array programming with numpy',
      rows: 2,
      select: ['DOI', 'title', 'container-title'],
    } as never);

    expect(result.isError).toBeFalsy();
    expect(sent().get('select')).toBe('DOI,title,container-title');
    expect((result.structuredContent as { works: { title?: string }[] }).works).toEqual([
      { doi: '10.1038/s41586-020-2649-2', title: 'Array programming with NumPy' },
    ]);
    expect(textOf(result)).toContain('### Array programming with NumPy');
  });

  it.each([
    ['query.bibliographic', 'queryBibliographic'],
    ['query.title', 'queryTitle'],
    ['query.author', 'queryAuthor'],
    ['query.contributor', 'queryContributor'],
    ['query.container-title', 'queryContainerTitle'],
  ])('reaches the handler as %s → %s, and is sent upstream under that name', async (alias) => {
    const result = await runToolContract(searchWorksTool, {
      [alias]: 'Array programming with NumPy',
      rows: 1,
    } as never);

    expect(result.isError).toBeFalsy();
    expect(sent().get(alias)).toBe('Array programming with NumPy');
    expect(textOf(result)).toContain('### Array programming with NumPy');
  });

  it.each([
    ['select', 'fields', ['DOI']],
    ['query.title', 'queryTitle', 'NumPy'],
    ['query.container-title', 'queryContainerTitle', 'Nature'],
  ])(
    'refuses %s sent beside %s, naming it an alias on both surfaces',
    async (alias, target, value) => {
      const result = await runToolContract(searchWorksTool, {
        [alias]: value,
        [target]: value,
      } as never);

      const { structured, text } = refusal(result);
      const hint = `${alias} is an alias of ${target}; send one of them, not both.`;
      expect(structured).toContain(hint);
      expect(text).toContain(hint);
    },
  );

  it('reports an invalid select entry at its fields position', async () => {
    const result = await runToolContract(searchWorksTool, {
      query: 'q',
      select: ['DOI', 'reference'],
    } as never);

    const { structured, text } = refusal(result);
    for (const surface of [structured, text]) {
      expect(surface).toContain('fields.1');
      expect(surface).toContain('Validated select as fields.');
    }
  });

  it('refuses a comma-joined select exactly as it refuses the same string sent as fields', async () => {
    const asSelect = refusal(
      await runToolContract(searchWorksTool, { query: 'q', select: 'DOI,title' } as never),
    );
    const asFields = refusal(
      await runToolContract(searchWorksTool, { query: 'q', fields: 'DOI,title' } as never),
    );

    expect(asSelect.text).toContain('fields');
    expect(asSelect.text.replace(' Validated select as fields.', '')).toBe(asFields.text);
  });

  /**
   * `facets` is a record keyed by Crossref's facet names. The framework repairs one JSON-string
   * layer, so a stringified object reaches the handler as the object. The value's union accepts
   * a string ("*"), so the framework never repairs a count spelled as one; the schema takes a
   * decimal-integer string itself, and the handler sends it as the number it spells.
   */
  describe('the facets argument', () => {
    function facetSent(): string | null {
      return sent().get('facet');
    }

    it('advertises the 21 facet names and the 2 aliases as its keys, and no ceiling on a count', () => {
      const facets = advertisedInputSchema(searchWorksTool).properties?.facets as {
        type?: string;
        propertyNames?: { enum?: string[] };
        additionalProperties?: { anyOf?: Array<Record<string, unknown>> };
      };

      expect(facets.type).toBe('object');
      expect(facets.propertyNames?.enum).toHaveLength(23);
      expect(facets.propertyNames?.enum).toEqual(
        expect.arrayContaining(['published', 'publisher-name', 'funder-doi', 'type', 'publisher']),
      );
      const count = facets.additionalProperties?.anyOf?.find((branch) => branch.type === 'integer');
      // A count above 1000 is clamped with a notice, so the only bound is an integer's own.
      expect(count).toMatchObject({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
      // A count spelled as a string is advertised by the pattern it must match.
      expect(facets.additionalProperties?.anyOf).toContainEqual(
        expect.objectContaining({ type: 'string', pattern: '^[1-9]\\d*$' }),
      );
    });

    it('reaches the handler as an object when sent as a JSON string', async () => {
      const result = await runToolContract(searchWorksTool, {
        query: 'q',
        facets: '{"published":"*","publisher-name":10}',
      } as never);

      expect(result.isError).toBeFalsy();
      expect(facetSent()).toBe('published:*,publisher-name:10');
    });

    it.each([
      ['a count spelled as a string', { published: '10', 'type-name': '*' }],
      ['the same inside a JSON string', '{"published":"10","type-name":"*"}'],
    ])('sends %s as the number it spells', async (_label, facets) => {
      const result = await runToolContract(searchWorksTool, { query: 'q', facets } as never);

      expect(result.isError).toBeFalsy();
      expect(facetSent()).toBe('published:10,type-name:*');
      expect(result.structuredContent).not.toHaveProperty('notice');
    });

    it('clamps a count spelled as a string above 1000, naming it as the number', async () => {
      const result = await runToolContract(searchWorksTool, {
        query: 'q',
        facets: { affiliation: '1500' },
      } as never);

      expect(facetSent()).toBe('affiliation:1000');
      const notice =
        'facets.affiliation 1500 is above the 1000 values Crossref returns per facet, so 1000 was applied.';
      expect((result.structuredContent as { notice?: string }).notice).toBe(notice);
      expect(textOf(result)).toContain(notice);
    });

    it.each([
      ['an unlisted facet name', { 'not-a-facet': '*' }, 'not-a-facet'],
      ['a count of 0', { published: 0 }, 'facets.published'],
      ['"0"', { published: '0' }, 'facets.published'],
      ['a negative count spelled as a string', { published: '-5' }, 'facets.published'],
      ['a fraction spelled as a string', { published: '1.5' }, 'facets.published'],
      ['a count with a leading zero', { published: '010' }, 'facets.published'],
      ['a word', { published: 'all' }, 'facets.published'],
      ['a filter value under type', { type: 'journal-article' }, 'facets.type:'],
      ['a fraction inside a JSON string', '{"published":"2.5"}', 'facets'],
    ])('refuses %s before any request, naming it', async (_label, facets, named) => {
      const result = await runToolContract(searchWorksTool, { query: 'q', facets } as never);

      const { structured, text } = refusal(result);
      expect(structured).toContain(named);
      expect(text).toContain(named);
    });

    it.each([
      ['type', { type: '*' }, 'type-name:*', ['type-name']],
      ['publisher', { publisher: 10 }, 'publisher-name:10', ['publisher-name']],
      ['type inside a JSON string', '{"type":"10"}', 'type-name:10', ['type-name']],
      [
        'both beside a listed name, in the order sent',
        { publisher: 5, published: '*', type: '*' },
        'publisher-name:5,published:*,type-name:*',
        ['publisher-name', 'published', 'type-name'],
      ],
    ])('reads %s as the facet it names', async (_label, facets, facet, names) => {
      http.reset();
      http.route({
        match: WORKS,
        respond: () =>
          Response.json({
            status: 'ok',
            message: {
              'total-results': 3,
              items: [],
              facets: Object.fromEntries(
                names.map((name) => [name, { 'value-count': 1, values: { [`a ${name}`]: 3 } }]),
              ),
            },
          }),
      });
      const result = await runToolContract(searchWorksTool, {
        query: 'q',
        rows: 0,
        facets,
      } as never);

      expect(result.isError).toBeFalsy();
      expect(facetSent()).toBe(facet);
      expect(result.structuredContent).toMatchObject({
        facets: names.map((name) => ({ name, values: [{ value: `a ${name}`, count: 3 }] })),
      });
      for (const name of names) expect(textOf(result)).toContain(`**Facet:** ${name} — 1 value`);
    });

    it.each([
      ['type', 'type-name'],
      ['publisher', 'publisher-name'],
    ])('refuses %s beside %s, naming both', async (alias, name) => {
      const result = await runToolContract(searchWorksTool, {
        query: 'q',
        facets: { [alias]: '*', [name]: 10 },
      } as never);

      const { structured, text } = refusal(result);
      const hint = `${alias} is read as ${name}; send one of them, not both.`;
      expect(structured).toContain(hint);
      expect(text).toContain(hint);
    });

    it.each([
      ['a string', 'published', 'Send facets as a record, not a string.'],
      ['a list of names', ['type'], 'Send facets as a record, not an array.'],
    ])('refuses %s, saying what to send', async (_label, facets, hint) => {
      const result = await runToolContract(searchWorksTool, { query: 'q', facets } as never);

      const { structured, text } = refusal(result);
      expect(structured).toContain(hint);
      expect(text).toContain(hint);
    });

    it('lists every facet name in its description', () => {
      const facets = advertisedInputSchema(searchWorksTool).properties?.facets as {
        description?: string;
        propertyNames?: { enum?: string[] };
      };
      for (const name of facets.propertyNames?.enum ?? []) {
        expect(facets.description).toMatch(new RegExp(`(?<![\\w-])${name}(?![\\w-])`));
      }
    });

    it('never sends a __proto__ key, which reaches the handler as no facet at all', async () => {
      const result = await runToolContract(searchWorksTool, {
        query: 'q',
        facets: JSON.parse('{"__proto__":"*","published":"*"}'),
      } as never);

      expect(result.isError).toBeFalsy();
      expect(facetSent()).toBe('published:*');
    });
  });

  it('advertises the same inputSchema with and without the aliases', () => {
    const { inputAliases, ...definition } = searchWorksTool;
    expect(Object.keys(inputAliases ?? {})).toEqual([
      'select',
      'query.bibliographic',
      'query.title',
      'query.author',
      'query.contributor',
      'query.affiliation',
      'query.container-title',
      'limit',
    ]);
    const without = tool(definition.name, definition);

    const advertised = JSON.stringify(advertisedInputSchema(searchWorksTool));
    expect(advertised).toBe(JSON.stringify(advertisedInputSchema(without)));
    for (const alias of Object.keys(inputAliases ?? {})) {
      expect(Object.keys(advertisedInputSchema(searchWorksTool).properties ?? {})).not.toContain(
        alias,
      );
    }
  });
});

/**
 * The search tools size their page with `rows`, as Crossref does, and `crossref_get_references`
 * with `limit`. A tool that returns one list has one page size, so either name reaches it.
 */
describe('a page size sent under the name another tool gives it', () => {
  const http = createFetchMock();
  const JOURNALS = Array.from({ length: 12 }, (_, i) => ({ title: `Journal ${i}`, ISSN: [] }));

  beforeEach(() => {
    http.reset();
    http.install();
    initCrossrefService();
    http.route(
      {
        match: /^https:\/\/api\.crossref\.test\/(journals|funders)\?/,
        respond: () => entityList(JOURNALS.slice(0, 2), 12),
      },
      {
        match: /\/works\?/,
        respond: () => workList([{ DOI: '10.1000/a', title: ['A'] }], 40),
      },
      {
        match: /\/works\/10\./,
        respond: () =>
          singleRecord({
            DOI: '10.1000/a',
            'reference-count': 3,
            reference: [{ key: 'r1' }, { key: 'r2' }, { key: 'r3' }],
          }),
      },
    );
  });

  afterEach(() => {
    http.restore();
  });

  const sentRows = () =>
    http.calls.map(({ request }) => new URL(request.url).searchParams.get('rows'));

  it.each([
    ['crossref_search_works', searchWorksTool, { query: 'q' }],
    ['crossref_search_journals', searchJournalsTool, { query: 'q' }],
    ['crossref_search_funders', searchFundersTool, { query: 'q' }],
  ] as const)('sizes the page of %s sent limit as rows does', async (_name, definition, input) => {
    const asLimit = await runToolContract(definition, { ...input, limit: 2 } as never);
    const asRows = await runToolContract(definition, { ...input, rows: 2 } as never);

    expect(asLimit.isError).toBeFalsy();
    expect(asLimit.structuredContent).toEqual(asRows.structuredContent);
    expect(textOf(asLimit)).toBe(textOf(asRows));
    const rows = sentRows();
    expect(rows[0]).toBe('2');
    expect(rows.slice(0, rows.length / 2)).toEqual(rows.slice(rows.length / 2));
  });

  it('sizes the works of a journal, not the journals, when include_works is set', async () => {
    http.reset();
    http.route(
      { match: /\/journals\/0028-0836$/, respond: () => singleRecord({ ISSN: ['0028-0836'] }) },
      { match: /\/works\?/, respond: () => workList([{ DOI: '10.1000/a', title: ['A'] }], 40) },
    );
    const result = await runToolContract(searchJournalsTool, {
      issn: '0028-0836',
      include_works: true,
      limit: 3,
    } as never);

    expect(result.isError).toBeFalsy();
    expect(sentRows()).toEqual([null, '3']);
  });

  it('sizes the page of crossref_get_references sent rows as limit does', async () => {
    const asRows = await runToolContract(getReferencesTool, { doi: '10.1000/a', rows: 2 } as never);
    const asLimit = await runToolContract(getReferencesTool, { doi: '10.1000/a', limit: 2 });

    expect((asRows.structuredContent as { references: unknown[] }).references).toHaveLength(2);
    expect(asRows.structuredContent).toEqual(asLimit.structuredContent);
    expect(textOf(asRows)).toBe(textOf(asLimit));
  });

  it('clamps an oversized limit as it does rows', async () => {
    const result = await runToolContract(searchWorksTool, { query: 'q', limit: 5_000 } as never);

    expect(sentRows()).toEqual(['500']);
    const { notice } = result.structuredContent as { notice?: string };
    expect(notice).toContain('rows 5000');
    expect(textOf(result)).toContain(notice);
  });

  it.each([
    ['limit', 'rows', searchWorksTool, { query: 'q' }],
    ['limit', 'rows', searchJournalsTool, { query: 'q' }],
    ['limit', 'rows', searchFundersTool, { query: 'q' }],
    ['rows', 'limit', getReferencesTool, { doi: '10.1000/a' }],
  ] as const)('refuses %s beside %s, and an impossible one', async (alias, target, tool, input) => {
    const both = await runToolContract(tool, { ...input, [alias]: 2, [target]: 3 } as never);
    expect(both.isError).toBe(true);
    const hint = `${alias} is an alias of ${target}; send one of them, not both.`;
    expect(textOf(both)).toContain(hint);
    expect(JSON.stringify(both.structuredContent)).toContain(hint);

    const negative = await runToolContract(tool, { ...input, [alias]: -1 } as never);
    expect(negative.isError).toBe(true);
    expect(textOf(negative)).toContain(`Validated ${alias} as ${target}.`);
    expect(http.calls).toHaveLength(0);
  });

  /** Its limit counts authors, and `rows: 1` on a DOI lookup reads as one record. */
  it('still refuses rows on crossref_get_work', async () => {
    const result = await runToolContract(getWorkTool, { doi: '10.1000/a', rows: 1 } as never);

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('rows');
    expect(http.calls).toHaveLength(0);
  });

  it.each([searchWorksTool, searchJournalsTool, searchFundersTool, getReferencesTool])(
    'advertises the same $name inputSchema with and without its alias',
    (definition) => {
      const { inputAliases: _, ...rest } = definition;
      expect(JSON.stringify(advertisedInputSchema(definition))).toBe(
        JSON.stringify(advertisedInputSchema(tool(rest.name, rest as never) as never)),
      );
    },
  );
});
