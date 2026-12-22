/**
 * @fileoverview The two spellings a pasted DOI is read as — what the first request sends, and what
 * is tried after a 404 — and the record lookup that tries them, driven through the real
 * `CrossrefService` over a fetch fake.
 * @module tests/services/crossref/doi.test
 */

import { createFetchMock, createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hang, makeSingleEnvelope, settle } from '../../helpers/crossref-responses.js';
import { expectLinearScaling, nestTo, repeatWhole } from '../../helpers/scaling.js';

vi.mock('@/config/server-config.js', () => ({
  getServerConfig: vi.fn().mockReturnValue({
    mailto: 'test@example.com',
    baseUrl: 'https://api.crossref.test',
    timeoutMs: 5000,
  }),
}));

import { CrossrefService } from '@/services/crossref/crossref-service.js';
import {
  BARE_DOI,
  parseDoi,
  parseFunderId,
  resolveWork,
  stripTrailingDoiPunctuation,
} from '@/services/crossref/doi.js';

/** Every route this service calls lives under the configured base URL. */
const CROSSREF = /^https:\/\/api\.crossref\.test\//;

const http = createFetchMock();

/** Answer every Crossref route with one body. */
function serve(body: unknown, init?: ResponseInit): void {
  http.route({ match: CROSSREF, respond: () => Response.json(body, init) });
}

/** Answer every Crossref route with a raw body — for non-JSON and error payloads. */
function serveRaw(body: string, init?: ResponseInit): void {
  http.route({ match: CROSSREF, respond: () => new Response(body, init) });
}

/**
 * What 0.6.0 sent first for each input its schemas took: the argument less a resolver or a `doi:`
 * scheme, and nothing else. A DOI can hold any of these characters, so one that resolves as typed
 * is never rewritten first.
 */
describe('parseDoi: the first request for a bare or resolver-wrapped DOI', () => {
  it.each([
    ['10.1038/nature12373', '10.1038/nature12373'],
    ['https://doi.org/10.1038/nature12373', '10.1038/nature12373'],
    ['http://dx.doi.org/10.1038/nature12373', '10.1038/nature12373'],
    ['HTTPS://DOI.ORG/10.1038/NATURE12373', '10.1038/NATURE12373'],
    ['Doi:10.1038/nature12373', '10.1038/nature12373'],
    ['doi:10.13039/100000001', '10.13039/100000001'],
    [
      '10.1002/(SICI)1097-4571(199806)49:8<693::AID-ASI4>3.0.CO;2-O',
      '10.1002/(SICI)1097-4571(199806)49:8<693::AID-ASI4>3.0.CO;2-O',
    ],
    [
      'https://doi.org/10.1002/(sici)1520-6769(199703)20:2<121::aid-nrc193>3.3.co;2-#',
      '10.1002/(sici)1520-6769(199703)20:2<121::aid-nrc193>3.3.co;2-#',
    ],
    ['https://doi.org/10.9734/ijanr/', '10.9734/ijanr/'],
    ['10.9734/ijanr/', '10.9734/ijanr/'],
    ['https://doi.org/10.1130/2008.4119(07)', '10.1130/2008.4119(07)'],
    ['https://doi.org/10.1016/S0140-6736%2820%2931180-6', '10.1016/S0140-6736%2820%2931180-6'],
    ['10.1016/S0140-6736%252820%252931180-6', '10.1016/S0140-6736%252820%252931180-6'],
    ['https://doi.org/10.1000/100%sure', '10.1000/100%sure'],
    ['https://doi.org/10.1000/caf%E9', '10.1000/caf%E9'],
    ['https://doi.org/10.1038/nature12373?utm=x', '10.1038/nature12373?utm=x'],
    ['https://doi.org/10.1038/nature12373#abstract', '10.1038/nature12373#abstract'],
    ['10.1038/nature12373.', '10.1038/nature12373.'],
    ['10.1000/"quoted"', '10.1000/"quoted"'],
    ['10.1000/Ωmega/é', '10.1000/Ωmega/é'],
    ['10.12677/数学.2020.1', '10.12677/数学.2020.1'],
    ['10.1038/nature12373\u200b', '10.1038/nature12373\u200b'],
    ['10.1038/\u00adnature12373', '10.1038/\u00adnature12373'],
    ['10.1000/doi:10.1001/x', '10.1000/doi:10.1001/x'],
    ['10.1000/https://doi.org/x', '10.1000/https://doi.org/x'],
  ])('%s', (raw, sent) => {
    expect(parseDoi(raw).doi).toBe(sent);
  });
});

