---
name: crossref-guide
description: Judgment for the crossref_* tools — confirming a citation match, choosing between the journal/funder works lists and a filtered crossref_search_works, Crossref filter syntax (OR on one key, date bounds, types), DOI prefix versus current publisher, and deposit-dependent coverage. Use when resolving references to DOIs, listing a journal's, funder's, or publisher's works, counting works, or screening for retractions.
license: Apache-2.0
metadata:
  author: cyanheads
  version: "1.6"
---

## Scope

Crossref holds the metadata publishers deposit for Crossref-registered DOIs: journal articles, books and chapters, proceedings, preprints, peer reviews, and some datasets. Abstracts, reference lists, funders, ORCIDs, affiliations, and licenses are each deposited or not at the publisher's choice, so what a record lacks may exist elsewhere. Keyless.

Reach elsewhere for:

- **Topics, institutions, and telling authors apart:** OpenAlex. Here, `queryAffiliation` beside `queryAuthor` narrows namesakes, but it matches any word of the institution's name and only works that deposit affiliations, so set `authorDetails` and check whose affiliation each row shows. A breakdown by a field Crossref does hold (year, publisher, type, funder name, affiliation string, ORCID, update type) is one call with `facets` on crossref_search_works.
- **Citation counts as a measure of influence, and lists of citing works:** OpenAlex. `isReferencedByCount` counts only the citing works Crossref matched from deposited reference lists, so it differs from other indexes.
- **Biomedical abstracts:** PubMed.
- **A DOI another agency registered:** crossref_get_work and crossref_get_references fail with `doi_not_found` and name the agency. For DataCite, JaLC, mEDRA, KISTI, and OP the error also carries the work's citation when doi.org serves one. For the full record of a DataCite DOI, use a DataCite source.

## Identifiers

| Identifier | Where it comes from |
|:-----------|:--------------------|
| DOI | crossref_search_works, or a citation in hand |
| ISSN (print and electronic) | crossref_search_journals; the record lists every ISSN with its form |
| Funder Registry ID | crossref_search_funders; the bare (`100000001`) and full DOI (`10.13039/100000001`) forms are interchangeable in the `funder` filter |
| Funder ROR | `funders[].ror` on a work from crossref_get_work; usable as the `ror-id` filter |
| DOI prefix | The part of a DOI before the slash |
| Member ID | `memberId` on a work from crossref_get_work or crossref_search_works, the member that holds that DOI now. crossref_get_member with `query` finds one by publisher name, but only by the name the publisher registered (Taylor & Francis is "Informa UK Limited"): for an imprint or brand, start from one of its works. Read `notice` on the record it returns: it says when the registered name is not the one you searched, and when the member holds no works because another took them over |
| ORCID | People on a crossref_get_work record, or on crossref_search_works rows with `authorDetails`; usable as the `orcid` filter |

## Gates

