/**
 * @fileoverview What a journal or funder record is called, looked up by, and told apart by, read
 * off the raw record. A name search compares, lists, and matches up records across several queries
 * by these alone. A deposited value in another shape reads as absent rather than failing the page
 * around it, and a blank name reads as no name.
 * @module services/crossref/name-records
 */

import { z } from '@cyanheads/mcp-ts-core';
import { normalizeNonEmptyText, normalizeNonEmptyTexts } from './markup-text.js';

/** What a record is called and looked up by. */
export type NameEntry = {
  name: string | undefined;
  alternateNames: readonly string[];
  /** The ISSN or registry ID that looks the record up; undefined when it has none registered. */
  id: string | undefined;
  /**
   * What tells the record from others: two sharing one of these are the same record. Empty when it
   * carries nothing to tell it by.
   */
  identity: readonly string[];
};

const Text = z.string().optional().catch(undefined);
const Texts = z.array(z.string().catch('')).catch([]);
const JournalNames = z
  .object({ title: Text, publisher: Text, ISSN: Texts, 'ISSN-L': Text })
  .catch({ ISSN: [] });
const FunderNames = z.object({ name: Text, 'alt-names': Texts, id: Text }).catch({
  'alt-names': [],
});

/**
 * A journal's title, and the one ISSN to look it up by. A journal with no ISSN registered is told
 * by its title and publisher: Crossref gives it no other identifier, and two that agreed on both
 * would read the same to a caller too.
 */
export function journalEntry(record: unknown): NameEntry {
  const { title, publisher, ISSN, 'ISSN-L': linking } = JournalNames.parse(record);
  const name = normalizeNonEmptyText(title);
  const issns = [linking ?? '', ...ISSN].filter((issn) => issn !== '');
  const described =
    name === undefined ? [] : [`${name}\n${normalizeNonEmptyText(publisher) ?? ''}`];
  return {
    name,
    alternateNames: [],
    id: issns[0],
    identity: issns.length > 0 ? issns : described,
  };
}

/** A funder's canonical name, its alternates, and its registry ID. */
export function funderEntry(record: unknown): NameEntry {
  const { name, 'alt-names': alternates, id } = FunderNames.parse(record);
  return {
    name: normalizeNonEmptyText(name),
    alternateNames: normalizeNonEmptyTexts(alternates) ?? [],
    id,
    identity: id === undefined ? [] : [id],
  };
}
