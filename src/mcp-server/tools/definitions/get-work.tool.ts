/**
 * @fileoverview crossref_get_work — resolves a DOI to its full Crossref metadata record.
 * The deposited author list is paged by offset/limit the way crossref_get_references pages
 * references: the slice happens once in the handler, so structuredContent and content[] carry
 * the identical page, and authorCount reports the full deposited total. A grant deposits no
 * authors; the investigators of its projects are paged by the same window, slice, continuation,
 * and notice, with investigatorCount the full total.
 * Each group of deposited fields — titles, contributors, dates, locators, funding, updates,
 * relations, assertions, grants, reviews — has its schema, projection, and lines in a `work-*`
 * module one directory up; the order a record is laid out in, the paging, and the notice are here.
 * Editors, translators, update links, related identifiers, clinical trial numbers, and Crossmark
 * assertions are returned whole: none approaches the author tail, and each is relayed entry for
 * entry as deposited. Update links also feed the notice, which shares its one string with the
 * author-paging guidance.
 * A posted-content preprint costs a second request, for the works whose records name it in
 * has-preprint (publishedVersions). A failed lookup leaves the record whole and says so in the
 * notice; only a rate limit or the caller's cancellation fails the call.
 * @module mcp-server/tools/definitions/get-work.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  doiDescription,
  doiSchema,
  RESPELLED_DOI_NOTICE_TEXT,
  readDoi,
  respelledDoiNotice,
} from '@/mcp-server/tools/doi-input.js';
import { mdText, mdTextAtLineStart } from '@/mcp-server/tools/markdown-text.js';
import {
  clampPageSize,
  GET_WORK_LIMIT_CAP,
  isClampLimitsEnabled,
  pageSizeSchema,
} from '@/mcp-server/tools/page-size.js';
import { notFoundDetail } from '@/mcp-server/tools/registration-agency.js';
import { abstractFields, projectAbstract } from '@/mcp-server/tools/work-abstract.js';
import {
  assertionFields,
  assertionSections,
  projectAssertions,
} from '@/mcp-server/tools/work-assertions.js';
import {
  ContributorSchema,
  contributorLine,
  editorFields,
  editorSections,
  institutionFields,
  institutionLine,
  normalizeContributor,
  projectEditors,
  projectInstitutions,
} from '@/mcp-server/tools/work-contributors.js';
import {
  approvedFields,
  approvedLine,
  createdFields,
  createdLine,
  DatePartsSchema,
  depositedFields,
  depositedLine,
  eventFields,
  eventLine,
  projectApproved,
  projectCreated,
  projectDeposited,
  projectEvent,
} from '@/mcp-server/tools/work-dates.js';
import {
  FunderSchema,
  funderSection,
  LicenseSchema,
  LinkSchema,
  licenseSection,
  linkSection,
  normalizeFunder,
  projectLicenses,
  projectLinks,
} from '@/mcp-server/tools/work-funders-licenses-links.js';
import {
  grantFields,
  grantLines,
  type PageCount,
  projectGrant,
  projectReview,
  projectSections,
  reviewFields,
  reviewLines,
} from '@/mcp-server/tools/work-grants-reviews.js';
import { locatorFields, locatorLine, projectLocators } from '@/mcp-server/tools/work-locators.js';
import {
  projectPublishedVersions,
  publishedVersionFields,
  publishedVersionsNotice,
  publishedVersionsSection,
} from '@/mcp-server/tools/work-published-versions.js';
import { groupRelations, RelationSchema, relationLine } from '@/mcp-server/tools/work-relations.js';
import {
  furtherTitleLines,
  projectContainerTitles,
  projectSubtitle,
  projectTitles,
  subtitleFields,
  subtitleLine,
  titleFields,
  titleHeading,
  titleText,
} from '@/mcp-server/tools/work-titles.js';
import {
  projectUpdates,
  type Update,
  updateFields,
  updateSections,
} from '@/mcp-server/tools/work-updates.js';
import { getCrossrefService } from '@/services/crossref/crossref-service.js';
import { formatDateParts, resolveWorkDate } from '@/services/crossref/date-parts.js';
import { resolveWork } from '@/services/crossref/doi.js';
import { normalizeNonEmptyText, normalizeNonEmptyTexts } from '@/services/crossref/markup-text.js';
import { PUBLISHED_VERSION_ROWS } from '@/services/crossref/published-versions.js';
import { UPSTREAM_ERROR_CONTRACT } from '@/services/crossref/upstream-errors.js';

export const getWorkTool = tool('crossref_get_work', {
  title: 'Get Work by DOI',
  description:
    'Resolves a DOI to its full Crossref metadata record: title and original title (titles and subtitles list every one when the work deposits several, usually one per language), authors, editors, translators, affiliations, abstract (when deposited), journal or container with the volume, issue, pages, and article number that locate the work in it, ISSNs and ISBNs, edition number, publisher and its location, publication date, when the DOI was registered (created) and its metadata last deposited (deposited), type, license, full-text links, and funder acknowledgements. Where the record deposits them it also carries the conference event of a proceedings paper (event), the approval date that dissertations and most standards deposit in place of a publication date (approved, never read into published), the institutions a record names (the awarding institution of a thesis, the server of a preprint, the laboratories behind a report) and the degree of a thesis, and the subtype and group title of posted content such as a preprint. The author list is paged: authorCount is the full deposited total, offset and limit select the page (25 authors by default), and when authors remain the response carries a nextOffset to pass back as offset — large-collaboration papers deposit thousands. A grant, which deposits no title or abstract, carries its award number (award), award start, and projects: titles, descriptions, lead and co-lead investigators, investigators, amounts, dates, and funding, each funder with its Funder Registry DOI or ROR. Its investigators are paged by offset and limit the way authors are, across its projects in deposited order, with investigatorCount the full total; lead and co-lead investigators come back whole. A peer review carries review — its stage, type, running number, revision round, recommendation, competing-interest statement, and language, where deposited. Post-publication updates are relayed as Crossref records them: updatedBy names each correction, retraction, expression of concern, or new version issued against this work, with its notice DOI and whether the publisher or Retraction Watch recorded it, and updateTo names the works this record is itself a notice for. An absent updatedBy does not mean the work was never updated — coverage depends on those deposits. relations lists related identifiers, such as a preprint and its published version, grouped by relation type; only the Crossref-registered DOIs among them resolve through crossref_get_work. The record of a preprint can leave out its published version, so a posted-content record of subtype preprint also carries publishedVersions: the works whose own records name it in has-preprint, each with its DOI, type, and titles. clinicalTrialNumbers lists the trial registrations the work names, each with its registry where deposited, and assertions the Crossmark entries its publisher attaches — received, revised, and accepted dates, ethics and competing-interest statements, peer-review details — both returned whole in deposited order; an absent clinicalTrialNumbers does not mean the work reports no trial. memberId is the Crossref member that holds the DOI now — pass it to crossref_get_member for the publisher record and its deposit coverage; the prefix of the DOI names the member that registered the prefix, which for a transferred title is a former publisher. Outgoing references are reported as a count in referencesCount; the reference entries themselves come from crossref_get_references. The isReferencedByCount field reports the total incoming citation count from Crossref; the citing works themselves are not available through Crossref — use OpenAlex for citation graphs.',
  annotations: { readOnlyHint: true, idempotentHint: true },

  input: z.object({
    doi: doiSchema().describe(doiDescription()),
    offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe(
        'Zero-based index of the first author to return — on a grant, which deposits no authors, the first investigator, counted across its projects in deposited order. Pass the nextOffset value from the previous response to continue through a long list. Only the author and investigator lists are paged; every other field of the record, lead and co-lead investigators included, is returned in full on every page.',
      ),
    limit: pageSizeSchema(1, GET_WORK_LIMIT_CAP, 25).describe(
      isClampLimitsEnabled()
        ? `Maximum number of authors — on a grant, investigators — to return in one page (1–${GET_WORK_LIMIT_CAP} per call, default 25). A larger value returns ${GET_WORK_LIMIT_CAP} and says so in notice; nextOffset continues after the entries returned. Ordinary records fit in a single page; large-collaboration papers in particle physics and genomics deposit thousands of authors, and some grants hundreds of investigators.`
        : `Maximum number of authors — on a grant, investigators — to return in one page (1–${GET_WORK_LIMIT_CAP} per call, default 25); nextOffset continues after the entries returned. Ordinary records fit in a single page; large-collaboration papers in particle physics and genomics deposit thousands of authors, and some grants hundreds of investigators.`,
    ),
  }),

  output: z.object({
    doi: z.string().describe('Canonical DOI'),
    aliases: z
      .array(z.string())
      .optional()
      .describe(
        'Retired DOIs that Crossref has aliased to this prime DOI, as deposited. Omitted when the record carries none.',
      ),
    ...titleFields,
    ...subtitleFields,
    subtitle: subtitleFields.subtitle.describe(
      'Subtitle, the first when the record deposits several (subtitles), or its short title when it deposits none. Omitted when it deposits neither.',
    ),
    type: z
      .string()
      .optional()
      .describe('Work type (e.g. journal-article, book-chapter, posted-content)'),
    subtype: z
      .string()
      .optional()
      .describe(
        'Kind of posted content as deposited, e.g. preprint or other. Omitted when the record deposits none.',
      ),
    authors: z
      .array(ContributorSchema)
      .optional()
      .describe(
        'Page of the author and contributor list, bounded by limit. Omitted when the record deposits no author field at all.',
      ),
    authorCount: z
      .number()
      .optional()
      .describe(
        'Total number of authors in the deposited list, before offset and limit were applied. Omitted alongside authors when the record deposits no author field.',
      ),
    offset: z
      .number()
      .optional()
      .describe(
        'Zero-based index of the first returned author — on a grant, the first returned investigator — within the deposited list. Omitted when the record deposits neither an author field nor an investigator list.',
      ),
    ...editorFields,
    ...grantFields,
    ...reviewFields,
    ...updateFields,
    relations: z
      .array(RelationSchema)
      .optional()
      .describe(
        "Related identifiers — preprints and published versions, other versions, reviews, supplements, parts — grouped by relation type, identifier type, and asserting party, groups in Crossref's order and ids in deposited order. Returned whole. Omitted when the record deposits none. A preprint's own record can leave out its published version while the article's record still names the preprint: on a posted-content preprint, publishedVersions lists the works whose records name it in has-preprint, which crossref_search_works also finds with filter relation.type has-preprint and relation.object the preprint DOI (Crossref matches relation.object case-sensitively).",
      ),
    ...publishedVersionFields,
    ...abstractFields,
    isReferencedByCount: z
      .number()
      .optional()
      .describe('Incoming citation count from Crossref — the count of works citing this DOI'),
    referencesCount: z
      .number()
      .optional()
      .describe('Number of outgoing references (works cited by this paper)'),
    containerTitle: z
      .string()
      .optional()
      .describe(
        'Journal, book, or proceedings name containing this work — the first entry of containerTitles',
      ),
    containerTitles: z
      .array(z.string())
      .optional()
      .describe(
        'Every container title the record deposits, in deposited order. A book chapter or proceedings paper often deposits two: the series, then the book or volume. Omitted when the record deposits none.',
      ),
    groupTitle: z
      .string()
      .optional()
      .describe(
        'Group title as deposited on posted content — the collection or subject a server files the work under, such as "Developmental Biology" on bioRxiv, or the server itself, such as "SSRN". Omitted when the record deposits none.',
      ),
    ...locatorFields,
    ...eventFields,
    issn: z.array(z.string()).optional().describe('ISSN(s) of the containing journal'),
    isbn: z
      .array(z.string())
      .optional()
      .describe(
        'ISBN(s) as deposited — for a book chapter, those of the containing book. Omitted when the record deposits none.',
      ),
    editionNumber: z
      .string()
      .optional()
      .describe(
        'Edition as deposited: free text, usually a number such as "2", sometimes words such as "PRIMERA EDICIÓN". Omitted when the record deposits none.',
      ),
    publisher: z.string().optional().describe('Publisher name'),
    publisherLocation: z
      .string()
      .optional()
      .describe(
        'Where the publisher is, as deposited, e.g. "London" or a full postal address. Omitted when the record deposits none.',
      ),
    memberId: z
      .number()
      .optional()
      .describe(
        "Crossref member ID of the publisher that holds this DOI now — pass to crossref_get_member for its record. The DOI's prefix names the member that registered the prefix, which for a transferred title is a former publisher. Omitted when the record deposits no member.",
      ),
    ...institutionFields,
    degree: z
      .array(z.string())
      .optional()
      .describe(
        'Degree a thesis was submitted for, as deposited, e.g. "Doutorado em Educação". Omitted when the record deposits none.',
      ),
    published: DatePartsSchema.optional().describe(
      'Publication date — the first of published, published-print, published-online, and issued that names one. A component Crossref records as unknown is omitted, and so is every component below it. A grant deposits only issued, which Crossref sets to the award start, so on a grant this is the award start.',
    ),
    ...approvedFields,
    ...createdFields,
    ...depositedFields,
    funders: z.array(FunderSchema).optional().describe('Funding acknowledgements'),
    ...assertionFields,
    licenses: z.array(LicenseSchema).optional().describe('License terms'),
    links: z.array(LinkSchema).optional().describe('Registered full-text links'),
    url: z.string().optional().describe('DOI resolution URL'),
    language: z.string().optional().describe('Language code (ISO 639)'),
  }),

  enrichment: {
    nextOffset: z
      .number()
      .optional()
      .describe(
        'Offset to pass in the next call to retrieve the following page of authors — on a grant, of investigators. Absent when this page reaches the end of the list.',
      ),
    truncated: z
      .boolean()
      .optional()
      .describe(
        'True when authors — on a grant, investigators — remain beyond this page. Absent when the page is the last.',
      ),
    shown: z
      .number()
      .optional()
      .describe('Number of authors — on a grant, investigators — returned in this page.'),
    cap: z
      .number()
      .optional()
      .describe('The limit that was applied to this page of authors or investigators.'),
    notice: z
      .string()
      .optional()
      .describe(
        `${RESPELLED_DOI_NOTICE_TEXT} Then, when the requested DOI is aliased to a prime DOI in Crossref, that alias redirect. Then, when updatedBy is present, the update types Crossref records for this work with the source of each, and where the notice is read. Then, on a posted-content preprint, that the published-version lookup failed and publishedVersions is omitted, that more than ${PUBLISHED_VERSION_ROWS} works name the preprint (with the total and the crossref_search_works filter), or that no published version matched the searched spelling(s) under Crossref's case-sensitive relation.object filter. ${isClampLimitsEnabled() ? 'Then, when limit was above its per-call cap, the value requested and the cap applied. ' : ''}Then which authors — on a grant, which investigators — this page covers and the offset that reaches the next ones, or an explanation when the requested offset is past the end of the list. All share this one string when more than one applies. Absent when the page holds the whole list, the DOI was found as given and is no alias, no update is recorded, any published-version lookup returned at least one work within the cap${isClampLimitsEnabled() ? ', and limit was within its cap' : ''}.`,
      ),
  },

  errors: [
    ...UPSTREAM_ERROR_CONTRACT,
    {
      reason: 'doi_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'Valid DOI format but no Crossref record exists.',
      recovery:
        'Verify the DOI is correct or use crossref_search_works to find similar works by title or author.',
    },
  ],

  async handler(input, ctx) {
    /**
     * The schema admits a DOI however it was copied; the request path, the log, and the not-found
     * message all read the bare one, so it is read once, here.
     */
    const reading = readDoi('doi', input.doi, { tool: 'crossref_get_work', log: ctx.log });
    const { doi } = reading;
    // Clamped once, here, so the author slice, nextOffset, and the `cap` enrichment read the page size used.
    const limitClamp = clampPageSize('limit', input.limit, GET_WORK_LIMIT_CAP, {
      tool: 'crossref_get_work',
      log: ctx.log,
    });
    const limit = limitClamp.value;
    ctx.log.info('Resolving DOI', { doi });
    const svc = getCrossrefService();
    // One deadline over the record read, its retry, and the lookup after either.
    const scope = { deadline: svc.openCall() };
    const resolved = await resolveWork(svc, reading, ctx, scope);
    if (!resolved.found) {
      const detail = notFoundDetail({
        subject: 'doi',
        message: `No Crossref record for DOI: ${doi}`,
        recovery: ctx.recoveryFor('doi_not_found').recovery.hint,
        lookup: resolved.lookup,
        lookupDoi: resolved.lookupDoi,
      });
      throw ctx.fail('doi_not_found', detail.message, { doi, ...detail.data });
    }
    const { raw, resolvedDoi, retriedFrom } = resolved;
    /**
     * A preprint's published version can be missing from its own record while the article's
     * record names it, so a preprint costs one more request. Gated on the subtype as well as the
     * type: every work Crossref holds a `has-preprint` link to is a posted-content preprint, and
     * other posted content (supplementary material, blogs) gains nothing from the lookup.
     * `relation.object` matches case-sensitively, so OR Crossref's lowercased `raw.DOI` with
     * `resolvedDoi` when they differ only in letter case (never an unrelated alias spelling).
     */
    const publishedSpellings =
      resolvedDoi !== raw.DOI && resolvedDoi.toLowerCase() === raw.DOI.toLowerCase()
        ? [raw.DOI, resolvedDoi]
        : [raw.DOI];
    const publishedLookup =
      raw.type === 'posted-content' && raw.subtype === 'preprint'
        ? await svc.getPublishedVersions(publishedSpellings, ctx, scope)
        : undefined;

    // A short title stands in for a subtitle the record does not deposit, and is never one of several.
    const subtitles = projectSubtitle(raw);
    const subtitle = subtitles.subtitle ?? titleText(raw['short-title']);
    /**
     * Crossref deposits `member` as a digit string (`"311"`). Anything else is no ID a caller
     * could pass to crossref_get_member, so it is left out rather than read as a number.
     */
    const memberId =
      raw.member !== undefined && /^\d+$/.test(raw.member) ? Number(raw.member) : undefined;

    const published = resolveWorkDate(raw);

    /**
     * The author list is bounded the same way crossref_get_references bounds references:
     * sliced once here, before mapping, so structuredContent and format() are handed the
     * identical page and neither surface can drift from the other. Consortium papers deposit
     * author lists in the thousands — enough to exhaust a client's context on a single
     * record — and authorCount is what keeps a bounded page visibly bounded.
     */
    const authorTotal = raw.author?.length ?? 0;
    const authorPage = raw.author
      ?.slice(input.offset, input.offset + limit)
      .map(normalizeContributor);
    const grant = projectGrant(raw, { offset: input.offset, limit });
    /**
     * Every list offset and limit page: the author list, and on a grant the investigators of all
     * its projects as one list, sliced by `projectGrant` the way the authors are sliced here. No
     * record deposits both — a grant deposits no authors — but both would be cut by the one
     * window, so one nextOffset continues each.
     */
    const pages: Array<PageCount & { noun: 'author' | 'investigator' }> = [];
    if (raw.author)
      pages.push({ noun: 'author', total: authorTotal, shown: authorPage?.length ?? 0 });
    if (grant.investigatorPage) pages.push({ noun: 'investigator', ...grant.investigatorPage });
    const shown = Math.max(0, ...pages.map((page) => page.shown));
    const nextOffset = input.offset + shown;
    const cutPages = pages.filter((page) => input.offset + page.shown < page.total);

    const updates = projectUpdates(raw);
    const relations = raw.relation ? groupRelations(raw.relation) : [];
    const groupTitle = normalizeNonEmptyText(raw['group-title']);
    const publisher = normalizeNonEmptyText(raw.publisher);
    const publisherLocation = normalizeNonEmptyText(raw['publisher-location']);
    const degree = normalizeNonEmptyTexts(raw.degree);

    /**
     * `notice` is last-wins, and `truncated()` writes it too, so every text the notice carries
     * is collected here and handed over once — through `truncated()` when a page is cut, since
     * that call is what sets the paging fields beside it. The update text leads: a
     * retraction is the fact about the record, the page range only a fact about this response.
     * Keyed on updatedBy alone — updateTo says what this record is a notice for, and a
     * publisher's erroneous updateTo would otherwise announce the retracted work as a retraction.
     * The published-version text follows it, since it too is about what the record says.
     */
    const notices: string[] = [];
    const respelled =
      retriedFrom && respelledDoiNotice([{ typed: retriedFrom, found: resolvedDoi }]);
    if (respelled) notices.push(respelled);
    if (raw.DOI.toLowerCase() !== resolvedDoi.toLowerCase()) {
      notices.push(`Crossref has aliased ${resolvedDoi} to ${raw.DOI}; this is that DOI's record.`);
    }
    if (updates.updatedBy) notices.push(updateNotice(updates.updatedBy, raw.DOI));
    const lookupNotice =
      publishedLookup && publishedVersionsNotice(publishedLookup, publishedSpellings);
    if (lookupNotice) notices.push(lookupNotice);
    if (limitClamp.notice) notices.push(limitClamp.notice);
    // A list run past its end is news only when no list has entries on this page.
    if (shown === 0) {
      for (const page of pages.filter((p) => p.total > 0 && input.offset >= p.total)) {
        notices.push(
          `Offset ${input.offset} is past the end of this ${page.noun} list (${page.total} ${page.noun}s). Request an offset below ${page.total}.`,
        );
      }
    }
    for (const page of cutPages) {
      notices.push(
        `Showing ${page.noun}s ${input.offset + 1}–${input.offset + page.shown} of ${page.total}.`,
      );
    }
    if (cutPages.length > 0) {
      notices.push(`Call again with offset=${nextOffset} for the next page.`);
      ctx.enrich({ nextOffset });
      ctx.enrich.truncated({ shown, cap: limit, guidance: notices.join(' ') });
    } else if (notices.length > 0) {
      ctx.enrich.notice(notices.join(' '));
    }

    return {
      doi: raw.DOI,
      ...(raw.aliases?.length && { aliases: raw.aliases }),
      ...projectTitles(raw),
      ...subtitles,
      ...(subtitle !== undefined && { subtitle }),
      ...(raw.type != null && { type: raw.type }),
      ...(raw.subtype !== undefined && { subtype: raw.subtype }),
      ...updates,
      ...(relations.length > 0 && { relations }),
      ...projectPublishedVersions(publishedLookup),
      ...(authorPage !== undefined && {
        authors: authorPage,
        authorCount: authorTotal,
        offset: input.offset,
      }),
      ...projectEditors(raw),
      ...grant.fields,
      // The investigator page echoes its offset as the author page does, with the same value.
      ...(grant.investigatorPage && { offset: input.offset }),
      ...projectReview(raw),
      ...projectAbstract(raw),
      ...(raw['is-referenced-by-count'] !== undefined && {
        isReferencedByCount: raw['is-referenced-by-count'],
      }),
      ...(raw['references-count'] !== undefined && {
        referencesCount: raw['references-count'],
      }),
      ...projectContainerTitles(raw),
      ...(groupTitle !== undefined && { groupTitle }),
      ...projectLocators(raw),
      ...projectEvent(raw),
      ...(raw.ISSN && raw.ISSN.length > 0 && { issn: raw.ISSN }),
      ...(raw.ISBN?.length && { isbn: raw.ISBN }),
      // Relayed as typed, so only a blank one is judged.
      ...(raw['edition-number']?.trim() && { editionNumber: raw['edition-number'] }),
      ...(publisher !== undefined && { publisher }),
      ...(publisherLocation !== undefined && { publisherLocation }),
      ...(memberId !== undefined && { memberId }),
      ...projectInstitutions(raw),
      ...(degree !== undefined && { degree }),
      ...(published !== undefined && { published }),
      ...projectApproved(raw),
      ...projectCreated(raw),
      ...projectDeposited(raw),
      ...(raw.funder && { funders: raw.funder.map(normalizeFunder) }),
      ...projectAssertions(raw),
      ...projectLicenses(raw),
      ...projectLinks(raw),
      ...(raw.URL && { url: raw.URL }),
      ...(raw.language && { language: raw.language }),
    };
  },

  format: (result) => {
    const lines: string[] = [];

    lines.push(`## ${titleHeading(result)}`);
    const subtitle = subtitleLine(result);
    if (subtitle) lines.push(subtitle);
    lines.push('');
    lines.push(...furtherTitleLines(result));

    const type = result.type ? ` | **Type:** ${result.type}` : '';
    const subtype = result.subtype !== undefined ? ` | **Subtype:** ${mdText(result.subtype)}` : '';
    lines.push(`**DOI:** ${result.doi}${type}${subtype}`);
    if (result.aliases?.length) lines.push(`**Aliases:** ${result.aliases.join(', ')}`);
    lines.push(...grantLines(result), ...reviewLines(result));
    if (result.editionNumber !== undefined)
      lines.push(`**Edition:** ${mdText(result.editionNumber)}`);
    if (result.publisher) lines.push(`**Publisher:** ${mdText(result.publisher)}`);
    if (result.publisherLocation)
      lines.push(`**Publisher location:** ${mdText(result.publisherLocation)}`);
    if (result.memberId !== undefined) lines.push(`**Member ID:** ${result.memberId}`);
    if (result.institutions) lines.push(...result.institutions.map(institutionLine));
    if (result.degree) lines.push(`**Degree:** ${result.degree.map(mdText).join(', ')}`);
    const containers = result.containerTitles?.length
      ? result.containerTitle && !result.containerTitles.includes(result.containerTitle)
        ? [result.containerTitle, ...result.containerTitles]
        : result.containerTitles
      : result.containerTitle
        ? [result.containerTitle]
        : [];
    if (containers.length)
      lines.push(`**Journal/Container:** ${containers.map(mdText).join(' | ')}`);
    if (result.groupTitle !== undefined) lines.push(`**Group:** ${mdText(result.groupTitle)}`);
    const locators = locatorLine(result);
    if (locators) lines.push(locators);
    const event = eventLine(result);
    if (event) lines.push(event);
    if (result.issn?.length) lines.push(`**ISSN:** ${result.issn.join(', ')}`);
    if (result.isbn?.length) lines.push(`**ISBN:** ${result.isbn.join(', ')}`);
    if (result.published?.year) lines.push(`**Published:** ${formatDateParts(result.published)}`);
    const approved = approvedLine(result);
    if (approved) lines.push(approved);
    const created = createdLine(result);
    if (created) lines.push(created);
    const deposited = depositedLine(result);
    if (deposited) lines.push(deposited);
    if (result.language) lines.push(`**Language:** ${result.language}`);

    if (result.isReferencedByCount !== undefined)
      lines.push(`**Cited by:** ${result.isReferencedByCount}`);
    if (result.referencesCount !== undefined)
      lines.push(`**References:** ${result.referencesCount}`);

    /**
     * Update links, relations, published versions, editors, and translators render ahead of the
     * author page, which can run to thousands of lines: a retraction has to be visible before it,
     * not after. A grant's projects follow them, each ending on its own investigator page. Each
     * section is a list of its own, opened and closed by a blank line so a CommonMark reader never
     * folds the next label into the last bullet.
     */
    const sections = [
      ...updateSections(result),
      result.relations && ['**Relations:**', ...result.relations.map(relationLine)],
      result.publishedVersions && publishedVersionsSection(result.publishedVersions),
      ...editorSections(result),
      ...projectSections(result),
    ].filter((section) => section !== undefined);
    if (sections.length > 0) {
      for (const section of sections) lines.push('', ...section);
      lines.push('');
    }

    if (result.authorCount !== undefined && result.offset !== undefined) {
      lines.push(
        `**Authors:** showing ${result.authors?.length ?? 0} of ${result.authorCount}, starting at index ${result.offset}`,
      );
    }
    if (result.authors?.length) lines.push(...result.authors.map(contributorLine));

    /**
     * Opened by a blank line like every section after it: written straight under the last
     * author bullet, a CommonMark reader continues that bullet onto it.
     */
    lines.push('', '**Abstract:**');
    /**
     * The one line on this server's whole Markdown surface that puts a deposited value at
     * column zero, where a leading `#`, `>`, `-`, or `19.` opens a block and the marker is
     * consumed rather than shown.
     */
    lines.push(result.abstract ? mdTextAtLineStart(result.abstract) : '*Not deposited*');

    /** The assertions sit between the funders and the licenses, as they always have. */
    const funders = funderSection(result);
    if (funders) lines.push('', ...funders);
    for (const section of assertionSections(result)) lines.push('', ...section);
    for (const section of [licenseSection(result), linkSection(result)]) {
      if (section) lines.push('', ...section);
    }

    if (result.url) lines.push(`\n**URL:** ${result.url}`);

    return [{ type: 'text', text: lines.join('\n') }];
  },
});