describe('parseDoi: wrapping that comes off before the first request', () => {
  const NATURE = '10.1038/nature12373';
  const LANCET = '10.1016/S0140-6736(20)31180-6';
  const SICI = '10.1002/(sici)1520-6769(199703)20:2<121::aid-nrc193>3.3.co;2-#';

  it.each([
    // The resolver, on each of its hosts, scheme or none.
    [`doi.org/${NATURE}`, NATURE],
    [`dx.doi.org/${NATURE}`, NATURE],
    [`www.doi.org/${NATURE}`, NATURE],
    [`https://www.doi.org/${NATURE}`, NATURE],
    [`http://WWW.DOI.ORG/${NATURE}`, NATURE],
    [`https://doi.org/ ${NATURE}`, NATURE],
    // A label, before the DOI, before the resolver, and after it.
    [`DOI: ${NATURE}`, NATURE],
    [`DOI ${NATURE}`, NATURE],
    [`DOI${NATURE}`, NATURE],
    [`doi : ${NATURE}`, NATURE],
    [`DOI：${NATURE}`, NATURE],
    [`doi: https://doi.org/${NATURE}`, NATURE],
    [`https://doi.org/doi:${NATURE}`, NATURE],
    // Whitespace around it, and invisible characters before it.
    [` ${NATURE} `, NATURE],
    [`\u00a0${NATURE}\r\n`, NATURE],
    [`\u200b\u200e${NATURE}`, NATURE],
    [`\ufeff${NATURE}`, NATURE],
    [`${NATURE} \u200b`, NATURE],
    // One pair, with what the DOI itself opens and closes left alone.
    [`<https://doi.org/${NATURE}>`, NATURE],
    [`<${SICI}>`, SICI],
    [`(${LANCET})`, LANCET],
    [`[${NATURE}]`, NATURE],
    [`{${SICI}}`, SICI],
    [`"${NATURE}"`, NATURE],
    [`'${NATURE}'`, NATURE],
    [`\`${NATURE}\``, NATURE],
    [`“${NATURE}”`, NATURE],
    [`‘${NATURE}’`, NATURE],
    [`„${NATURE}“`, NATURE],
    [`«${NATURE}»`, NATURE],
    [`( doi:${NATURE} )`, NATURE],
    [`DOI: <https://doi.org/${NATURE}>`, NATURE],
    // The pair closed inside a sentence, and the opening half alone.
    [`(doi:${NATURE}).`, NATURE],
    [`(${LANCET}),`, LANCET],
    [`DOI={${NATURE}},`, NATURE],
    [`(${LANCET}`, LANCET],
    [`"${NATURE}`, NATURE],
    // An encoded slash: the text is no DOI until it is decoded, so the rest is decoded with it.
    ['https://doi.org/10.1016%2FS0140-6736%2820%2931180-6', LANCET],
    ['10.1016%2fS0140-6736(20)31180-6', LANCET],
  ])('%s', (raw, sent) => {
    expect(parseDoi(raw)).toEqual({ doi: sent });
  });

  it.each([
    'https://doi.org/10.1038/',
    '10.1038',
    'nature12373',
    'https://www.nature.com/articles/nature12373',
    'https://evil.example/doi.org/10.1038/nature12373',
    'https://notdoi.org/10.1038/nature12373',
    'https://doi.org.example.com/10.1038/nature12373',
    'doi.org.example.com/10.1038/nature12373',
    '10.1038/nature12373 10.1038/nature12374',
    // Text that goes on after the pair closes names more than what is in it.
    '[10.1038/nature12373](https://doi.org/10.1038/nature12373)',
    '(<https://doi.org/10.1038/nature12373>)',
    '10.1016%252FS0140-6736(20)31180-6',
    '100000001',
    '"',
    '',
    ' \u200b ',
  ])('reads no DOI in %j', (raw) => {
    expect(parseDoi(raw).doi).not.toMatch(BARE_DOI);
  });
});

