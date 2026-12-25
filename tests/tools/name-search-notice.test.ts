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
import type { OtherSpelling } from '@/services/crossref/name-checks.js';
import type { ListSearchResult } from '@/services/crossref/name-search.js';
import { renderedText } from '../helpers/content.js';
import { textOf } from '../helpers/crossref-responses.js';

const page = (over: Partial<ListSearchResult<unknown>> = {}): ListSearchResult<unknown> => ({
  totalResults: 0,
  items: [],
  ...over,
});

const listedAs = (name: string | undefined, position: number, id?: string) => ({
  name,
  alternateNames: [],
  id,
  identity: id === undefined ? [] : [id],
  position,
});

/** A spelling Crossref answered for with `totalResults` matches. */
const held = (
  query: string,
  totalResults: number,
  over: Partial<Extract<OtherSpelling, { kind: 'read' }>> = {},
): OtherSpelling => ({
  kind: 'read',
  query,
  totalResults,
  repeats: 0,
  records: [],
  exact: [],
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

  it('names the query that matched, and the spellings whose titles it leaves out', () => {
    const respelling = { kind: 'matched', query: 'Women’s Health' } as const;
    const unread = (...queries: string[]) =>
      queries.map((query) => ({ kind: 'unread', query }) as const);
    const said = (spellings: OtherSpelling[]) =>
      nameSearchNotices('journal', "Women's Health", page({ respelling, spellings }));

    expect(said(unread('Womenʼs Health'))).toEqual([
      '"Women\'s Health" matched nothing as typed, so "Women’s Health" was searched.',
      'Titles registered as "Womenʼs Health" were not searched.',
    ]);
    expect(said(unread('Womens Health', 'Womenʼs Health'))[1]).toBe(
      'Titles registered as "Womens Health" or "Womenʼs Health" were not searched.',
    );
    expect(said(unread('Women s Health', 'Womens Health', 'Womenʼs Health'))[1]).toBe(
      'Titles registered as "Women s Health", "Womens Health", or "Womenʼs Health" were not searched.',
    );
  });

  it('stops at the query that matched when no other spelling is left', () => {
    const respelling = { kind: 'matched', query: 'US Department of Energy' } as const;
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
        respelling: { kind: 'matched', query: 'Science Nature' },
        exact: { kind: 'found', matches: [SCIENCE] },
      }),
    );
    expect(notices).toEqual([
      '"Science & Nature" matched nothing as typed, so "Science Nature" was searched.',
      '"Science" (ISSN 0036-8075) is match 164 — pass issn to read it.',
    ]);
  });

  describe('on what another spelling holds', () => {
    const CURLY = 'Women’s Health';
    const SPACED = 'Women s Health';
    const said = (spelling: OtherSpelling, over: Partial<ListSearchResult<unknown>> = {}) =>
      nameSearchNotices(
        'journal',
        CURLY,
        page({ totalResults: 33, spellings: [spelling], ...over }),
      );

    it('holds "none is titled so" to the spelling that was searched', () => {
      const unread = { kind: 'unread', query: 'Womens Health' } as const;
      expect(said(unread, { exact: { kind: 'none' } })[0]).toBe(
        'None of the 33 journals that "Women’s Health" matched is titled exactly that.',
      );
      const respelling = { kind: 'matched', query: SPACED } as const;
      expect(said(unread, { exact: { kind: 'none' }, respelling })[1]).toBe(
        'None of the 33 journals that "Women s Health" matched is titled exactly "Women’s Health".',
      );
    });

    it('gives the exact record there, its place in that list, and the input that reads it', () => {
      const exact = [{ position: 3, name: SPACED, id: '1745-5057' }];
      expect(said(held(SPACED, 69, { exact }))).toEqual([
        '"Women s Health" matches 69 journals, listed separately: "Women s Health" (ISSN 1745-5057) is match 3 — pass issn to read it.',
      ]);
    });

    it('gives no advice to pass issn for an exact record registered without one', () => {
      const exact = [
        { position: 1, name: SPACED, id: undefined },
        { position: 3, name: SPACED, id: '1745-5057' },
      ];
      expect(said(held(SPACED, 69, { exact }))).toEqual([
        '"Women s Health" matches 69 journals, listed separately: "Women s Health" (ISSN 1745-5057) is match 3 — pass issn to read it.',
        '"Women s Health" (no ISSN registered) is match 1.',
      ]);
    });

    it.each([
      [69, 69, 'matches 69 journals, listed separately; none is titled exactly that.'],
      [1, 1, 'matches 1 journal, listed separately; it is not titled exactly that.'],
      [
        271,
        200,
        'matches 271 journals, listed separately; none of the first 200 is titled exactly that.',
      ],
    ])(
      'says of %i records, %i of them read, that none is the one named',
      (total, read, sentence) => {
        const records = Array.from({ length: read }, (_, i) => listedAs(`Other ${i}`, i + 1));
        expect(said(held(SPACED, total, { records }))).toEqual([`"Women s Health" ${sentence}`]);
      },
    );

    it('says nothing of a spelling that adds no record', () => {
      expect(said(held(SPACED, 0))).toEqual([]);
      expect(said(held(SPACED, 2, { repeats: 2 }))).toEqual([]);
    });

    it('says which spellings went unanswered, and what that leaves open', () => {
      const spellings = [
        { kind: 'unanswered', query: SPACED },
        { kind: 'unread', query: 'Womenʼs Health' },
        { kind: 'unanswered', query: 'Womens Health' },
      ] as const;
      expect(nameSearchNotices('funder', CURLY, page({ spellings }))).toEqual([
        '"Women s Health" and "Womens Health" could not be checked because Crossref gave no usable answer in time, so another funder may be registered under one of those spellings.',
        'Names registered as "Womenʼs Health" were not searched.',
      ]);
    });
  });
});

