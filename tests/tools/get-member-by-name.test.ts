/**
 * @fileoverview crossref_get_member finding a publisher by name: the real definition and the real
 * `CrossrefService` behind a fetch fake, so each case covers the requests that left the server and
 * both surfaces a client reads. Records are cut from Crossref's own answers (2026-12-25).
 * @module tests/tools/get-member-by-name.test
 */

import { createFetchMock, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  entityList,
  singleRecord,
  type ToolResult,
  textOf,
} from '../helpers/crossref-responses.js';

vi.mock('@/config/server-config.js', () => ({
  getServerConfig: vi.fn().mockReturnValue({
    mailto: 'test@example.com',
    baseUrl: 'https://api.crossref.test',
    timeoutMs: 10_000,
    clampLimits: true,
  }),
}));

import { getMemberTool } from '@/mcp-server/tools/definitions/get-member.tool.js';
import { initCrossrefService } from '@/services/crossref/crossref-service.js';

const http = createFetchMock();

const at = (path: string) => (request: Request) => new URL(request.url).pathname === path;

/** The path and query of every request, in order. */
let sent: string[] = [];

/** Answer `/members` with the records listed for each query, and nothing for any other. */
function answerNames(names: Record<string, { items: unknown[]; total?: number }>) {
  http.route({
    match: at('/members'),
    respond: (request) => {
      const { searchParams } = new URL(request.url);
      sent.push(`${searchParams.get('query')} rows=${searchParams.get('rows')}`);
      const { items, total } = names[searchParams.get('query') ?? ''] ?? { items: [] };
      return entityList(items, total);
    },
  });
}

const member = (id: number, name: string, dois: number, names = [name]) => ({
  id,
  'primary-name': name,
  names,
  prefixes: [],
  counts: { 'total-dois': dois },
});

const PLOS = member(340, 'Public Library of Science (PLoS)', 422075, [
  'Public Library of Science (PLoS)',
  'Public Library of Science',
]);
const ELSEVIER = member(78, 'Elsevier BV', 25750590);

const run = (input: { member_id?: number; query?: string }) =>
  runToolContract(getMemberTool, input);

type Failure = { message: string; data: Record<string, unknown> & { recovery: { hint: string } } };

function failureOf(result: ToolResult): Failure {
  expect(result.isError, textOf(result)).toBe(true);
  return (result.structuredContent as { error: Failure }).error;
}

beforeEach(() => {
  sent = [];
  http.reset();
  http.install();
  initCrossrefService();
});

afterEach(() => {
  http.restore();
});