describe('parseDoi: the DOI to try after a 404', () => {
  it.each([
    // Percent-encoding, once and twice, on a link and bare.
    ['https://doi.org/10.1016/S0140-6736%2820%2931180-6', '10.1016/S0140-6736(20)31180-6'],
    ['https://doi.org/10.1016/S0140-6736%252820%252931180-6', '10.1016/S0140-6736(20)31180-6'],
    ['10.1016/S0140-6736%2820%2931180-6', '10.1016/S0140-6736(20)31180-6'],
    [
      'https://doi.org/10.1002/%28SICI%291097-4571%28199806%2949%3A8%3C693%3A%3AAID-ASI4%3E3.0.CO%3B2-O',
      '10.1002/(SICI)1097-4571(199806)49:8<693::AID-ASI4>3.0.CO;2-O',
    ],
    ['https://doi.org/10.12677/%E6%95%B0%E5%AD%A6.2020.1', '10.12677/数学.2020.1'],
    ['https://doi.org/10.1000/%F0%9F%98%80', '10.1000/😀'],
    // An escape that encodes no character, whitespace, or a control stays beside ones that decode.
    ['https://doi.org/10.1000/a%28%E9%29', '10.1000/a(%E9)'],
    ['https://doi.org/10.1000/a%28%20%0A%29b', '10.1000/a(%20%0A)b'],
    ['https://doi.org/10.1000/%C0%AF%28x%29', '10.1000/%C0%AF(x)'],
    // Encoded whitespace at the end, beside sentence punctuation too.
    ['https://doi.org/10.1038/nature12373%20', '10.1038/nature12373'],
    ['https://doi.org/10.1038/nature12373%2520', '10.1038/nature12373'],
    ['https://doi.org/10.1038/nature12373%C2%A0%0D%0a', '10.1038/nature12373'],
    ['https://doi.org/10.1038/nature12373%20.', '10.1038/nature12373'],
    // What a link carries after the DOI, cut before anything is decoded.
    ['https://doi.org/10.1038/nature12373?utm=x', '10.1038/nature12373'],
    ['doi.org/10.1038/nature12373#abstract', '10.1038/nature12373'],
    ['https://doi.org/10.1038/nature12373/?a=/b#c', '10.1038/nature12373'],
    ['https://doi.org/10.1038/nature12373//', '10.1038/nature12373'],
    ['https://doi.org/10.1038/nature12373/.', '10.1038/nature12373'],
    ['https://doi.org/10.1000/foo(bar)/).', '10.1000/foo(bar)'],
    ['https://doi.org/10.1000/what%3F?utm=x', '10.1000/what?'],
    ['https://doi.org/10.1000/a%23b#c', '10.1000/a#b'],
    // A SICI's check character can be `#`, which starts no fragment there.
    [
      'https://doi.org/10.1002/(sici)1520-6769(199703)20:2<121::aid-nrc193>3.3.co;2-#.',
      '10.1002/(sici)1520-6769(199703)20:2<121::aid-nrc193>3.3.co;2-#',
    ],
    [
      'https://doi.org/10.1002/(SICI)1520-6769(199703)20:2%3C121::AID-NRC193%3E3.3.CO;2-#?utm=x',
      '10.1002/(SICI)1520-6769(199703)20:2<121::AID-NRC193>3.3.CO;2-#',
    ],
    [
      'https://doi.org/10.1002/(sici)1097-4571(199806)49:8<693::aid-asi4>3.0.co;2-o#abstract',
      '10.1002/(sici)1097-4571(199806)49:8<693::aid-asi4>3.0.co;2-o',
    ],
    ['https://doi.org/10.9734/ijanr%2F', '10.9734/ijanr/'],
    ['https://doi.org/10.1038%2Fnature12373?utm=x', '10.1038/nature12373'],
    // Invisible characters after the DOI or inside it, encoded or not.
    ['10.1038/nature12373\u200b', '10.1038/nature12373'],
    ['10.1038/\u00adnature\u206012373\u200f', '10.1038/nature12373'],
    ['https://doi.org/10.1038/nature12373%E2%80%8B', '10.1038/nature12373'],
    ['https://doi.org/10.1038/nature12373%EF%BB%BF', '10.1038/nature12373'],
    // Then sentence punctuation.
    ['10.1038/nature12373\u200b.', '10.1038/nature12373'],
    ['https://doi.org/10.1016/S0140-6736%2820%2931180-6).', '10.1016/S0140-6736(20)31180-6'],
    ['“10.1038/nature12373.”', '10.1038/nature12373'],
  ])('%s → %s', (raw, retryDoi) => {
    expect(parseDoi(raw).retryDoi).toBe(retryDoi);
  });

  it.each([
    ['a clean DOI', '10.1038/nature12373'],
    ['a SICI DOI', '10.1002/(SICI)1097-4571(199806)49:8<693::AID-ASI4>3.0.CO;2-O'],
    ['a bare DOI with a "?"', '10.1038/nature12373?utm=x'],
    ['a bare DOI with a "#"', '10.1000/x2-#'],
    ['a bare DOI ending in "/"', '10.9734/ijanr/'],
    ['an escape that is no character', 'https://doi.org/10.1000/100%sure'],
    ['an escape that is not UTF-8', 'https://doi.org/10.1000/caf%E9'],
    ['encoded whitespace inside', 'https://doi.org/10.1000/a%20b'],
    ['an encoded control character inside', 'https://doi.org/10.1000/a%00b'],
    ['a suffix that is only punctuation', '10.1038/.'],
    ['a suffix that is only encoded whitespace', 'https://doi.org/10.1038/%20'],
    ['a link with nothing before the "?"', 'https://doi.org/10.1038/?x=y'],
  ])('has none for %s', (_label, raw) => {
    expect(parseDoi(raw)).not.toHaveProperty('retryDoi');
  });
});

