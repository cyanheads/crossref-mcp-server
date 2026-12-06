/**
 * @fileoverview Tests for `mdText`, the escape every deposited value passes through on its way
 * into the Markdown `format()` builds.
 * @module tests/tools/markdown-text.test
 */

import { HtmlRenderer, Parser } from 'commonmark';
import { describe, expect, it } from 'vitest';
import {
  mdText,
  mdTextAtLineStart,
  mdTextInHeading,
  mdTextInListItem,
} from '@/mcp-server/tools/markdown-text.js';
import { renderedText } from '../helpers/content.js';
import { expectLinearScaling, repeatTo } from '../helpers/scaling.js';

/**
 * The two line-break shapes every timing suite here carries: one long line ending in a break,
 * and breaks throughout.
 */
const LINE_BREAK_SHAPES: Array<[string, (size: number) => string]> = [
  ['one long line ending in a break', (size) => `${repeatTo('x #', size - 2)}\ny`],
  ['breaks throughout', (size) => repeatTo('  \r\n', size)],
];

describe('mdText', () => {
  /**
   * The brackets normalization keeps on purpose are exactly the ones a renderer would consume
   * next: an element name it does not know is rendered as its children alone, so the address,
   * the accession, or the phrase inside the tag is what the reader loses.
   */
  it('escapes a bracket only in the shapes a renderer reads as markup', () => {
    expect(
      mdText('<jats:ext-link xlink:href="https://x.org/a">https://x.org/</jats:ext-link>'),
    ).toBe('\\<jats:ext-link xlink:href="https://x.org/a">https://x.org/\\</jats:ext-link>');
    expect(mdText('International <IR> Framework')).toBe('International \\<IR> Framework');
    expect(mdText('Zement-Kalk-Gips. <Go to ISI>://WOS:A1991')).toBe(
      'Zement-Kalk-Gips. \\<Go to ISI>://WOS:A1991',
    );
    expect(mdText('deposited as <p> by the publisher')).toBe('deposited as \\<p> by the publisher');
  });

  /**
   * A bracketed URL is the case the whole rule was written around, and it is escaped for the
   * same reason a tag is: a renderer reads it as an autolink and keeps the address while eating
   * the two brackets the publisher typed around it. The reader is meant to see what was
   * deposited, which here includes the brackets.
   */
  it('escapes a bracketed URL, which a renderer reads as an autolink', () => {
    expect(mdText('FAOSTAT. <http://faostat.fao.org/site/291/default.aspx>.')).toBe(
      'FAOSTAT. \\<http://faostat.fao.org/site/291/default.aspx>.',
    );
    expect(mdText('online at <www.voith.com>')).toBe('online at \\<www.voith.com>');
  });

  /**
   * A bracket the strip kept because it is not tag-shaped is not tag-shaped to a renderer
   * either — those survivors reach `content[]` byte-exact, with nothing added.
   */
  it('leaves a bracket no renderer would read as markup', () => {
    for (const survivor of [
      'Silicon <100> nanowires',
      '10.1002/(SICI)1097-461X(1998)66:2<131::AID-QUA4>3.0.CO;2-W',
      'ZnxFe3-xO4 (0.01 < x > 0.8) nanoparticles',
      'binding affinity was < 10 nM',
    ]) {
      expect(mdText(survivor)).toBe(survivor);
    }
  });

  /**
   * The escape mirrors the decode. A value still spelled with a character reference carries one
   * the decode leaves as deposited — a name the table lacks, a numeric reference naming no
   * scalar — or was relayed as deposited, and it has to stay text on both surfaces; a bare
   * ampersand somebody typed is left bare, which is the common case by two orders of magnitude.
   */
  it('escapes an ampersand only where it heads a character reference', () => {
    expect(mdText('Double-escaped &lt;i&gt; stays escaped')).toBe(
      'Double-escaped \\&lt;i\\&gt; stays escaped',
    );
    expect(mdText('a&#10;b and a&#x41;b')).toBe('a\\&#10;b and a\\&#x41;b');
    expect(mdText('Taylor & Francis, R&D, ?a=1&lang=en')).toBe(
      'Taylor & Francis, R&D, ?a=1&lang=en',
    );
    expect(mdText('Nuc. Sci. &Eng 2013')).toBe('Nuc. Sci. &Eng 2013');
  });

  /** Emphasis, code, and strikethrough markers are consumed wherever they pair. */
  it('escapes the emphasis, code, and strikethrough markers', () => {
    expect(mdText('A*STAR, Singapore')).toBe('A\\*STAR, Singapore');
    expect(mdText('Protocols `awk` and ~~struck~~')).toBe(
      'Protocols \\`awk\\` and \\~\\~struck\\~\\~',
    );
    expect(mdText('*Journal of Physics*')).toBe('\\*Journal of Physics\\*');
  });

  /**
   * An underscore is escaped where CommonMark could read it as an emphasis delimiter, and left
   * bare between two letters or digits, where it cannot: a pair of TeX subscripts is otherwise
   * read as emphasis, and the text between them loses both underscores to it.
   */
  it('escapes an underscore only where it could delimit emphasis', () => {
    expect(mdText('the TP53_HUMAN entry and x_i')).toBe('the TP53_HUMAN entry and x_i');
    expect(mdText('Δ_pu and 東京_大学')).toBe('Δ_pu and 東京_大学');
    expect(mdText('a _title_ and $$k_{\\bot }$$')).toBe('a \\_title\\_ and $$k\\_{\\bot }$$');
    expect(mdText('snake__case_ and _')).toBe('snake\\_\\_case\\_ and \\_');
  });

  /** Checked with the CommonMark reference renderer rather than by the shape of the escape. */
  it('keeps every underscore a CommonMark reader would otherwise consume', () => {
    const render = (markdown: string) => new HtmlRenderer().render(new Parser().parse(markdown));
    const tex = '\\sqrt {m}\\in \\mathbb {Q} _{5}\\setminus \\mathbb {Q}, and \\mathbb {Q}_{p}';

    expect(render(tex)).toContain('<em>');
    expect(render(mdText(tex))).toBe(`<p>${tex}</p>\n`);
    expect(render(mdText('the TP53_HUMAN entry'))).toBe('<p>the TP53_HUMAN entry</p>\n');
    expect(render(mdText('a _title_ here'))).toBe('<p>a _title_ here</p>\n');
  });

  /**
   * A `[` is a citation marker or a bracketed formula far more often than a link opener, so the
   * escape lands on the `]` that would complete the pair instead.
   */
  it('escapes a bracket pair only where a link would form', () => {
    expect(mdText('uptake of [18F]FDG in [Ca2+] buffer [1,2]')).toBe(
      'uptake of [18F]FDG in [Ca2+] buffer [1,2]',
    );
    expect(mdText('see [the report](http://evil.example/x)')).toBe(
      'see [the report\\](http://evil.example/x)',
    );
    expect(mdText('see [the report][ref]')).toBe('see [the report\\][ref]');
  });

  /**
   * A backslash is consumed only in front of the punctuation it can escape, so a TeX control
   * word survives untouched while a TeX escape keeps the backslash the deposit carried.
   */
  it('escapes a backslash only where a reader would let it escape something', () => {
    expect(mdText('$$k_{\\bot }$$ and \\hbox')).toBe('$$k\\_{\\bot }$$ and \\hbox');
    expect(mdText('50\\% of \\$5')).toBe('50\\\\% of \\\\$5');
  });

  /**
   * A value is followed by whatever `format()` writes after it: a line break, where a backslash
   * ending the value is read as a hard line break and dropped, or the `*` closing the emphasis
   * around a subtitle, which the backslash escapes instead of letting it close.
   */
  it('escapes a backslash that ends the value, whatever follows it on the line', () => {
    expect(mdText('Foo\\')).toBe('Foo\\\\');
    expect(mdText('Foo\\\\')).toBe('Foo\\\\\\\\');
    expect(renderedText(`**Publisher:** ${mdText('Foo\\')}\n**Journal:** Bar`)).toBe(
      'Publisher: Foo\\\nJournal: Bar\n',
    );
    expect(renderedText(`**Publisher:** ${mdText('Foo\\\\')}\n**Journal:** Bar`)).toBe(
      'Publisher: Foo\\\\\nJournal: Bar\n',
    );
    expect(new HtmlRenderer().render(new Parser().parse(`*${mdText('Foo\\')}*`))).toBe(
      '<p><em>Foo\\</em></p>\n',
    );
  });

  /**
   * `#` is inert inside a line, so the inline escape leaves it alone wherever it sits. The
   * heading entry point below renders these values exactly this way.
   */
  it('leaves a # alone wherever it sits in the value', () => {
    expect(mdText('C#')).toBe('C#');
    expect(mdText('a # b')).toBe('a # b');
    expect(mdText('Issue # 3')).toBe('Issue # 3');
    expect(mdText('Programming in F #')).toBe('Programming in F #');
    expect(mdText('Use \\#')).toBe('Use \\\\#');
  });

  /**
   * The escape only ever inserts a backslash. Nothing a deposit carried is removed, reordered,
   * or replaced — which is the whole point of doing this at the render boundary rather than in
   * the value.
   */
  it('never costs the deposit a character', () => {
    for (const value of [
      '<jats:ext-link xlink:href="NCT06494904">NCT06494904</jats:ext-link>',
      'Silicon <100> nanowires & <IR> and ~1.5 μs',
      'Deposited as &amp;lt;i&amp;gt; with *stars* and `ticks`',
      'A*STAR [18F]FDG TP53_HUMAN $$k_{\\bot }$$ 50\\%',
    ]) {
      expect(mdText(value).replaceAll('\\', '')).toBe(value.replaceAll('\\', ''));
      expect(mdText(value).length).toBeGreaterThanOrEqual(value.length);
    }
  });

  it('leaves a value carrying nothing active byte-exact', () => {
    const plain = 'Intruder negative-parity states of neutron-rich Si33';
    expect(mdText(plain)).toBe(plain);
  });

  /**
   * A block marker is inert anywhere but column zero, and nearly every value this server renders
   * sits behind a heading, a bullet, or a bold label. Escaping one here would be a backslash in
   * front of the leading hyphen of every title that starts with one.
   */
  it('leaves a block marker alone, because a value it escapes is rendered mid-line', () => {
    for (const value of [
      '- Abstract: Lung cancer is a major health problem',
      '19. yüzyılın ikinci yarısından itibaren',
      '# 1 in a series of case reports',
      '> 90% of samples',
    ]) {
      expect(mdText(value)).toBe(value);
    }
  });

  /**
   * Every alternative is a single character and every quantifier inside a lookahead is bounded,
   * so an entity-dense or bracket-dense deposit costs a fixed amount of work per character. Two
   * performance defects of exactly this shape have shipped in this module before.
   */
  it.each([
    ['an unterminated entity name', (size: number) => `&${'a'.repeat(size - 1)}`],
    ['ampersands before a name', (size: number) => '&'.repeat(size / 2) + 'a'.repeat(size / 2)],
    ['an unterminated tag name', (size: number) => `<${'a'.repeat(size - 1)}`],
    ['backslashes', (size: number) => '\\'.repeat(size)],
    ['closing brackets', (size: number) => ']'.repeat(size)],
    ['underscores', (size: number) => '_'.repeat(size)],
    ['intraword underscores', (size: number) => repeatTo('a_', size)],
    ['letters ending in a backslash', (size: number) => `${'a'.repeat(size - 1)}\\`],
    ...LINE_BREAK_SHAPES,
  ])(
    'stays linear on %s',
    (_name, make) => {
      expectLinearScaling(make, mdText);
    },
    0,
  );
});

