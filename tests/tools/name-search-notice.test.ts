/**
 * @fileoverview The sentences crossref_search_journals and crossref_search_funders share about a
 * name search, over the results `name-search.ts` hands them, and how a client reads them: whole in
 * `structuredContent`, and as the same characters once a Markdown reader has rendered `content[]`.
 * Names, IDs, and positions are Crossref's own (2026-12-21).
 * @module tests/tools/name-search-notice.test
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import {
  ambiguousMatch,
  nameSearchNotices,
  noMatchNotice,
  renderNotice,
} from '@/mcp-server/tools/name-search-notice.js';
import type { ListSearchResult } from '@/services/crossref/name-search.js';
import { renderedText } from '../helpers/content.js';
import { textOf } from '../helpers/crossref-responses.js';

const page = (over: Partial<ListSearchResult<unknown>> = {}): ListSearchResult<unknown> => ({
  totalResults: 0,
  items: [],
  ...over,
});

const SCIENCE = { position: 164, name: 'Science', id: '0036-8075' };
const NIH = [
  { position: 62, name: 'Norges Idrettshøgskole', id: '501100012264', alternateName: 'NIH' },
  {
    position: 63,
    name: 'National Institutes of Health, Pakistan',
    id: '100020940',
    alternateName: 'NIH',
  },
  { position: 95, name: 'National Institutes of Health', id: '100000002', alternateName: 'NIH' },
];

describe('nameSearchNotices', () => {
  it('says nothing of a page that answers the query as typed', () => {
    expect(nameSearchNotices('journal', 'Nature', page({ totalResults: 223 }))).toEqual([]);
    expect(nameSearchNotices('funder', undefined, page({ totalResults: 1 }))).toEqual([]);
  });

  it('names the query that matched, and the spelling whose titles it leaves out', () => {
    const respelling = {
      kind: 'matched',
      query: 'Women’s Health',
      apart: ['Women s Health'],
    } as const;
    expect(
      nameSearchNotices('journal', "Women's Health", page({ totalResults: 33, respelling })),
    ).toEqual([
      '"Women\'s Health" matched nothing as typed, so "Women’s Health" was searched. Titles registered as "Women s Health" are listed separately.',
    ]);
  });

  it('stops at the query that matched when no other spelling is left', () => {
    const respelling = { kind: 'matched', query: 'US Department of Energy', apart: [] } as const;
    expect(
      nameSearchNotices(
        'funder',
        'U.S. Department of Energy',
        page({ totalResults: 10, respelling }),
      ),
    ).toEqual([
      '"U.S. Department of Energy" matched nothing as typed, so "US Department of Energy" was searched.',
    ]);
  });

  it('gives the place of one exact title and the input that reads it', () => {
    const exact = { kind: 'found', matches: [SCIENCE] } as const;
    expect(nameSearchNotices('journal', 'Science', page({ totalResults: 16_696, exact }))).toEqual([
      '"Science" (ISSN 0036-8075) is match 164 — pass issn to read it.',
    ]);
  });

  it('names every funder holding the abbreviation, each with the alternate name it matched on', () => {
    const exact = { kind: 'found', matches: NIH } as const;
    expect(nameSearchNotices('funder', 'NIH', page({ totalResults: 127, exact }))).toEqual([
      '"Norges Idrettshøgskole" (501100012264, alternate name "NIH") is match 62, "National Institutes of Health, Pakistan" (100020940, alternate name "NIH") is match 63, "National Institutes of Health" (100000002, alternate name "NIH") is match 95 — pass funder_doi to read one.',
    ]);
  });

  it('gives no advice to pass issn for a title registered without one', () => {
    const bare = { position: 4, name: 'Astronomy and Astrophysics', id: undefined };
    const only = { kind: 'found', matches: [bare] } as const;
    expect(nameSearchNotices('journal', 'Astronomy Astrophysics', page({ exact: only }))).toEqual([
      '"Astronomy and Astrophysics" (no ISSN registered) is match 4.',
    ]);

    const both = { kind: 'found', matches: [bare, SCIENCE] } as const;
    expect(nameSearchNotices('journal', 'Astronomy Astrophysics', page({ exact: both }))).toEqual([
      '"Science" (ISSN 0036-8075) is match 164 — pass issn to read it.',
      '"Astronomy and Astrophysics" (no ISSN registered) is match 4.',
    ]);
  });

  it('says when every match was read and none bears the name', () => {
    const exact = { kind: 'none' } as const;
    expect(nameSearchNotices('journal', 'cancer cell', page({ totalResults: 27, exact }))).toEqual([
      'None of the 27 journals that matched is titled exactly "cancer cell".',
    ]);
    expect(nameSearchNotices('funder', 'cancer', page({ totalResults: 110, exact }))).toEqual([
      'None of the 110 funders that matched is named exactly "cancer".',
    ]);
  });

  it('puts the respelling ahead of the exact matches, on one line whatever was typed', () => {
    const notices = nameSearchNotices(
      'journal',
      'Science\n &  Nature',
      page({
        totalResults: 300,
        respelling: { kind: 'matched', query: 'Science Nature', apart: [] },
        exact: { kind: 'found', matches: [SCIENCE] },
      }),
    );
    expect(notices).toEqual([
      '"Science & Nature" matched nothing as typed, so "Science Nature" was searched.',
      '"Science" (ISSN 0036-8075) is match 164 — pass issn to read it.',
    ]);
  });
});

describe('noMatchNotice', () => {
  it('says what a name has to match when there was nothing to respell', () => {
    const none = page({ respelling: { kind: 'unmatched', tried: [] } });
    expect(noMatchNotice('journal', none)).toBe(
      'No journals matched the query. Accents and apostrophes must match the registered title, and an abbreviation may not match the word it stands for: write "Journal", not "J". A shorter title matches more journals.',
    );
    expect(noMatchNotice('funder', none)).toBe(
      'No funders matched the query. Accents and apostrophes must match the registered name, and an abbreviation may not match the word it stands for: write "National", not "Natl". A shorter name matches more funders.',
    );
    expect(noMatchNotice('journal', page())).toBe(noMatchNotice('journal', none));
  });

  it('names the respellings that matched nothing either', () => {
    const respelling = {
      kind: 'unmatched',
      tried: ['Women’s Zzz', 'Women s Zzz'],
    } as const;
    expect(noMatchNotice('journal', page({ respelling }))).toBe(
      'No journals matched the query. "Women’s Zzz" and "Women s Zzz" matched nothing either. Accents and apostrophes must match the registered title, and an abbreviation may not match the word it stands for: write "Journal", not "J". A shorter title matches more journals.',
    );
  });

  it('leaves the answer open for a respelling Crossref did not answer', () => {
    expect(
      noMatchNotice(
        'funder',
        page({ respelling: { kind: 'unchecked', query: 'US Energy', tried: [] } }),
      ),
    ).toBe(
      'No funders matched the query. "US Energy", the same name respelled, could not be checked because Crossref did not answer, so it may still match. Call again to check it.',
    );
    expect(
      noMatchNotice(
        'journal',
        page({ respelling: { kind: 'unchecked', query: 'Women s Zzz', tried: ['Women’s Zzz'] } }),
      ),
    ).toBe(
      'No journals matched the query. "Women’s Zzz" matched nothing either. "Women s Zzz", the same title respelled, could not be checked because Crossref did not answer, so it may still match. Call again to check it.',
    );
  });
});

describe('ambiguousMatch', () => {
  it('lists the page, and every match when the page is all of them', () => {
    const items = [
      { title: 'Nature', ISSN: ['0028-0836', '1476-4687'] },
      { title: 'Nature &amp; Culture', 'ISSN-L': '1558-6073', ISSN: ['1558-5468'] },
      { ISSN: [] },
    ];
    expect(ambiguousMatch('journal', 'Nature', page({ totalResults: 3, items }))).toEqual({
      message:
        'include_works requires an unambiguous journal. The query matched 3 journals: "Nature" (0028-0836), "Nature & Culture" (1558-6073), "(untitled)" (no ISSN registered). Re-run with issn set to one of those ISSNs to fetch its works.',
      data: {
        candidates: [
          { title: 'Nature', issn: '0028-0836' },
          { title: 'Nature & Culture', issn: '1558-6073' },
          { title: '(untitled)' },
        ],
        matchedTotal: 3,
      },
    });
  });

  it('adds the exact match below the page to the message and the candidates', () => {
    const items = [{ title: 'ScienceAsia', ISSN: ['1513-1874'] }];
    const exact = { kind: 'found', matches: [SCIENCE] } as const;
    expect(
      ambiguousMatch('journal', 'Science', page({ totalResults: 16_696, items, exact })),
    ).toEqual({
      message:
        'include_works requires an unambiguous journal. The query matched 16696 journals; this page lists 1: "ScienceAsia" (1513-1874). Exact title: "Science" (ISSN 0036-8075) is match 164. Re-run with issn set to one of those ISSNs, or narrow the query if the journal you want is not among them, to fetch its works.',
      data: {
        candidates: [
          { title: 'ScienceAsia', issn: '1513-1874' },
          { title: 'Science', issn: '0036-8075', match: 164 },
        ],
        matchedTotal: 16_696,
      },
    });
  });

  it('marks a funder on the page rather than listing it twice', () => {
    const items = [
      { id: '100000001', name: 'National Science Foundation' },
      { id: '501100012264', name: 'Norges Idrettshøgskole', 'alt-names': ['NIH'] },
    ];
    const exact = {
      kind: 'found',
      matches: [
        { position: 2, name: 'Norges Idrettshøgskole', id: '501100012264', alternateName: 'NIH' },
      ],
    } as const;
    const { message, data } = ambiguousMatch(
      'funder',
      'NIH',
      page({ totalResults: 127, items, exact }),
    );

    expect(data.candidates).toEqual([
      { name: 'National Science Foundation', id: '100000001' },
      { name: 'Norges Idrettshøgskole', id: '501100012264', match: 2, alternateName: 'NIH' },
    ]);
    expect(message).toBe(
      'include_works requires an unambiguous funder. The query matched 127 funders; this page lists 2: "National Science Foundation" (100000001), "Norges Idrettshøgskole" (501100012264). Exact name: "Norges Idrettshøgskole" (501100012264, alternate name "NIH") is match 2. Re-run with funder_doi set to one of those registry IDs, or narrow the query if the funder you want is not among them, to fetch its funded works.',
    );
  });

  it('opens on the respelling, which no notice reaches the caller to say', () => {
    const respelling = { kind: 'matched', query: 'Women’s Health', apart: [] } as const;
    const items = [{ title: 'Women’s Health Bulletin', ISSN: ['2345-5136'] }];
    const { message } = ambiguousMatch(
      'journal',
      "Women's Health",
      page({ totalResults: 33, items, respelling }),
    );
    expect(message).toMatch(
      /^"Women's Health" matched nothing as typed, so "Women’s Health" was searched\. include_works requires/,
    );
  });
});

/** Wired as both tools wire it: the notice through the trailer, the refusal through `ctx.fail`. */
const wired = tool('test_name_search_notice', {
  description: 'Carries one notice, or refuses with one message.',
  input: z.object({
    notice: z.string().optional().describe('Notice to carry'),
    refusal: z.string().optional().describe('Message to refuse with'),
  }),
  output: z.object({ ok: z.boolean().describe('Always true') }),
  enrichment: { notice: z.string().optional().describe('The notice') },
  enrichmentTrailer: { notice: { render: renderNotice } },
  errors: [
    {
      reason: 'ambiguous_journal',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A refusal was asked for.',
      recovery: 'Re-run with one of the ISSNs listed in the message.',
    },
  ],
  handler({ notice, refusal }, ctx) {
    if (refusal !== undefined) throw ctx.fail('ambiguous_journal', refusal);
    if (notice !== undefined) ctx.enrich.notice(notice);
    return { ok: true };
  },
  format: () => [],
});