describe('parseDoi and parseFunderId cost', () => {
  it.each<[string, (size: number) => string]>([
    ['one long DOI ending in a break', (size) => `10.1000/${repeatWhole('a', size - 9)}\n`],
    ['breaks throughout', (size) => `10.1000/${repeatWhole('a\r\n', size - 8)}`],
    [
      'invisible characters between breaks',
      (size) => `10.1000/a${repeatWhole(' \u200b', size - 9)}`,
    ],
    ['many quotation marks', (size) => repeatWhole('"', size)],
    ['nested pairs', (size) => nestTo('(', '10.1000/a', ')', size)],
    ['escapes', (size) => `https://doi.org/10.1000/${repeatWhole('%2528', size - 24)}`],
    ['lead bytes with nothing after them', (size) => `10.1000/${repeatWhole('%E9', size - 8)}`],
    ['encoded whitespace', (size) => `10.1000/a${repeatWhole('%20.', size - 9)}`],
    ['slashes and closers', (size) => `https://doi.org/10.1000/a${repeatWhole('/).', size - 25)}`],
  ])(
    'parseDoi stays linear on %s',
    (_label, make) => {
      expectLinearScaling(make, parseDoi);
    },
    0,
  );

  it('parseFunderId stays linear on digits', () => {
    expectLinearScaling((size) => `${repeatWhole('1', size - 1)}.`, parseFunderId);
  }, 0);
});