describe('noMatchNotice', () => {
  const NEEDS =
    'Accents and apostrophes must match the registered title, and an abbreviation may not match the word it stands for: write "Journal", not "J". A shorter title matches more journals.';

  it('says what a name has to match when there was nothing to respell', () => {
    const none = page({ respelling: { kind: 'unmatched', tried: [] } });
    expect(noMatchNotice('journal', 'Childrens Zzz', none)).toBe(
      `No journals matched the query. ${NEEDS}`,
    );
    expect(noMatchNotice('funder', 'Zzz', none)).toBe(
      'No funders matched the query. Accents and apostrophes must match the registered name, and an abbreviation may not match the word it stands for: write "National", not "Natl". A shorter name matches more funders.',
    );
    expect(noMatchNotice('journal', undefined, page())).toBe(
      `No journals matched the query. ${NEEDS}`,
    );
  });

  it('names the respellings that matched nothing either', () => {
    const respelling = { kind: 'unmatched', tried: ['Zzz Xxx', 'US Zzz Xxx'] } as const;
    expect(noMatchNotice('journal', 'U.S. Zzz & Xxx', page({ respelling }))).toBe(
      `No journals matched the query. "Zzz Xxx" and "US Zzz Xxx" matched nothing either. ${NEEDS}`,
    );
  });

  it('gives no advice on an apostrophe that was tried every way', () => {
    const tried = ['Women’s Zzz', 'Women s Zzz', 'Womens Zzz', 'Womenʼs Zzz'];
    for (const query of ["Women's Zzz", 'Women s Zzz']) {
      expect(
        noMatchNotice('journal', query, page({ respelling: { kind: 'unmatched', tried } })),
      ).toBe(
        'No journals matched the query. "Women’s Zzz", "Women s Zzz", "Womens Zzz", and "Womenʼs Zzz" matched nothing either. Accents must match the registered title, and an abbreviation may not match the word it stands for: write "Journal", not "J". A shorter title matches more journals.',
      );
    }
  });

  it('leaves the answer open for a respelling Crossref did not answer', () => {
    const unchecked = (query: string, untried: string[], tried: string[]) =>
      page({ respelling: { kind: 'unchecked', query, untried, tried } });

    expect(noMatchNotice('funder', 'U.S. Energy', unchecked('US Energy', [], []))).toBe(
      'No funders matched the query. "US Energy", the same name respelled, could not be checked because Crossref gave no usable answer in time, so it may still match. Call again to check it.',
    );
    expect(
      noMatchNotice(
        'journal',
        "Women's Zzz",
        unchecked('Women s Zzz', ['Womens Zzz', 'Womenʼs Zzz'], ['Women’s Zzz']),
      ),
    ).toBe(
      'No journals matched the query. "Women’s Zzz" matched nothing either. "Women s Zzz", the same title respelled, could not be checked because Crossref gave no usable answer in time, and "Womens Zzz" and "Womenʼs Zzz" were not tried after it, so one of them may still match. Call again to check them.',
    );
    expect(
      noMatchNotice('journal', "Women's Zzz", unchecked('Womens Zzz', ['Womenʼs Zzz'], [])),
    ).toContain('and "Womenʼs Zzz" was not tried after it');
  });
});

