/**
 * @fileoverview `mdText` — the escape a deposited string passes through on its way into the
 * Markdown that every tool's `format()` builds, so that a character the deposit carried
 * reaches a `content[]` reader as itself rather than as markup.
 *
 * `structuredContent` and `content[]` are two surfaces over the same values, and a reader of
 * the second must not lose what a reader of the first keeps. Normalization already decides
 * which brackets are markup and which are content; the ones it keeps are kept because deleting
 * them would cost the reader an address, a Miller index, a DOI fragment, or a phrase somebody
 * typed. Interpolated raw into a Markdown line, several of those are read a second time — this
 * time by the client's renderer, which consumes an unknown element as its children alone and
 * resolves a character reference the decode left spelled. What the strip protected, the render
 * then deletes.
 *
 * The escape belongs here rather than in normalization because normalization decides what the
 * value *is* and `format()` decides how it is *shown*. A backslash written into the value
 * itself would reach `structuredContent`, whose contract is the deposited text; written here it
 * reaches only the surface that needs it, and the two surfaces then agree on every character.
 *
 * Four entry points, because two classes of construct depend on where the value is placed
 * rather than on what it contains: `mdText` for a value rendered inside a line,
 * `mdTextAtLineStart` for one rendered at column zero, where a leading `#`, `>`, `-`, or `19.`
 * opens a block and the renderer eats the marker, `mdTextInListItem` for one that opens a list
 * item and may run to more than one line, each of which begins a line, and `mdTextInHeading` for
 * one that ends a heading line, where a trailing `#` run closes the heading and the renderer eats
 * the run.
 * @module mcp-server/tools/markdown-text
 */

/**
 * The ASCII punctuation CommonMark lets a backslash escape, which is the only company a
 * backslash is consumed in front of. Anywhere else it is already literal, so a TeX control word
 * (`\bot`, `\hbox`) survives untouched and gains nothing.
 */
const ESCAPABLE_PUNCTUATION = '[!-\\/:-@\\[-`{-~]';

/**
 * Every character that would be read as markup rather than as itself, and only where it would.
 * The conditions are what keep the escape off ordinary prose: measured across 12,000 sampled
 * works, 6,565 reference fields carry an ampersand and 60 carry a character reference, and
 * 2,504 carry a `[` while 8 carry the `](` that would make one a link — escaping either
 * character unconditionally would mark up two orders of magnitude more text than it protects.
 *
 * Matching is linear: every alternative is a single character, the lookaheads consume nothing,
 * and each quantifier inside one is bounded, so an adversarially entity-dense or bracket-dense
 * field costs a fixed amount of work per character rather than a growing one.
 */
const MARKDOWN_ACTIVE = new RegExp(
  [
    /**
     * A backslash, in front of the punctuation a Markdown reader would let it escape, or ending
     * the value. What follows a value is whatever `format()` writes after it: a line break, which
     * a backslash in front of it turns into a hard break and is consumed doing it, or the `*`
     * closing the emphasis around a subtitle, which it escapes instead of letting it close.
     */
    String.raw`\\(?=${ESCAPABLE_PUNCTUATION}|$)`,
    /**
     * The emphasis, code, and strikethrough markers this server writes into its own lines. A
     * deposited one pairs with the server's — `format()` wraps a journal title in `*…*`, so an
     * asterisk inside the title closes the emphasis early and is consumed doing it — which is
     * why these are unconditional: `*` opens emphasis even between two word characters, and a
     * code span swallows everything to the next backtick.
     */
    '[*~`]',
    /**
     * `_` wherever CommonMark could read it as an emphasis delimiter, which is everywhere except
     * between two letters or digits: there it can neither open nor close, so `TP53_HUMAN` and
     * `x_i` stay bare. Anywhere else a pair of them consumes both markers — a formula written
     * out, or deposited as TeX, puts one in front of every braced subscript, and
     * `\mathbb {Q} _{5}\setminus … \mathbb {Q}_{p}` renders the two as emphasis around the text
     * between them.
     */
    String.raw`(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])`,
    /**
     * `<` in the shapes that begin raw HTML or an autolink — a name, a closing slash, a
     * declaration, a processing instruction. A bracket the strip deliberately kept because it
     * was not tag-shaped (`0.01 < x > 0.8`, `Silicon <100> nanowires`) is not tag-shaped to a
     * renderer either, and is left alone here for the same reason.
     */
    '<(?=[A-Za-z/!?])',
    /**
     * `&` only where it heads a well-formed character reference, which mirrors the decode: a
     * reference still spelled in a normalized value is one the decode leaves as deposited — a
     * name the table lacks (`&Eng;`, or `&amp;Eng;` a level deeper) or a numeric reference that
     * names no scalar (`&#0;`, which a renderer shows as U+FFFD) — and a value relayed as
     * deposited can carry any reference. Each must stay that text on both surfaces. A bare
     * ampersand somebody typed — `R&D`, `Taylor & Francis`, `?a=1&lang=en` — is left bare.
     */
    '&(?=(?:[A-Za-z][A-Za-z0-9]{0,31}|#[0-9]{1,7}|#[xX][0-9A-Fa-f]{1,6});)',
    /**
     * `]` in front of the destination or label that would complete a link or an image. Closing
     * the pair is what stops it; the `[` that opened it is far more often a citation marker or
     * a bracketed formula (`[18F]FDG`, `[Ca2+]`) that needs no escaping at all.
     */
    String.raw`\](?=[([])`,
  ].join('|'),
  'gu',
);