describe('parseFunderId', () => {
  it.each([
    ['100000001', '100000001'],
    [' 100000001 ', '100000001'],
    ['"100000001"', '100000001'],
    ['10.13039/100000001', '10.13039/100000001'],
    ['https://doi.org/10.13039/100000001', '10.13039/100000001'],
    ['doi:10.13039/100000001', '10.13039/100000001'],
    ['DOI: 10.13039/501100001711', '10.13039/501100001711'],
    ['www.doi.org/10.13039/100000001', '10.13039/100000001'],
    ['<https://doi.org/10.13039/100000001>', '10.13039/100000001'],
    ['https://doi.org/10.13039%2F100000001', '10.13039/100000001'],
  ])('reads %s as %s', (raw, id) => {
    expect(parseFunderId(raw)).toBe(id);
  });

  it.each([
    // A label or a link names a DOI, and an ID alone is not one.
    'doi:100000001',
    'https://doi.org/100000001',
    // An ID is digits only, so nothing may follow them.
    '100000001.',
    '10.13039/100000001.',
    '10.13039/100000001/',
    'https://doi.org/10.13039/100000001?x=y',
    '10.1038/100000001',
    '10.13039/',
    'NSF',
    '  ',
  ])('refuses %j', (raw) => {
    expect(parseFunderId(raw)).toBeUndefined();
  });
});

describe('stripTrailingDoiPunctuation', () => {
  it.each([
    ['period', '10.1038/S41586-020-2649-2.', '10.1038/S41586-020-2649-2'],
    ['comma', '10.1038/nature12373,', '10.1038/nature12373'],
    ['semicolon', '10.1038/nature12373;', '10.1038/nature12373'],
    ['colon', '10.1038/nature12373:', '10.1038/nature12373'],
    ['double quote', '10.1038/nature12373"', '10.1038/nature12373'],
    ['single quote', "10.1038/nature12373'", '10.1038/nature12373'],
    [
      'unbalanced closing paren with internal balanced pair',
      '10.1016/S0140-6736(20)31180-6)',
      '10.1016/S0140-6736(20)31180-6',
    ],
    [
      'mixed run ). with internal balanced pair',
      '10.1016/S0140-6736(20)31180-6).',
      '10.1016/S0140-6736(20)31180-6',
    ],
    ['extra closing paren after balanced trailing paren', '10.1000/foo(bar)).', '10.1000/foo(bar)'],
    [
      'extra closing bracket after balanced trailing bracket',
      '10.1000/foo[bar]].',
      '10.1000/foo[bar]',
    ],
    ['mixed unbalanced delimiters and quotes', '10.1000/foo)]."\'', '10.1000/foo'],
    ['curly quotes', '10.1000/foo.”’', '10.1000/foo'],
    ['full-width punctuation', '10.1000/foo）。', '10.1000/foo'],
    [
      'a closing angle bracket the DOI never opens',
      '10.1002/x(1997)20:2<121::aid-x>3.3.co;2-9>',
      '10.1002/x(1997)20:2<121::aid-x>3.3.co;2-9',
    ],
    ['a closing brace', '10.1000/foo},', '10.1000/foo'],
    ['encoded whitespace among punctuation', '10.1000/foo%20.%0A)', '10.1000/foo'],
    ['empty suffix leaves trailing slash', '10.1038/.', '10.1038/'],
    ['empty suffix with mixed run', '10.1038/.)]', '10.1038/'],
  ])('strips %s: %s → %s', (_label, input, expected) => {
    expect(stripTrailingDoiPunctuation(input)).toBe(expected);
  });

  it.each([
    ['clean DOI', '10.1038/nature12373'],
    ['balanced trailing paren', '10.1000/foo(bar)'],
    ['balanced trailing bracket', '10.1000/foo[bar]'],
    ['balanced trailing angle bracket', '10.1000/foo<bar>'],
    ['an escape that is not whitespace', '10.1000/foo%29'],
    ['nested balanced parens', '10.1000/a(b(c))'],
    ['trailing slash alone', '10.1038/'],
  ])('leaves %s unchanged: %s', (_label, input) => {
    expect(stripTrailingDoiPunctuation(input)).toBe(input);
  });

  it.each<[string, (size: number) => string]>([
    ['repeated trailing punctuation', (size) => `10.1000/a${repeatWhole('.,;:', size - 9)}`],
    ['unmatched trailing closing parens', (size) => `10.1000/a${repeatWhole(')', size - 9)}`],
    ['unmatched mixed delimiter runs', (size) => `10.1000/a${repeatWhole(').]', size - 9)}`],
    [
      'nested balanced parens with trailing period',
      (size) => `${nestTo('(', '10.1000/a', ')', size - 1)}.`,
    ],
    [
      'line breaks ahead of trailing delimiter run',
      (size) => `10.1000/${repeatWhole('a\r\n', size - 12)}).`,
    ],
  ])(
    'stays linear on %s',
    (_label, make) => {
      expectLinearScaling(make, stripTrailingDoiPunctuation);
    },
    0,
  );
});

