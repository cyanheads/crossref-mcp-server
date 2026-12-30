/**
 * @fileoverview `linkTags`: what each tag of a link element leaves behind. A link's address lives
 * in an attribute, so removing the tag can delete it. Where the link's own text already carries
 * the address, both tags leave nothing. Otherwise the address is written after the text in
 * parentheses, as print does it: `BMP-2 (http://www.uniprot.org/uniprot/P12643)`.
 * @module services/crossref/link-text
 */

import type { Tag } from './inline-separator.js';

/** One tag of a link element, and where it stands in the field. */
export interface LinkTag {
  readonly offset: number;
  readonly source: string;
  readonly tag: Tag;
}

/**
 * The address a link element carries: `href`, or the `xlink:href` a JATS deposit spells it as.
 * Any namespace prefix is admitted; a longer attribute name that merely ends in `href` is not,
 * since the leading `\s` and the optional prefix leave nothing for the rest of it to match.
 */
const HREF_ATTRIBUTE = /\s(?:[A-Za-z][\w.-]*:)?href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/i;

/** The transport prefix of an address: `https://`, `ftp://`, `mailto:`, `doi:`. */
const URI_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:(?:\/\/)?/;

const WORD_CHAR = /[\p{L}\p{N}]/u;

/**
 * The address an opening tag holds, or undefined when it holds none a reader can use. A bare
 * fragment (`#b1`) is none: it names a place inside the publisher's own XML.
 */
function addressOf({ source, tag }: LinkTag): string | undefined {
  const deposited = tag.escaped
    ? `<${source.slice('&lt;'.length, -'&gt;'.length).replaceAll('&quot;', '"')}>`
    : source;
  const attribute = HREF_ATTRIBUTE.exec(deposited);
  const href = (attribute?.[1] ?? attribute?.[2] ?? attribute?.[3] ?? '').trim();
  return href === '' || href.startsWith('#') ? undefined : href;
}

/**
 * Whether a link's text carries its address, whole or less its scheme. The scheme is the one
 * difference forgiven, since a reader can supply it. The path that `https://clinicaltrials.gov/`
 * leaves out of `https://clinicaltrials.gov/ct2/show/NCT02196038` is the record itself.
 */
function carries(text: string, address: string): boolean {
  const target = address.replace(URI_SCHEME, '');
  return text.includes(address) || (target !== '' && text.includes(target));
}

/**
 * What replaces each of `tags`, the link tags of `text` in document order, by offset: nothing
 * (`''`), or the address with the spaces it needs around it. A tag absent from the map stays as it
 * is: an opener with no address that nothing closes, or a closer with no opener, neither of which
 * shows itself to be markup.
 *
 * A link ends at the first closer of its name. One that another opener of its name comes before,
 * that closes itself, or that nothing closes wraps no text, and its address stands in its place.
 * Escaped tags pair only with escaped ones. Each link's text is read once.
 */
export function linkTags(text: string, tags: Iterable<LinkTag>): ReadonlyMap<number, string> {
  const written = new Map<number, string>();
  const open = new Map<string, LinkTag>();
  const spaceAfter = (end: number) => (WORD_CHAR.test(text.charAt(end)) ? ' ' : '');
  const spaceBefore = (start: number) => (WORD_CHAR.test(text.charAt(start - 1)) ? ' ' : '');
  const settleTextless = (link: LinkTag) => {
    const { offset, source, tag } = link;
    const address = addressOf(link);
    if (address !== undefined) {
      written.set(offset, `${spaceBefore(offset)}${address}${spaceAfter(offset + source.length)}`);
    } else if (tag.selfClose) written.set(offset, '');
  };

  for (const link of tags) {
    const { offset, source, tag } = link;
    const key = tag.escaped ? `&${tag.name}` : tag.name;
    if (tag.selfClose && !tag.close) {
      settleTextless(link);
      continue;
    }
    const opener = open.get(key);
    if (!tag.close) {
      if (opener) settleTextless(opener);
      open.set(key, link);
      continue;
    }
    open.delete(key);
    if (!opener) {
      if (tag.escaped) written.set(offset, '');
      continue;
    }
    written.set(opener.offset, '');
    written.set(offset, '');
    const address = addressOf(opener);
    if (address === undefined) continue;
    const own = text
      .slice(opener.offset + opener.source.length, offset)
      .replace(/<[^<>]*>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const after = spaceAfter(offset + source.length);
    if (own === '') {
      written.set(opener.offset, `${spaceBefore(opener.offset)}${address}`);
      written.set(offset, after);
    } else if (!carries(own, address)) {
      written.set(offset, ` (${address})${after}`);
    }
  }
  for (const opener of open.values()) settleTextless(opener);
  return written;
}