// --- Helpers ---

/**
 * The notice text for a record Crossref lists updates against: each update type with the
 * sources that recorded it, in first-seen order, and where the notice is read.
 *
 * It names what the deposits say and nothing more. It does not call the work retracted,
 * corrected, or current — the entries can disagree with each other (the same notice typed a
 * retraction by Retraction Watch and an erratum by the publisher), and a caller reads them
 * all in `updatedBy`. An entry naming the record's own DOI is an update made in place, whose
 * notice is this record: pointing a caller at `crossref_get_work` for it would send them back
 * to the call they just made, so the pointer is dropped when every entry is one of those and
 * qualified when only some are.
 */
function updateNotice(updates: Update[], doi: string): string {
  const sourcesByType = new Map<string, string[]>();
  for (const u of updates) {
    const sources = sourcesByType.get(u.type) ?? [];
    if (!sources.includes(u.source)) sources.push(u.source);
    sourcesByType.set(u.type, sources);
  }
  const listed = [...sourcesByType]
    .map(([type, sources]) => `${type} (${sources.join(', ')})`)
    .join('; ');
  const inPlace = updates.filter((u) => u.doi.toLowerCase() === doi.toLowerCase()).length;
  const where =
    inPlace === updates.length
      ? "Every entry names this work's own DOI: the update was made to this record in place, so there is no separate notice to fetch."
      : inPlace > 0
        ? "updatedBy names each notice DOI; call crossref_get_work with one other than this work's own to read it — an entry naming this work's DOI records an update made to this record in place."
        : 'updatedBy names each notice DOI; call crossref_get_work with one to read it.';
  return `Crossref records updates to this work: ${listed}. ${where}`;
}