describe('resolveWork', () => {
  let service: CrossrefService;

  beforeEach(() => {
    vi.useFakeTimers();
    http.reset();
    http.install();
    service = new CrossrefService();
  });

  afterEach(() => {
    http.restore();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('returns on first hit without retrying or querying doiRA', async () => {
    serve(makeSingleEnvelope({ DOI: '10.1038/nature12373', type: 'journal-article' }));

    const resolved = await resolveWork(
      service,
      parseDoi('https://doi.org/10.1038/nature12373'),
      createMockContext(),
    );

    expect(resolved).toMatchObject({
      found: true,
      resolvedDoi: '10.1038/nature12373',
      raw: { DOI: '10.1038/nature12373' },
    });
    expect(resolved.found && resolved.retriedFrom).toBeUndefined();
    expect(http.calls).toHaveLength(1);
  });

  it('retries once on 404 without trailing punctuation and records retriedFrom', async () => {
    http.route(
      {
        match: /\/works\/10\.1038%2FS41586-020-2649-2\.$/,
        respond: () => new Response('Resource not found.', { status: 404 }),
      },
      {
        match: /\/works\/10\.1038%2FS41586-020-2649-2$/,
        respond: () =>
          Response.json(
            makeSingleEnvelope({ DOI: '10.1038/s41586-020-2649-2', type: 'journal-article' }),
          ),
      },
    );

    const resolved = await resolveWork(
      service,
      parseDoi('10.1038/S41586-020-2649-2.'),
      createMockContext(),
    );

    expect(resolved).toMatchObject({
      found: true,
      resolvedDoi: '10.1038/S41586-020-2649-2',
      retriedFrom: '10.1038/S41586-020-2649-2.',
      raw: { DOI: '10.1038/s41586-020-2649-2' },
    });
    expect(http.calls).toHaveLength(2);
  });

  it('sends a DOI that resolves as typed once, whatever a cleanup would have made of it', async () => {
    const doi = '10.9734/ijanr/';
    serve(makeSingleEnvelope({ DOI: doi, type: 'journal' }));

    const reading = parseDoi(`https://doi.org/${doi}`);
    const resolved = await resolveWork(service, reading, createMockContext());

    expect(reading.retryDoi).toBe('10.9734/ijanr');
    expect(resolved).toMatchObject({ found: true, resolvedDoi: doi });
    expect(resolved).not.toHaveProperty('retriedFrom');
    expect(http.calls.map((c) => c.request.url)).toEqual([
      'https://api.crossref.test/works/10.9734%2Fijanr%2F',
    ]);
  });

  it('tries an encoded link as typed, then with every cleanup at once, and no third time', async () => {
    http.route(
      {
        match: /\/works\/10\.1016%2FS0140-6736\(20\)31180-6$/,
        respond: () => Response.json(makeSingleEnvelope({ DOI: '10.1016/s0140-6736(20)31180-6' })),
      },
      {
        match: CROSSREF,
        respond: () => new Response('Resource not found.', { status: 404 }),
      },
    );

    const resolved = await resolveWork(
      service,
      parseDoi('https://doi.org/10.1016/S0140-6736%252820%252931180-6?utm_source=x'),
      createMockContext(),
    );

    expect(resolved).toMatchObject({
      found: true,
      resolvedDoi: '10.1016/S0140-6736(20)31180-6',
      retriedFrom: '10.1016/S0140-6736%252820%252931180-6?utm_source=x',
    });
    expect(http.calls.map((c) => c.request.url)).toEqual([
      'https://api.crossref.test/works/10.1016%2FS0140-6736%25252820%25252931180-6%3Futm_source%3Dx',
      'https://api.crossref.test/works/10.1016%2FS0140-6736(20)31180-6',
    ]);
  });

  it('skips retry and queries doiRA with original DOI when stripping empties the suffix (10.1038/.)', async () => {
    http.route(
      {
        match: /^https:\/\/api\.crossref\.test\/works\//,
        respond: () => new Response('Resource not found.', { status: 404 }),
      },
      {
        match: /^https:\/\/doi\.org\/doiRA\//,
        respond: () => Response.json([{ DOI: '10.1038/.', status: 'DOI does not exist' }]),
      },
    );

    const resolved = await resolveWork(service, parseDoi('10.1038/.'), createMockContext());

    expect(resolved).toEqual({ found: false, lookup: { kind: 'unregistered' } });
    expect(http.calls.map((c) => c.request.url)).toEqual([
      'https://api.crossref.test/works/10.1038%2F.',
      'https://doi.org/doiRA/10.1038%2F.',
    ]);
  });

  it('on double miss, queries doiRA with the stripped DOI and returns lookupDoi', async () => {
    http.route(
      {
        match: /^https:\/\/api\.crossref\.test\/works\//,
        respond: () => new Response('Resource not found.', { status: 404 }),
      },
      {
        match: /^https:\/\/doi\.org\/doiRA\/10\.5281%2Fzenodo\.3242074$/,
        respond: () => Response.json([{ DOI: '10.5281/zenodo.3242074', RA: 'DataCite' }]),
      },
      {
        match: /^https:\/\/doi\.org\/10\.5281%2Fzenodo\.3242074$/,
        respond: () =>
          new Response(JSON.stringify({ title: 'Zenodo work' }), {
            status: 200,
            headers: { 'content-type': 'application/vnd.citationstyles.csl+json' },
          }),
      },
    );

    const resolved = await resolveWork(
      service,
      parseDoi('10.5281/zenodo.3242074.'),
      createMockContext(),
    );

    expect(resolved).toEqual({
      found: false,
      lookupDoi: '10.5281/zenodo.3242074',
      lookup: { kind: 'registered', agency: 'DataCite', citation: { title: 'Zenodo work' } },
    });
  });

  it('propagates non-404 errors immediately without retrying', async () => {
    serveRaw('down', { status: 503 });

    await expect(
      settle(resolveWork(service, parseDoi('10.1038/S41586-020-2649-2.'), createMockContext())),
    ).rejects.toMatchObject({ data: { reason: 'upstream_unavailable' } });

    expect(http.calls.every((c) => c.request.url.endsWith('10.1038%2FS41586-020-2649-2.'))).toBe(
      true,
    );
  });

  it('propagates 429 rate_limited and request_timeout without retrying the stripped DOI', async () => {
    serveRaw('slow down', { status: 429, headers: { 'retry-after': '1' } });

    await expect(
      settle(resolveWork(service, parseDoi('10.1038/S41586-020-2649-2.'), createMockContext())),
    ).rejects.toMatchObject({ data: { reason: 'rate_limited' } });

    expect(http.calls.every((c) => c.request.url.endsWith('10.1038%2FS41586-020-2649-2.'))).toBe(
      true,
    );

    http.reset();
    http.route({
      match: /\/works\//,
      respond: (req) => hang(req),
    });

    await expect(
      settle(resolveWork(service, parseDoi('10.1038/S41586-020-2649-2.'), createMockContext())),
    ).rejects.toMatchObject({ data: { reason: 'request_timeout' } });

    expect(http.calls.every((c) => c.request.url.endsWith('10.1038%2FS41586-020-2649-2.'))).toBe(
      true,
    );
  });
});