describe('ambiguousMatch', () => {
  it('lists the page, and every match when the page is all of them', () => {
    const items = [
      { title: 'Nature', ISSN: ['0028-0836', '1476-4687'] },
      { title: 'Nature &amp; Culture', 'ISSN-L': '1558-6073', ISSN: ['1558-5468'] },
      { ISSN: [] },
    ];
    expect(ambiguousMatch('journal', 'Nature', page({ totalResults: 3, items }), 10)).toEqual({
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

  it('names the works search instead of an ISSN to re-run with when no candidate has one', () => {
    const found = page({
      totalResults: 1,
      items: [{ title: 'Annals of Women\u2019s Rights Law' }],
      spellings: [
        {
          kind: 'read',
          query: 'Women s Rights',
          totalResults: 1,
          repeats: 0,
          records: [
            {
              position: 1,
              name: 'Review of Women s Rights Practice',
              alternateNames: [],
              id: undefined,
              identity: [],
            },
          ],
          exact: [],
        },
      ],
    });
    const { message } = ambiguousMatch('journal', 'Women\u2019s Rights', found, 10);
    expect(message).toContain(
      '"Review of Women s Rights Practice" (no ISSN registered). None of those has an ISSN registered, so none has a works list to fetch: narrow the query, or call crossref_search_works with queryContainerTitle set to the journal title.',
    );
    expect(message).not.toContain('Re-run with issn');
  });

  it('adds the exact match below the page to the message and the candidates', () => {
    const items = [{ title: 'ScienceAsia', ISSN: ['1513-1874'] }];
    const exact = { kind: 'found', matches: [SCIENCE] } as const;
    expect(
      ambiguousMatch('journal', 'Science', page({ totalResults: 16_696, items, exact }), 1),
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
      2,
    );

    expect(data.candidates).toEqual([
      { name: 'National Science Foundation', id: '100000001' },
      { name: 'Norges Idrettshøgskole', id: '501100012264', match: 2, alternateName: 'NIH' },
    ]);
    expect(message).toBe(
      'include_works requires an unambiguous funder. The query matched 127 funders; this page lists 2: "National Science Foundation" (100000001), "Norges Idrettshøgskole" (501100012264). Exact name: "Norges Idrettshøgskole" (501100012264, alternate name "NIH") is match 2. Re-run with funder_doi set to one of those registry IDs, or narrow the query if the funder you want is not among them, to fetch its funded works.',
    );
  });

  describe('of a lone match, for what another spelling holds', () => {
    const LONE = { title: 'Women’s Philosophy Review', ISSN: ['1369-4324'] };
    const refuseAt = (rows: number, ...spellings: OtherSpelling[]) =>
      ambiguousMatch(
        'journal',
        'Women’s Review',
        page({ totalResults: 1, items: [LONE], spellings }),
        rows,
      );
    const refuse = (...spellings: OtherSpelling[]) => refuseAt(10, ...spellings);
    const HISTORY = listedAs('Women s History Review', 1, '0961-2025');
    const BARE = listedAs(undefined, 2);

    it('lists every record found, under the spelling that holds it', () => {
      expect(
        refuse(
          held('Women s Review', 2, { records: [HISTORY, BARE] }),
          held('Womens Review', 0),
          held('Womenʼs Review', 1, {
            records: [listedAs('Womenʼs Review of Books', 1, '0738-1433')],
          }),
        ),
      ).toEqual({
        message:
          'include_works requires an unambiguous journal. The query matched 1 journal: "Women’s Philosophy Review" (1369-4324). "Women s Review" matches 2 journals: "Women s History Review" (0961-2025), "(untitled)" (no ISSN registered). "Womenʼs Review" matches 1 journal: "Womenʼs Review of Books" (0738-1433). Re-run with issn set to one of those ISSNs to fetch its works.',
        data: {
          candidates: [
            { title: 'Women’s Philosophy Review', issn: '1369-4324' },
            { title: 'Women s History Review', issn: '0961-2025', query: 'Women s Review' },
            { title: '(untitled)', query: 'Women s Review' },
            { title: 'Womenʼs Review of Books', issn: '0738-1433', query: 'Womenʼs Review' },
          ],
          matchedTotal: 4,
        },
      });
    });

    it('says when a spelling matches more than it lists, and points at narrowing', () => {
      const { message, data } = refuse(
        held('Women s Review', 271, { records: [HISTORY], repeats: 1 }),
      );
      expect(message).toContain(
        '"Women s Review" matches 271 journals; this lists 1 of them: "Women s History Review" (0961-2025).',
      );
      expect(message).toContain('or narrow the query if the journal you want is not among them,');
      expect(data.matchedTotal).toBe(271);
    });

    it('lists the first rows of a spelling, and every exact record past them', () => {
      const records = [
        listedAs('Women s History Review', 1, '0961-2025'),
        listedAs('Women s Studies Review', 2, '1466-9005'),
        listedAs('Women s Law Review', 3, '1532-7337'),
        listedAs('Women s Review', 4, '0000-0004'),
      ];
      const exact = [{ position: 4, name: 'Women s Review', id: '0000-0004' }];
      const { message, data } = refuseAt(1, held('Women s Review', 4, { records, exact }));
      expect(message).toContain(
        '"Women s Review" matches 4 journals; this lists 2 of them: "Women s History Review" (0961-2025), "Women s Review" (0000-0004). Exact title: "Women s Review" (ISSN 0000-0004) is match 4 for "Women s Review". Re-run with issn set to one of those ISSNs, or narrow the query if the journal you want is not among them, to fetch its works.',
      );
      expect(data).toEqual({
        candidates: [
          { title: 'Women’s Philosophy Review', issn: '1369-4324' },
          { title: 'Women s History Review', issn: '0961-2025', query: 'Women s Review' },
          { title: 'Women s Review', issn: '0000-0004', match: 4, query: 'Women s Review' },
        ],
        matchedTotal: 5,
      });
    });

    it('sends no one to an ISSN it does not list', () => {
      const bare = { title: 'Women’s Philosophy Review' };
      const { message, data } = ambiguousMatch(
        'journal',
        'Women’s Review',
        page({
          totalResults: 1,
          items: [bare],
          spellings: [held('Women s Review', 2, { records: [BARE, HISTORY] })],
        }),
        1,
      );
      expect(message).not.toContain('Re-run with issn');
      expect(data.recovery?.hint).toContain('None of those has an ISSN registered');
    });

    it('marks the exact record and its place in that list, and leaves the unread out', () => {
      const exact = [{ position: 1, name: 'Women s Review', id: '0961-2025' }];
      const { message, data } = refuse(
        held('Women s Review', 1, { records: [listedAs('Women s Review', 1, '0961-2025')], exact }),
        { kind: 'unread', query: 'Womens Review' },
      );
      expect(message).toContain(
        'Exact title: "Women s Review" (ISSN 0961-2025) is match 1 for "Women s Review". Re-run with issn',
      );
      expect(message).not.toContain('Womens Review');
      expect(data.candidates[1]).toEqual({
        title: 'Women s Review',
        issn: '0961-2025',
        match: 1,
        query: 'Women s Review',
      });
    });

    it('says which spelling went unanswered', () => {
      const { message } = refuse(
        { kind: 'unanswered', query: 'Women s Review' },
        held('Womens Review', 1, { records: [HISTORY] }),
      );
      expect(message).toContain(
        '"Women s Review" could not be checked because Crossref gave no usable answer in time, so another journal may be registered under that spelling. Re-run with issn set to one of those ISSNs, or narrow the query if the journal you want is not among them, to fetch its works.',
      );
    });
  });

  it('counts another spelling, and lists only its exact record, beside several matches', () => {
    const items = [{ title: 'Women’s Health Bulletin', ISSN: ['2345-5136'] }];
    const spaced = listedAs('Women s Health', 3, '1745-5057');
    const { message, data } = ambiguousMatch(
      'journal',
      'Women’s Health',
      page({
        totalResults: 33,
        items,
        exact: { kind: 'none' },
        spellings: [
          held('Women s Health', 69, {
            records: [listedAs('BMC Women s Health', 1, '1472-6874'), spaced],
            exact: [{ position: 3, name: 'Women s Health', id: '1745-5057' }],
          }),
          { kind: 'unread', query: 'Womens Health' },
        ],
      }),
      1,
    );

    expect(message).toBe(
      'include_works requires an unambiguous journal. The query matched 33 journals; this page lists 1: "Women’s Health Bulletin" (2345-5136). "Women s Health" matches 69 journals, listed separately. Exact title: "Women s Health" (ISSN 1745-5057) is match 3 for "Women s Health". Re-run with issn set to one of those ISSNs, or narrow the query if the journal you want is not among them, to fetch its works.',
    );
    expect(data).toEqual({
      candidates: [
        { title: 'Women’s Health Bulletin', issn: '2345-5136' },
        { title: 'Women s Health', issn: '1745-5057', match: 3, query: 'Women s Health' },
      ],
      matchedTotal: 102,
    });
  });

  it('opens on the respelling, which no notice reaches the caller to say', () => {
    const respelling = { kind: 'matched', query: 'Women’s Health' } as const;
    const items = [{ title: 'Women’s Health Bulletin', ISSN: ['2345-5136'] }];
    const { message } = ambiguousMatch(
      'journal',
      "Women's Health",
      page({ totalResults: 33, items, respelling }),
      1,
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
      1,
    );
    const result = await runToolContract(wired, { refusal: message });
    expect(result.structuredContent).toMatchObject({ error: { message } });
    expect(renderedText(textOf(result))).toContain(message);
  });
});
