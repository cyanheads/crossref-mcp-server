/**
 * @fileoverview The people a work deposits, tabled once at their shared seam: which role codes an
 * entry keeps on each list, which entries of `contributor` and `chair` name someone, and the line
 * each person renders as. Which tool returns which list, and how long, is proved on the tools.
 * @module tests/tools/work-contributors.test
 */

import { describe, expect, it } from 'vitest';
import {
  contributorLine,
  editorSections,
  normalizeContributor,
  projectEditors,
} from '@/mcp-server/tools/work-contributors.js';
import type { CrossrefAuthor } from '@/services/crossref/types.js';

const code = (role: string, vocabulary = 'crossref') => ({ role, vocabulary });

describe('the roles of a person', () => {
  it.each<
    [string, Parameters<typeof normalizeContributor>[1], CrossrefAuthor['role'], string[] | null]
  >([
    ['the code naming the author list', 'author', [code('author')], null],
    ['the code naming the editor list', 'editor', [code('editor')], null],
    ['the code naming the translator list', 'translator', [code('translator')], null],
    [
      'codes beyond it, in deposited order',
      'author',
      [code('corresponding-author'), code('author'), code('formal-analysis', 'credit')],
      ['corresponding-author', 'formal-analysis'],
    ],
    ['a code in place of it', 'author', [code('corresponding-author')], ['corresponding-author']],
    ['the code of another list', 'editor', [code('author'), code('editor')], ['author']],
    ['a code deposited twice', 'author', [code('software'), code('software')], ['software']],
    ['a null entry', 'author', [null], null],
    ['a null beside a code', 'contributor', [null, code('reader')], ['reader']],
    ['blank and missing codes', 'author', [code(' '), code(''), {}, { role: null }], null],
    ['no role at all, as on a record not reindexed', 'contributor', undefined, null],
    ['an empty list', 'contributor', [], null],
    ['every code of a contributor', 'contributor', [code('reviewer')], ['reviewer']],
    ['a contributor named only as one', 'contributor', [code('contributor')], ['contributor']],
    ['the code of a chair', 'chair', [code('chair')], ['chair']],
    ['a chair with another role', 'chair', [code('reader'), code('chair')], ['reader', 'chair']],
    ['a chair whose entry leaves it out', 'chair', [code('reader')], ['chair', 'reader']],
    ['a chair with a null role', 'chair', [null], ['chair']],
  ])('reads %s', (_label, list, role, roles) => {
    const person = normalizeContributor({ family: 'Curs', ...(role && { role }) }, list);

    expect(person).toEqual({ family: 'Curs', ...(roles && { roles }) });
  });
});

describe('the contributors of a record', () => {
  const PLACEHOLDER = { sequence: 'additional', affiliation: [], role: [null] };

  it.each<[string, CrossrefAuthor[] | undefined, CrossrefAuthor[] | undefined, unknown]>([
    ['neither list', undefined, undefined, undefined],
    ['both empty', [], [], undefined],
    ['the placeholder alone', [PLACEHOLDER], undefined, undefined],
    [
      'the placeholder beside a chair',
      [PLACEHOLDER],
      [{ given: 'Bradley R.', family: 'Curs', role: [code('chair')] }],
      [{ given: 'Bradley R.', family: 'Curs', roles: ['chair'] }],
    ],
    [
      'contributors ahead of chairs, each list in deposited order',
      [
        { family: 'B', role: [code('reader')] },
        PLACEHOLDER,
        { family: 'A', role: [code('other')] },
      ],
      [
        { family: 'D', role: [code('chair')] },
        { family: 'C', role: [code('chair')] },
      ],
      [
        { family: 'B', roles: ['reader'] },
        { family: 'A', roles: ['other'] },
        { family: 'D', roles: ['chair'] },
        { family: 'C', roles: ['chair'] },
      ],
    ],
    [
      'an anonymous reviewer, kept for the role',
      [{ sequence: 'first', affiliation: [], role: [code('reviewer')] }],
      undefined,
      [{ roles: ['reviewer'], sequence: 'first' }],
    ],
    ['a name and no role', [{ name: 'Panel' }], undefined, [{ name: 'Panel' }]],
    [
      'an ORCID alone',
      [{ ORCID: 'https://orcid.org/0000-0002-0996-4928' }],
      undefined,
      [{ orcid: 'https://orcid.org/0000-0002-0996-4928' }],
    ],
    [
      'an affiliation alone',
      [{ affiliation: [{ name: 'MIT' }] }],
      undefined,
      [{ affiliation: [{ name: 'MIT' }] }],
    ],
    ['a blank name and nothing else', [{ given: ' ', role: [null] }], undefined, undefined],
  ])('holds %s', (_label, contributor, chair, contributors) => {
    const people = projectEditors({
      ...(contributor && { contributor }),
      ...(chair && { chair }),
    });

    expect(people).toEqual(contributors === undefined ? {} : { contributors });
  });

  it('lists them after the translators, under their own label', () => {
    const people = projectEditors({
      editor: [{ family: 'E', role: [code('editor')] }],
      translator: [{ family: 'T', role: [code('translator')] }],
      contributor: [{ given: 'İpek', family: 'Saralar', role: [code('reviewer')] }],
    });

    expect(editorSections(people)).toEqual([
      ['**Editors:**', '- E'],
      ['**Translators:**', '- T'],
      ['**Contributors:**', '- İpek Saralar [roles: reviewer]'],
    ]);
  });
});

describe('the line of a person', () => {
  it.each([
    [
      'everything an entry can hold',
      {
        given: 'Xudong',
        family: 'Peng',
        orcid: 'https://orcid.org/0000-0002-3502-7946',
        sequence: 'additional',
        roles: ['corresponding-author', 'funding-acquisition'],
        affiliation: [{ name: 'Zhejiang University', ror: 'https://ror.org/02djqfd08' }],
      },
      '- Xudong Peng [ORCID: https://orcid.org/0000-0002-3502-7946] (additional) [roles: corresponding-author, funding-acquisition] — Zhejiang University (https://ror.org/02djqfd08)',
    ],
    ['a role and no name', { roles: ['reviewer'] }, '- (unknown) [roles: reviewer]'],
    ['a role holding Markdown', { family: 'X', roles: ['a*b*'] }, '- X [roles: a\\*b\\*]'],
  ])('renders %s', (_label, person, line) => {
    expect(contributorLine(person)).toBe(line);
  });
});