describe('a deposited title on both surfaces', () => {
  const TITLE = 'International Journal of Radiation Oncology*Biology*Physics';
  const [sentence = ''] = nameSearchNotices(
    'journal',
    TITLE,
    page({
      totalResults: 300,
      exact: { kind: 'found', matches: [{ position: 12, name: TITLE, id: '0360-3016' }] },
    }),
  );

  it.each([
    ['a title holding asterisks', sentence],
    [
      'markup typed as a query',
      '"_a_ [b](c) <i> \\" matched nothing as typed, so "a" was searched.',
    ],
    ['a cursor to send back, twice', 'Pass works_cursor="*" here, or works_cursor="*" there.'],
    ['a line that would open a list', '1. Nature'],
  ])('reads the same for %s', async (_label, notice) => {
    const result = await runToolContract(wired, { notice });
    expect(result.structuredContent).toMatchObject({ notice });
    expect(renderedText(textOf(result)).trim()).toBe(notice);
  });

  it('keeps a notice of several lines inside its quote', () => {
    expect(renderNotice('one\n\n- two\r\nthree')).toBe('> one\n>\n> \\- two\n> three');
  });

  it('shows the cursor that starts a walk without a backslash', () => {
    expect(renderNotice('Re-run with works_cursor="*" and *chain* it.')).toBe(
      '> Re-run with works_cursor="`*`" and \\*chain\\* it.',
    );
  });

  it('reads the same in the refusal', async () => {
    const { message } = ambiguousMatch(
      'journal',
      TITLE,
      page({ totalResults: 2, items: [{ title: TITLE, ISSN: ['0360-3016'] }] }),
    );
    const result = await runToolContract(wired, { refusal: message });
    expect(result.structuredContent).toMatchObject({ error: { message } });
    expect(renderedText(textOf(result))).toContain(message);
  });
});