/**
 * Escape a deposited string for the Markdown surface `format()` writes.
 *
 * Applies to the values the normalization passes produced — the human-readable free text.
 * Identifiers and machine-format values (DOIs, URLs, ISSNs, prefixes, ORCIDs, reference keys)
 * are projected byte-exact and are interpolated the same way, because they are what a reader
 * copies: a backslash inside a URL breaks the copy and the autolink both, which is a worse
 * outcome than the stray emphasis it would prevent. That is the same line normalization already
 * draws between the two kinds of value.
 *
 * Block constructs are not escaped here, and what decides that is the call site rather than the
 * value. `#`, `>`, `-`, `+`, and a number followed by a dot open a block only at column zero, and
 * almost every value this server renders sits behind a `## `, a `- `, or a `**Label:** `, where
 * the same characters are inert. Escaping them unconditionally would put a backslash in front of
 * the leading hyphen of every title that starts with one and protect nothing: 1,201 of 328,920
 * sampled values open on one of these characters and nearly all of them are rendered mid-line.
 * A value that is the first thing on its line goes through `mdTextAtLineStart` instead, and one
 * that is the text of a heading through `mdTextInHeading`.
 */
export function mdText(value: string): string {
  return value.replace(MARKDOWN_ACTIVE, '\\$&');
}

/**
 * The Markdown blocks a value can open when nothing precedes it on the line. Each alternative is
 * the construct's own opening condition rather than its bare marker, which is what keeps the
 * escape off the far commoner value that merely starts with the same character: `2.25Cr1Mo0.25V`
 * and `1.8-MeV` are not ordered lists, because a list marker is followed by a space or by
 * nothing, and `-- no abstract provided by author --` is not a bullet for the same reason.
 *
 * Anchored, and with no allowance for leading spaces: normalization trims, so a value cannot
 * arrive indented and the four-space code-block rule has nothing to catch.
 */