- **A bibliographic hit is a candidate, not a match.** crossref_search_works ranks results for any citation string, including one for a work that does not exist, and same-titled records (reprints, later items) rank beside the original. Before adopting a DOI, confirm title, first author, year, and container against the citation. A record's `title` can be in another language than the citation; `titles`, where present, lists the others. Scores rank one query's results and carry no threshold across queries.
- **Absent is not "none".** A missing abstract, reference list, funder, ORCID, affiliation, `clinicalTrialNumbers`, `assertions`, or `relations` means none was deposited. It does not show that the work reports no trial or has no related version. A dataset, database, or component says what it is in `description` instead of an abstract. An absent `updatedBy` does not show that a work was never retracted.
- **A reviewer or thesis chair is not an author.** They are in `contributors`, with `roles` saying which. `queryAuthor` does not find them; `queryContributor` matches everyone a work credits, so add `"type":"peer-review"` or `"type":"dissertation"` to keep to theirs.
- **Check coverage before saying a venue lacks something.** Read the `coverage` fractions on its crossref_search_journals or crossref_get_member record. A venue that deposits no funding metadata is invisible to the `funder` filter however many of its papers name a funder. A publisher's overall share mixes every type it registers, so pass `work_type` to crossref_get_member for the type in question: a high abstract share can come from preprints while the journal articles have none.
- **A DOI's prefix names who first registered it, not who owns it now.** A journal that changes publisher keeps its DOIs, so crossref_get_prefix can name the former publisher, and a record's `publisher` field is the depositor's text. For the current owner, pass the work's `memberId` to crossref_get_member.
- **The `update-type` filter finds notices.** `{"update-type":"retraction"}` matches retraction notices, whose `updateTo` names the retracted DOI, and works retracted in place, which point at themselves. To screen DOIs you already have, read their `updatedBy` instead (see Screening for retractions).
- **Offset pages can repeat or skip works,** on a search and on a works list. To read every one, walk crossref_search_works with `cursor="*"` and `sort="created"`, or a works list with `works_cursor="*"`.
- **A funder count depends on which figure you read.** Say which one you used (see Counting a funder's works).

## Workflows

### Listing a journal's or funder's works

The works lists on crossref_search_journals and crossref_search_funders take no filters.

| Need | Route |
|:-----|:------|
| Newest works, unfiltered | The tool's own works list (`include_works`) |
| A date range, a type, or `has-abstract` | crossref_search_works with an `issn` or `funder` filter |

- **Journal:** put every ISSN its record lists in one OR filter.
- **Funder with its sub-agencies:** put its ID and every ID in its `descendants` in one OR filter. Add every ID in its `replaces` for its whole history.
- **Grants come back untitled.** A grant deposits no title, and no works list can select its award number, project titles, or investigators; the page's `notice` says so. Read `award`, `projects`, and investigators with crossref_get_work on the grant's DOI.
- **Funder or license terms across many works:** name `funder` or `license` in `fields` on crossref_search_works rather than calling crossref_get_work per DOI. 25 funders come back per work by default, up to 500 with `funderLimit`; `funderCount` is the deposited total.

### Counting a funder's works

| Figure | Works it covers | Grant records |
|:-------|:----------------|:--------------|
| `totalResults` of a `funder` filter on crossref_search_works | Those naming the exact ID | Counted |
| `worksCount` on a `funder_doi` lookup | Those naming the exact ID | Left out |
| `fundedWorksTotal` of the funded-works list | Those naming the ID or a registry descendant | Counted |
| `descendantWorksCount` on a `funder_doi` lookup | Those naming the ID or a registry descendant | Left out |

- **Sub-agencies with other filters:** look the funder up by `funder_doi`, then OR its ID with every ID in `descendants` in the `funder` filter. That covers the same works as the list.
- **Superseded IDs:** works registered against one are in none of these figures. OR the lookup's `replaces` IDs in the same way.
- **No grants, with other filters:** call crossref_search_works with `rows: 0` and `facets` `{"type-name":"*"}`, then subtract the `Grant` count from `totalResults`. The `totalResults` of the same call with `"type":"grant"` gives the same number to subtract.
- **Works that name the funder by ROR alone** are in none of these figures. `{"ror-id":"<ROR>"}` finds them but also matches author affiliations, so its total is not a funding count.

### Counting works

For "how many", call crossref_search_works with a `filter` and `rows: 0`, and read `totalResults`. A text query matches works holding any of its words, so its total does not count the relevant works. For a breakdown, add `facets` to the same call: `{"published":"*","publisher-name":10}`.

- Each facet lists its values with counts over every match, highest first.
- A work with several values (affiliations, update types) counts under each, and one with none under none, so a facet's counts need not sum to `totalResults`.
- A facet that fills its limit may have more values, and `notice` names it. Ask for more, up to 1000, or narrow the filter.
- `totalDois` on a journal or publisher record covers only works with an issued date. `worksByType` on crossref_get_member counts every record, figures and supplements included, so it can add up to far more.

### Screening for retractions

Put up to 100 DOIs in one OR `doi` filter on crossref_search_works, set `rows` to at least their number (it defaults to 20), and read `updatedBy` on each row.

A DOI with no row was not checked. It may be an alias, which matches nothing in a `doi` filter, or belong to another agency. When the filter lists only DOIs, `notice` names the ones that matched no record. Look those up with crossref_get_work, which follows an alias to its prime record and names the other agency.

Some servers also return `reasons` on each `retraction-watch` entry, in Retraction Watch's own words; credit Retraction Watch when you repeat them. Crossref has no update type for a reinstatement, so a reinstated paper can still carry a `retraction` entry; there, `notice` names the record Retraction Watch files as a reinstatement. An entry without `reasons` does not mean none was given: `notice` says when they could not be read, and on a server that never returns them, the notice the entry names is the place to look.

### Finding a preprint or its published version

Go through crossref_get_work first, then search for links the record leaves out. `relation.object` matches case-sensitively against the DOI as the other record's depositor typed it, while Crossref lowercases DOIs in its own fields.

- **Preprint to article:** crossref_get_work on the preprint returns `publishedVersions`, which reads the articles' own records, because a preprint's record can omit its published version. It tries the DOI in lower case and as you typed it; `notice` says so when neither matches. The search behind it is `{"relation.type":"has-preprint","relation.object":"<preprint DOI>"}`. Keep the DOI's original casing, or OR the variants: `"10.x/lower,relation.object:10.x/Mixed"`.
- **Article to preprint:** `relations` from crossref_get_work on the article lists its `has-preprint` entries. `{"relation.type":"is-preprint-of","relation.object":"<article DOI>"}` finds preprints that deposited the link themselves. A preprint pointing at `10.1130/B39277.1` is found by that spelling and not by `10.1130/b39277.1`. One that deposited no relation does not match.

### Filter syntax

- **OR on one key.** The filter object holds one value per key. To match either of two values, repeat the key inside the value: `{"issn":"0028-0836,issn:1476-4687"}`, `{"type":"journal-article,type:proceedings-article"}`, `{"doi":"10.1038/171737a0,doi:10.1007/s11277-021-09072-0"}`. Different keys AND together.
- **No value can contain a comma.** Crossref reads one as the start of the next filter.
- **DOI lists.** One call holds 100 DOIs in a `doi` filter, or 70 in the long `10.1002/(sici)…` form.
- **Exact matches.** `container-title` and `group-title` match the whole title, letter case included; for a journal, filter on `issn`. `license.url` matches the URL as deposited, and `https`, `http`, and the trailing slash vary, so OR all four spellings of a Creative Commons URL.
- **Dates.** `from-pub-date` and `until-pub-date` take `YYYY`, `YYYY-MM`, or `YYYY-MM-DD`; a bare year covers the whole year. `from-created-date` bounds when the DOI was registered. A publication date can lie in the future, so a newest-published list can open with dates that have not arrived.
- **Dissertations and most standards have no publication date.** They deposit `approved` instead, so a pub-date filter finds none of them. Use `from-approved-date` and `until-approved-date`.
- **Types.** Use Crossref's own type names: a preprint is `posted-content`. An unknown type comes back as `invalid_parameter` listing every valid one.
- **Publisher.** `member` (numeric ID) matches the works a publisher holds now, titles transferred to it included. `prefix` matches the prefix a record is registered under, whoever holds it now, which is normally the one its DOI starts with.
- **bioRxiv and medRxiv.** Their DOIs begin `10.1101/` or `10.64898/`, but both servers' records are registered under `10.64898` (member openRxiv), so filter on `prefix:10.64898`. `prefix:10.1101` finds Cold Spring Harbor Laboratory Press's own records, chiefly journal articles. Where a publisher's prefix covers journals too, add `type:posted-content` to keep to preprints.

### Formatting citations

crossref_format_citations returns BibTeX (`bibtex`), RIS (`ris`), or CSL-styled text (`text`) for Crossref DOIs. For fields to inspect or filter on, use crossref_get_work.

- **Long bibliographies.** One call formats 25 distinct DOIs and returns the rest in `remainingDois`; pass those back until none remain. A numbered style starts at 1 in every call, so renumber when joining the results.
- **Retractions.** A citation string does not show a retraction: read `notice` and each item's `updatedBy` before using the list. `notice` also names any citation the check did not cover.
- **Per-DOI failures.** A DOI Crossref has no record of (DataCite, JaLC, etc.) returns `doi_not_found`, and a record it cannot format, such as a grant, `format_unavailable`, without failing the rest. Aliased DOIs resolve on their own.
- **Styles.** `style` applies to `text` only and defaults to `apa`. A style Crossref does not accept fails the whole call as `style_not_found`, common names such as `vancouver` and `chicago-note-bibliography` included. These work: `apa`, `ieee`, `chicago-author-date`, `elsevier-vancouver`, `nature`, `modern-language-association`.