/**
 * The same escape for a value that *begins* a line, where a marker is not presented differently
 * but consumed: the reader loses the `19.` that names a century and the `- ` a publisher typed.
 */
describe('mdTextAtLineStart', () => {
  it('escapes the marker a block construct opens on', () => {
    expect(mdTextAtLineStart('- Abstract: Lung cancer is a major health problem')).toBe(
      '\\- Abstract: Lung cancer is a major health problem',
    );
    expect(mdTextAtLineStart('19. yüzyılın ikinci yarısından')).toBe(
      '19\\. yüzyılın ikinci yarısından',
    );
    expect(mdTextAtLineStart('1) Introduction. A Markov Renewal Process')).toBe(
      '1\\) Introduction. A Markov Renewal Process',
    );
    expect(mdTextAtLineStart('# 1 in a series')).toBe('\\# 1 in a series');
    expect(mdTextAtLineStart('> 90% of samples')).toBe('\\> 90% of samples');
    expect(mdTextAtLineStart('+ supplementary data')).toBe('\\+ supplementary data');
  });

  /**
   * A line of nothing but `-` or `=` is a thematic break or a setext underline: the line is
   * consumed whole, and a setext underline turns the `**Abstract:**` label above it into a
   * heading. Escaping one of the marks is what leaves both lines as they were deposited.
   */
  it('escapes a value that is nothing but break marks', () => {
    expect(mdTextAtLineStart('-')).toBe('\\-');
    expect(mdTextAtLineStart('---')).toBe('--\\-');
    expect(mdTextAtLineStart('--- ')).toBe('--\\- ');
    expect(mdTextAtLineStart('===')).toBe('==\\=');
    expect(mdTextAtLineStart('=== \t')).toBe('==\\= \t');
    expect(mdTextAtLineStart('-- -')).toBe('\\-- -');
  });

  /**
   * A bracketed label at column zero followed by `:` opens a link reference definition, which a
   * renderer consumes whole — label, colon, and destination. The colon can be the value's own or
   * the one `format()` writes after it (`- [unlisted]: 257`), so a label that ends the value is
   * escaped too. A bracket no colon follows opens nothing and stays bare.
   */
  it('escapes a bracketed label that a colon can turn into a link reference definition', () => {
    expect(mdTextAtLineStart('[unlisted]')).toBe('\\[unlisted]');
    expect(mdTextAtLineStart('[1]: https://example.org/a')).toBe('\\[1]: https://example.org/a');
    expect(mdTextAtLineStart('[18F]FDG uptake in tumours')).toBe('[18F]FDG uptake in tumours');
    expect(mdTextAtLineStart('[Ca2+] rises after stimulation')).toBe(
      '[Ca2+] rises after stimulation',
    );
    // CommonMark allows a label at most 999 characters, so a longer bracket opens nothing.
    const overlong = `[${'a'.repeat(1000)}]: 3`;
    expect(mdTextAtLineStart(overlong)).toBe(overlong);
  });

  /**
   * The digits are what the reader came for, so the escape lands on the delimiter. A backslash
   * in front of a digit is not an escape a renderer resolves — it would show as `\19.`.
   */
  it('escapes the delimiter of an ordered-list marker, never the number', () => {
    expect(mdTextAtLineStart('100. rocznica plebiscytu')).toBe('100\\. rocznica plebiscytu');
    expect(mdTextAtLineStart('1. Cerebral RNA of adult rats')).toBe(
      '1\\. Cerebral RNA of adult rats',
    );
  });

  /**
   * Only where a block construct actually opens. A marker further along the line is inert, and
   * so is a leading character that no space follows — which is the far commoner value and the
   * reason the escape tests the construct rather than the character.
   */
  it('escapes nothing where no block construct can open', () => {
    for (const value of [
      'Intruder negative-parity states of neutron-rich Si33',
      'Results. - No significant difference was found',
      '2.25Cr1Mo0.25V steel has better high temperature strength',
      '1.8-MeV proton irradiation to a fluence of 1014/cm2',
      '-- no abstract provided by author --',
      '#1 ranked framework',
    ]) {
      expect(mdTextAtLineStart(value)).toBe(value);
    }
  });

  /**
   * The inline pass runs first, so a leading character it already escaped is behind a backslash
   * and no longer opens anything, and the two passes never escape each other's output.
   */
  it('composes with the inline escape rather than doubling it', () => {
    expect(mdTextAtLineStart('*Not* an emphasis the server wrote')).toBe(
      '\\*Not\\* an emphasis the server wrote',
    );
    expect(mdTextAtLineStart('<p> deposited by the publisher')).toBe(
      '\\<p> deposited by the publisher',
    );
    expect(mdTextAtLineStart('- see [the report](http://x.example/a)')).toBe(
      '\\- see [the report\\](http://x.example/a)',
    );
  });

  /** The escape only ever inserts a backslash — no deposit loses a character to it. */
  it('never costs the deposit a character', () => {
    for (const value of [
      '- Abstract: Lung cancer',
      '19. yüzyılın *ikinci* yarısından &lt; sonra',
      '#1 ranked <IR> framework',
    ]) {
      expect(mdTextAtLineStart(value).replaceAll('\\', '')).toBe(value.replaceAll('\\', ''));
    }
  });

  /**
   * Anchored, so the opener is tried at one position: a marker costs the same whatever follows
   * it, and a bracketed label is read at most once to its closing bracket.
   */
  it.each([
    ['a run of digits', (size: number) => '9'.repeat(size)],
    ['a run of hyphens', (size: number) => '-'.repeat(size)],
    [
      'hyphens followed by spaces then non-break text',
      (size: number) =>
        `${'-'.repeat(Math.floor(size / 2))}${' '.repeat(Math.floor(size / 2) - 1)}x`,
    ],
    ['spaced hyphens ending in non-break text', (size: number) => `${repeatTo('- ', size - 1)}x`],
    ['a heading marker before quote markers', (size: number) => `#${'>'.repeat(size - 1)}`],
    ['an unclosed label', (size: number) => `[${'a'.repeat(size - 1)}`],
    ['an unclosed label of backslashes', (size: number) => `[${'\\'.repeat(size - 1)}`],
  ])(
    'stays linear on %s',
    (_name, make) => {
      expectLinearScaling(make, mdTextAtLineStart);
    },
    0,
  );
});