describe('crossref_get_member by name', () => {
  it('returns the one member a name matches, from the one search request', async () => {
    answerNames({ 'public library of science': { items: [PLOS] } });

    const result = await run({ query: 'public library of science' });

    expect(result.isError, textOf(result)).toBeFalsy();
    expect(result.structuredContent).toEqual({
      id: 340,
      primaryName: 'Public Library of Science (PLoS)',
      names: ['Public Library of Science'],
      counts: { totalDois: 422075 },
    });
    expect(textOf(result)).toContain('**Member ID:** 340');
    expect(sent).toEqual(['public library of science rows=20']);
  });

  it('names every member several match, with its ID and DOI count, on both surfaces', async () => {
    answerNames({
      elsevier: { items: [ELSEVIER, member(14591, 'Digital Commons-Elsevier', 0)] },
    });

    const result = await run({ query: 'elsevier' });
    const { message, data } = failureOf(result);

    expect(data).toMatchObject({
      reason: 'ambiguous_member',
      candidates: [
        { id: 78, name: 'Elsevier BV', totalDois: 25750590 },
        { id: 14591, name: 'Digital Commons-Elsevier', totalDois: 0 },
      ],
      matchedTotal: 2,
    });
    expect(message).toBe(
      'The query matched 2 members: "Elsevier BV" (78, 25750590 DOIs), "Digital Commons-Elsevier" (14591, 0 DOIs). The counts cover only works with an issued date. Re-run with member_id set to one of those member IDs to read its record.',
    );
    expect(textOf(result)).toContain('25750590 DOIs');
    expect(textOf(result)).toContain('The counts cover only works with an issued date.');
  });

  /**
   * Cell Press is an Elsevier imprint. Both members its name matches are other publishers, so a
   * refusal that only offers their IDs sends the caller to the wrong record.
   */
  it('says where a publisher that is not among the matches is found', async () => {
    answerNames({
      'Cell Press': {
        items: [
          member(52513, 'MJ Cell Press', 34),
          member(19235, 'Cell Physiol Biochem Press GmbH and Co KG', 877),
        ],
      },
    });

    const result = await run({ query: 'Cell Press' });

    for (const text of [failureOf(result).data.recovery.hint, textOf(result)]) {
      expect(text).toContain('imprint');
      expect(text).toContain('memberId');
      expect(text).toContain('crossref_search_works');
    }
  });

  /** The Lancet is Elsevier's, and the one registered name that "Lancet" begins is a Ukrainian firm's. */
  it.each([
    ['Lancet', member(10109, 'Lancet XXI STORIChChYa, LLC', 0), true],
    ['PLOS', PLOS, true],
    ['The Public Library of Science', PLOS, false],
    ['elsevier b.v.', ELSEVIER, false],
    ['American Physical Society', member(16, 'American Physical Society (APS)', 824011), false],
  ])('says what name the one match of %j is registered under: %#', async (query, found, says) => {
    answerNames({ [query]: { items: [found] } });

    const result = await run({ query });

    const { notice = '' } = result.structuredContent as { notice?: string };
    expect(notice.includes(`is registered as "${found['primary-name']}"`)).toBe(says);
    expect(textOf(result).includes('Brands and imprints are not searched')).toBe(says);
  });

  /**
   * Mary Ann Liebert's journals are SAGE's now, and Crossref keeps its old record with no works on
   * it. Zeros read alone say it publishes nothing and deposits nothing.
   */
  it.each([{ query: 'Mary Ann Liebert' }, { member_id: 278 }])(
    'says the works are elsewhere when %j finds a member with none',
    async (input) => {
      const liebert = {
        ...member(278, 'Mary Ann Liebert Inc', 0),
        'counts-type': { all: {}, current: {}, backfile: {} },
        coverage: { 'abstracts-current': 0, 'abstracts-backfile': 0 },
      };
      answerNames({ 'Mary Ann Liebert': { items: [liebert] } });
      http.route({ match: at('/members/278'), respond: () => singleRecord(liebert) });

      const result = await run(input);

      expect(result.structuredContent).toMatchObject({ id: 278, counts: { totalDois: 0 } });
      const { notice } = result.structuredContent as { notice?: string };
      expect(notice).toContain('no works under this member');
      expect(notice).toContain('memberId');
      expect(textOf(result)).toContain('no works under this member');
    },
  );

  /** The society's record holds 13 components, and a component has no issued date to count it by. */
  it('says nothing of the kind of a member whose works all lack an issued date', async () => {
    const mammalogists = {
      ...member(1219, 'American Society of Mammalogists (ASM)', 0),
      'counts-type': { all: { component: 13 }, current: {}, backfile: {} },
    };
    http.route({ match: at('/members/1219'), respond: () => singleRecord(mammalogists) });

    const result = await run({ member_id: 1219 });

    expect(result.structuredContent).toEqual({
      id: 1219,
      primaryName: 'American Society of Mammalogists (ASM)',
      counts: { totalDois: 0 },
      worksByType: [{ type: 'component', count: 13 }],
    });
  });

  it('names a member bearing the exact name below the ones it lists', async () => {
    const press = Array.from({ length: 20 }, (_, i) => member(i + 1, `University Press ${i}`, 1));
    const exact = member(900, 'Institute Press (IP)', 12, ['Institute Press (IP)', 'The Press']);
    http.route({
      match: at('/members'),
      respond: (request) =>
        entityList(
          new URL(request.url).searchParams.get('rows') === '20' ? press : [...press, exact],
          150,
        ),
    });

    const { message, data } = failureOf(await run({ query: 'press' }));

    expect(message).toContain('The query matched 150 members; this page lists 20: ');
    expect(message).toContain('"University Press 0" (1, 1 DOI)');
    expect(message).toContain(
      'Exact name: "Institute Press (IP)" (900, alternate name "The Press") is match 21.',
    );
    expect((data.candidates as unknown[]).at(-1)).toEqual({
      id: 900,
      name: 'Institute Press (IP)',
      totalDois: 12,
      match: 21,
      alternateName: 'The Press',
    });
  });

  it.each([
    [
      'an ampersand Crossref cannot match',
      'British Editorial Society of Bone & Joint Surgery',
      'British Editorial Society of Bone Joint Surgery',
    ],
    ['initials registered without dots', 'Elsevier B.V.', 'Elsevier BV'],
  ])('finds a name past %s', async (_, query, respelled) => {
    answerNames({ [respelled]: { items: [ELSEVIER] } });

    const result = await run({ query });

    expect(result.structuredContent).toMatchObject({ id: 78 });
    expect(sent).toEqual([`${query} rows=20`, `${respelled} rows=20`]);
  });

  /**
   * Crossref matches no query on `&`, and finds no name that holds one by the word "and". Only the
   * query without the word finds both, so each name here is lost, or taken for another, on it.
   */
  describe('a name registered with "&" and typed with "and"', () => {
    const DUNCKER = member(2101, 'Duncker & Humblot GmbH', 40761);
    const RCOG = member(440, 'Royal College of Obstetricians & Gynaecologists (RCOG)', 0);
    const THAI = member(56299, 'Royal Thai College of Obstetricians and Gynaecologists', 36);
    const COLLEGE = 'Royal College of Obstetricians and Gynaecologists';

    it('is found, and notice says what was searched', async () => {
      answerNames({ 'Duncker Humblot': { items: [DUNCKER] } });

      const result = await run({ query: 'Duncker and Humblot' });

      expect(result.structuredContent).toMatchObject({
        id: 2101,
        notice: expect.stringContaining('"Duncker Humblot" was searched'),
      });
      expect(textOf(result)).toContain('was searched');
    });

    it('is offered beside the one other member the typed words match', async () => {
      answerNames({
        [COLLEGE]: { items: [THAI] },
        'Royal College of Obstetricians Gynaecologists': { items: [RCOG, THAI] },
      });

      const { data, message } = failureOf(await run({ query: COLLEGE }));

      expect(data).toMatchObject({ reason: 'ambiguous_member', matchedTotal: 2 });
      expect(data.candidates).toEqual([
        expect.objectContaining({ id: 56299 }),
        expect.objectContaining({ id: 440 }),
      ]);
      expect(message).toContain('RCOG');
    });

    it('is named by its alternate name when the typed words match several others', async () => {
      const siam = member(351, 'Society for Industrial & Applied Mathematics (SIAM)', 81947, [
        'Society for Industrial & Applied Mathematics (SIAM)',
        'Society for Industrial and Applied Mathematics',
      ]);
      const others = [
        member(5080, 'The Korean Society for Industrial and Applied Mathematics', 111),
        member(5623, 'The Japan Society for Industrial and Applied Mathematics', 437),
      ];
      answerNames({
        'Society for Industrial and Applied Mathematics': { items: others },
        'Society for Industrial Applied Mathematics': { items: [siam, ...others] },
      });

      const { data, message } = failureOf(
        await run({ query: 'Society for Industrial and Applied Mathematics' }),
      );

      expect(data.candidates).toContainEqual(expect.objectContaining({ id: 351 }));
      expect(message).toContain('(351, alternate name');
    });

    it('costs no request when the match bears the exact name', async () => {
      const iet = 'Institution of Engineering and Technology';
      answerNames({ [iet]: { items: [member(265, `${iet} (IET)`, 312254, [iet])] } });

      const result = await run({ query: iet });

      expect(result.structuredContent).toMatchObject({ id: 265 });
      expect(result.structuredContent).not.toHaveProperty('notice');
      expect(sent).toHaveLength(1);
    });

    it('is said to be unchecked when Crossref does not answer for it', async () => {
      http.route({
        match: at('/members'),
        respond: (request) =>
          new URL(request.url).searchParams.get('query') === COLLEGE
            ? entityList([THAI])
            : new Response('', { status: 503 }),
      });

      const result = await run({ query: COLLEGE });

      expect(result.structuredContent).toMatchObject({
        id: 56299,
        notice: expect.stringContaining(
          '"Royal College of Obstetricians Gynaecologists" could not be checked',
        ),
      });
    });
  });

  it('says a name was not found, what else was tried, and where a member ID comes from', async () => {
    answerNames({});

    const result = await run({ query: 'Taylor & Francis' });
    const { message, data } = failureOf(result);

    expect(data).toMatchObject({ reason: 'member_not_found', query: 'Taylor & Francis' });
    expect(message).toMatch(/^No members matched the query\. "Taylor Francis" matched nothing/);
    expect(data.recovery.hint).toContain('not its imprints or brands');
    expect(textOf(result)).toContain('crossref_search_works');
  });

  it.each([
    ['neither input', {}],
    ['both inputs', { member_id: 78, query: 'elsevier' }],
    ['a blank query alone', { query: '  ' }],
  ])('refuses %s, naming the two, before any request', async (_, input) => {
    answerNames({});

    const { message, data } = failureOf(await run(input));

    expect(data.reason).toBe('one_input_required');
    expect(message).toMatch(/member_id (nor|and) query/);
    expect(http.calls).toHaveLength(0);
  });

  it('reads a blank query beside a member ID as left out', async () => {
    http.route({ match: at('/members/340'), respond: () => singleRecord(PLOS) });

    const result = await run({ member_id: 340, query: '' });

    expect(result.structuredContent).toMatchObject({ id: 340 });
  });

  it('refuses a query of punctuation, which Crossref answers with every member', async () => {
    answerNames({});

    const { data } = failureOf(await run({ query: '---' }));

    expect(data.reason).toBe('invalid_parameter');
    expect(data.recovery.hint).toContain('member_id');
    expect(http.calls).toHaveLength(0);
  });
});
