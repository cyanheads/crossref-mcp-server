/**
 * @fileoverview The element names the markup passes recognize, and what removing each one does to
 * the text around it. Both passes of `markup-text` read these tables, which is what keeps them from
 * drifting apart. A name on none of them is decided by the surface it was deposited on.
 * @module services/crossref/markup-elements
 */

/**
 * What removing an element does to the text around it — or, for `keep`, that the bracket does
 * not come out on the element name alone. An unrecognized name is `keep` on the reference
 * surface because it is presumed to be content; a link element is `keep` until its own text is
 * checked for the address its `href` carries.
 */
export type Verdict = 'tight' | 'inline' | 'block' | 'keep';

/**
 * Elements that can carry an address in an attribute. Their tags come out only when the
 * element's own text already carries that address — see `linkAddressSurvives` in `markup-text`.
 */
export const LINK_ELEMENTS = ['ext-link', 'uri', 'a'];

/**
 * Inline emphasis in the HTML, JATS, and Springer spellings, plus the JATS citation fields
 * publishers deposit bare into an otherwise typed citation string. `inline-separator` says what
 * each leaves behind.
 */
export const INLINE_ELEMENTS = [
  'styled-content',
  'article-title',
  'named-content',
  'given-names',
  'person-group',
  'string-name',
  'underline',
  'emphasis',
  'surname',
  'italic',
  'strong',
  'collab',
  'small',
  'roman',
  'bold',
  'font',
  'fname',
  'span',
  'etal',
  'xref',
  'scp',
  'em',
  'sc',
  'i',
  'b',
  'u',
];

/**
 * Block boundaries. A publisher packing several citations into one field separates them here —
 * `refersplit` is the separator one publisher appends to each packed citation, self-closing and
 * carrying nothing, and the text before it ends in a period rather than a word character.
 */
const BLOCK_ELEMENTS = ['disp-formula', 'refersplit', 'br', 'p'];

/**
 * Scripts and inline formula wrappers: their content continues the token around them, and the
 * wrapper itself carries nothing the text does not — `<tex Notation="TeX">$\hbox{1}/f$</tex>`
 * reads as the TeX it wraps.
 */
export const TIGHT_ELEMENTS = [
  'inline-formula',
  'ref_formula',
  'superscript',
  'subscript',
  'tex-math',
  'formula',
  'stack',
  'sub',
  'sup',
  'inf',
  'tex',
];

/**
 * Every element name this server classifies, and what removing it does to the text around it. It
 * is exported whole so a test can drive the caller-visible outcome of every name in it, rather
 * than asserting that a name is present and leaving the behavior unpinned.
 */
export const ELEMENT_VERDICTS = new Map<string, Verdict>([
  ...LINK_ELEMENTS.map((name) => [name, 'keep'] as const),
  ...TIGHT_ELEMENTS.map((name) => [name, 'tight'] as const),
  ...INLINE_ELEMENTS.map((name) => [name, 'inline'] as const),
  ...BLOCK_ELEMENTS.map((name) => [name, 'block'] as const),
]);