/**
 * The line-start escape for a value that opens a `- ` list item and can run over several lines,
 * as an unnormalized facet value can. Every line begins a Markdown line, so every line is escaped
 * as one, and each line after a break is indented under the item, where a blank line cannot end
 * it.
 */
describe('mdTextInListItem', () => {
  it('is the line-start escape on a value of one line', () => {
    for (const value of ['[unlisted]', '- Abstract: x', '19. yüzyılın', '*x* and y', 'Plain']) {
      expect(mdTextInListItem(value)).toBe(mdTextAtLineStart(value));
    }
  });

  it.each([
    ['College of Medicine,\nQU Health\nQatar', 'College of Medicine,\n  QU Health\n  Qatar'],
    ['University of X\n- Department of Y', 'University of X\n  \\- Department of Y'],
    ['Hospital A\r\n2. Clinic B', 'Hospital A\r\n  2\\. Clinic B'],
    ['Institute\r# Lab', 'Institute\r  \\# Lab'],
    ['Centre\n\n> Annex', 'Centre\n  \n  \\> Annex'],
    ['Faculty\n  - Unit', 'Faculty\n    \\- Unit'],
    ['Ends in a backslash\\\nNext', 'Ends in a backslash\\\\\n  Next'],
  ])('escapes each line of %j as a line start, indented under the item', (value, escaped) => {
    expect(mdTextInListItem(value)).toBe(escaped);
  });

  /** It inserts backslashes and the indent after each line ending, and removes nothing. */
  it('never costs the deposit a character', () => {
    for (const value of ['A\n- B', 'A\r\n\r\n# B', 'A\r  > B', '[x]\n[y]:']) {
      const inserted = mdTextInListItem(value).replace(/(\r\n?|\n) {2}/g, '$1');
      expect(inserted.replaceAll('\\', '')).toBe(value.replaceAll('\\', ''));
    }
  });

  it.each([
    ['line breaks before list markers', (size: number) => repeatTo('\n- ', size)],
    ['line breaks before indentation', (size: number) => repeatTo('\n \t', size)],
    ['lines opening unclosed labels', (size: number) => repeatTo('\n[aaaaaaaa', size)],
    ...LINE_BREAK_SHAPES,
  ])(
    'stays linear on %s',
    (_name, make) => {
      expectLinearScaling(make, mdTextInListItem);
    },
    0,
  );
});