const BLOCK_OPENER = new RegExp(
  `^(?:${[
    /** An ATX heading: one to six `#`, then a space or the end of the line. */
    String.raw`#{1,6}(?=[ \t]|$)`,
    /** A block quote, which opens on the `>` alone. */
    '>',
    /** A bullet list. `*` opens one too and is absent because `mdText` already escaped it. */
    String.raw`[-+](?=[ \t]|$)`,
    /** An ordered list: up to nine digits, then a `.` or `)`. */
    String.raw`\d{1,9}[.)](?=[ \t]|$)`,
    /**
     * A thematic break or a setext underline — a line of nothing but `-` or `=` (with optional
     * trailing spaces/tabs), or hyphens separated by spaces/tabs (`-- -`). This one costs more
     * than a marker: the line is consumed whole, and a setext underline takes the label or
     * citation line `format()` wrote above it and turns that into a heading.
     */
    '[-=]+(?=[ \\t]*$)',
    '-(?=[ \\t-]*$)',
    /**
     * A link reference definition: a bracketed label, then `:`. The renderer consumes it whole,
     * label and destination alike. The colon is either the value's own or the one `format()`
     * writes after a value that ends on the label — a facet line is `- <value>: <count>` — so a
     * label that ends the value opens one too. A label holds no unescaped bracket and, in
     * CommonMark, at most 999 characters, so the look-ahead stops there rather than reading a
     * long value to its end.
     */
    String.raw`\[(?=(?:[^\\\[\]]|\\.){0,999}\](?::|$))`,
  ].join('|')})`,
);

/**
 * Escape a deposited string for a Markdown line it *begins*, rather than one it sits inside.
 *
 * A marker at column zero is not merely presented differently — the renderer consumes it, so an
 * abstract deposited as `19. yüzyılın ikinci yarısından` reaches the reader as a list item
 * numbered 19 with the century it names gone, and one opening `- ` loses the hyphen and space
 * the publisher wrote. Whether that can happen is a property of the line, not of the value,
 * which is why this is a second entry point rather than a widening of `mdText`.
 *
 * The escape lands on the last character of the marker: the marker itself where it is one
 * character, the `.` or `)` of an ordered-list marker otherwise. Escaping the digits instead
 * would show a backslash, since `\1` is not an escape a reader resolves. The inline pass runs
 * first — reversed, it would escape the backslash this one just wrote.
 */
export function mdTextAtLineStart(value: string): string {
  return mdText(value).replace(
    BLOCK_OPENER,
    (opener) => `${opener.slice(0, -1)}\\${opener.slice(-1)}`,
  );
}

/** A line ending as CommonMark reads one — `\n`, `\r\n`, or `\r` alone — captured by a split. */
export const LINE_ENDING = /(\r\n?|\n)/;

/**
 * Escape a deposited string for the content of the `- ` list item it opens, where it may run to
 * more than one line.
 *
 * Every other value a tool renders has been through normalization, which collapses whitespace
 * into one line. A facet value is relayed as Crossref indexes it, and an affiliation deposited
 * over three lines is indexed over three. Each line after a break begins a Markdown line, where a
 * `- ` or `2. ` opens a new item and a `# ` a heading — behind leading spaces too, which the
 * renderer reads past — and a blank line ends the item. So each line takes the line-start escape
 * after its own leading spaces and tabs, and each line ending is followed by the two columns that
 * indent the next line under the item's content. Line endings are kept as deposited.
 */
export function mdTextInListItem(value: string): string {
  return value
    .split(LINE_ENDING)
    .map((piece, i) => {
      if (i % 2 === 1) return `${piece}  `;
      const text = piece.replace(/^[ \t]+/, '');
      return `${piece.slice(0, piece.length - text.length)}${mdTextAtLineStart(text)}`;
    })
    .join('');
}

/**
 * An ATX heading's closing sequence: a run of `#` that ends the line and either starts the text
 * after the opening marker or follows a space or tab. The lookbehind tests the one character
 * before the run's first `#`, never the run itself, so a value dense with `#` costs a fixed amount
 * of work per character.
 */
const HEADING_CLOSER = /(?<![^ \t])(#*)#$/;

/**
 * Escape a deposited string for the text of a heading line, the one place a `#` run at the end of
 * a value is markup. The renderer drops the run as the heading's closing sequence, so a title
 * deposited as `Programming in F #` reaches the reader as `Programming in F`, and one made only of
 * `#` as an empty heading.
 *
 * The escape lands on the run's last `#`, which leaves the run ending in `\#` — no longer a
 * closing sequence, and every `#` of it shown. A run something follows, or that no space precedes
 * (`C#`, `Issue # 3`), closes nothing and is left as the inline pass leaves it. The inline pass
 * runs first, for the reason `mdTextAtLineStart` gives.
 */
export function mdTextInHeading(value: string): string {
  return mdText(value).replace(HEADING_CLOSER, '$1\\#');
}