/**
 * The same escape for a value that ends a heading line. A run of `#` that ends the line and
 * follows a space is the heading's optional closing sequence, which the renderer drops — and a
 * value made only of `#` is all closing sequence, so the heading renders empty.
 */
describe('mdTextInHeading', () => {
  /** Read back the way a CommonMark client reads it, at both heading levels the tools write. */
  it.each([
    ['Programming in F #', 'Programming in F \\#'],
    ['Notes ##', 'Notes #\\#'],
    ['#', '\\#'],
    ['##', '#\\#'],
    ['#######', '######\\#'],
    ['F\t#', 'F\t\\#'],
  ])('keeps the trailing # run of %j in the heading text', (value, escaped) => {
    expect(mdTextInHeading(value)).toBe(escaped);
    expect(renderedText(`## ${mdTextInHeading(value)}`)).toBe(`${value}\n`);
    expect(renderedText(`### ${mdTextInHeading(value)}`)).toBe(`${value}\n`);
  });

  /**
   * A `#` run that no space precedes, or that something follows, closes nothing, and the value
   * renders exactly as the inline escape renders it.
   */
  it.each([
    ['C#', 'C#'],
    ['a # b', 'a # b'],
    ['Issue # 3', 'Issue # 3'],
    ['Use \\#', 'Use \\\\#'],
    ['x \\##', 'x \\\\##'],
    ['F #\\', 'F #\\\\'],
  ])('renders %j exactly as the inline escape does', (value, escaped) => {
    expect(mdTextInHeading(value)).toBe(escaped);
    expect(mdTextInHeading(value)).toBe(mdText(value));
    expect(renderedText(`## ${mdTextInHeading(value)}`)).toBe(`${value}\n`);
  });

  /** The inline pass runs first, so the escape it adds composes with the heading one. */
  it('composes with the inline escape', () => {
    expect(mdTextInHeading('*Starred* <i>tag</i> #')).toBe('\\*Starred\\* \\<i>tag\\</i> \\#');
    expect(renderedText(`## ${mdTextInHeading('*Starred* <i>tag</i> #')}`)).toBe(
      '*Starred* <i>tag</i> #\n',
    );
  });

  /** The escape only ever inserts a backslash — no deposit loses a character to it. */
  it('never costs the deposit a character', () => {
    for (const value of ['Programming in F #', '#######', 'Notes ## *x* ##', 'Use \\# #']) {
      expect(mdTextInHeading(value).replaceAll('\\', '')).toBe(value.replaceAll('\\', ''));
    }
  });

  /**
   * The closing run is matched from its first `#` alone: the character before it is tested once,
   * never the run, so a value dense with `#` costs a fixed amount of work per character.
   */
  it.each([
    ['a run of # after a space, ending in a letter', (size: number) => ` ${'#'.repeat(size - 2)}x`],
    ['a run of # after a space, ending the value', (size: number) => ` ${'#'.repeat(size - 1)}`],
    ['a run of # with nothing before it', (size: number) => '#'.repeat(size)],
    ['spaced # runs', (size: number) => repeatTo(' ##', size)],
    ...LINE_BREAK_SHAPES,
  ])(
    'stays linear on %s',
    (_name, make) => {
      expectLinearScaling(make, mdTextInHeading);
    },
    0,
  );
});
