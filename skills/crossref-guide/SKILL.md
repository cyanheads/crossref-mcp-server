---
name: crossref-guide
description: Judgment for the crossref_* tools — confirming a citation match, choosing between the journal/funder works lists and a filtered crossref_search_works, Crossref filter syntax (OR on one key, date bounds, types), DOI prefix versus current publisher, and deposit-dependent coverage. Use when resolving references to DOIs, listing a journal's, funder's, or publisher's works, counting works, or screening for retractions.
license: Apache-2.0
metadata:
  author: cyanheads
  version: "1.5"
---

## Scope

Crossref holds the metadata publishers deposit for Crossref-registered DOIs: journal articles, books and chapters, proceedings, preprints, peer reviews, and some datasets. Abstracts, reference lists, funders, ORCIDs, affiliations, and licenses are each deposited or not at the publisher's choice, so what a record lacks may exist elsewhere. Keyless.

Reach elsewhere for:

- Aggregations over what Crossref does not hold (works per topic or per disambiguated institution), author disambiguation, institutions, and topics — OpenAlex. A breakdown by a field Crossref does hold — year, publisher, type, funder name, affiliation string, ORCID, update type — is one call: `facets` on crossref_search_works.
- Citation counts as a measure of influence — OpenAlex. `isReferencedByCount` counts only the citing works Crossref matched from deposited reference lists, so it differs from other indexes.
- Biomedical abstracts — PubMed. A DOI registered with DataCite — a DataCite source. crossref_get_work and crossref_get_references on a DOI another agency registered answer `doi_not_found` naming that agency, and for DataCite, JaLC, mEDRA, KISTI, and OP they also carry the work's citation (title, authors, container, date, publisher, type) when doi.org serves one.

## Identifiers

| Identifier | Where it comes from |
|:-----------|:--------------------|
| DOI | crossref_search_works, or a citation in hand |
| ISSN (print and electronic) | crossref_search_journals — the record lists every ISSN with its form |
| Funder Registry ID | crossref_search_funders; bare (`100000001`) and full DOI (`10.13039/100000001`) forms are interchangeable in the `funder` filter |
| DOI prefix | The part of a DOI before the slash |
| Member ID | `memberId` on a work from crossref_get_work or crossref_search_works — the member that holds that DOI now. No tool searches members by name: start from one of the publisher's DOIs |
| ORCID | Work records (authors); usable as the `orcid` filter |

## Gates

- **A bibliographic hit is a candidate, not a match.** crossref_search_works ranks results for any citation string, including one for a work that does not exist, and same-titled records (reprints, later items) rank beside the original. Before adopting a DOI, confirm title, first author, year, and container against the citation. A record's `title` can be in another language than the citation; `titles`, where present, lists the others. Scores rank one query's results and carry no threshold across queries.
- **Absent is not "none".** A missing abstract, reference list, funder, ORCID, or affiliation means the publisher did not deposit it. Before reporting that a venue lacks something, read the `coverage` fractions on its crossref_search_journals or crossref_get_member record — a venue that deposits no funding metadata is invisible to the `funder` filter however many of its papers name a funder. The same holds for a work: a missing `clinicalTrialNumbers`, `assertions`, or `relations` means none was deposited, not that the work reports no trial or has no related version.
- **A DOI's prefix names who first registered it, not who owns it now.** A journal that changes publisher keeps its DOIs, and they move to the new member, so crossref_get_prefix on the DOI's own prefix can name the former publisher, and the record's `publisher` field is the depositor's text. The current owner is the `memberId` crossref_get_work returns for the DOI; pass it to crossref_get_member for the publisher record.
- **Say which funder scope a count uses.** The funded-works list on crossref_search_funders includes the funder's registry descendants; the `funder` filter on crossref_search_works counts only works asserting that exact ID. Neither counts a work that names the funder by ROR alone; `{"ror-id":"<ROR>"}` finds those (the ROR is in `funders[].ror` from crossref_get_work) but also matches author affiliations, so its total is not a funding count. The filter and the list both count every grant DOI a funder registers. The funder record's `worksCount` is the filter's total less those grant records, so it reads lower; for a count without grants under other filters, call crossref_search_works with `rows: 0` and subtract from `totalResults` the `Grant` count of `facets` `{"type-name":"*"}` (or the `totalResults` of the same call with `"type":"grant"` added). Across sub-agencies, `descendantWorksCount` is the list's total less its grants. For a filtered count that includes sub-agencies, look the funder up by `funder_doi`, which returns its `descendants`, and OR the funder's ID with every one of them in the `funder` filter — that reproduces the list's scope and takes the other filters. Works registered against a superseded ID sit in neither the list nor the filter: the lookup's `replaces` IDs, OR'd in the same way, count the funder's whole history.
- **The update-type filter finds notices.** `{"update-type":"retraction"}` matches the records carrying the update: retraction notices, whose `updateTo` names the retracted DOI, and works retracted in place, which point at themselves. To screen known DOIs, read `updatedBy` on those works instead — several at once through an OR `doi` filter (below); note that aliased DOIs match no row in a `doi` filter, so resolve any missing DOI through crossref_get_work, which follows the alias to its prime record.

## Workflows

### Listing a journal's or funder's works

The works lists on crossref_search_journals and crossref_search_funders take no filters.

| Need | Route |
|:-----|:------|
| Newest works, no filter, or a funder's total with sub-agencies (grant records included; the lookup's `descendantWorksCount` leaves them out) | The tool's own works list (`include_works`) |
| A date range, a type, or `has-abstract` | crossref_search_works with `issn` or `funder` filters |

For a journal through crossref_search_works, pass every ISSN its record lists as one OR filter (below); for a funder with its sub-agencies, its ID and every ID in its `descendants`, plus every ID in its `replaces` for its whole history.

A grant record deposits no title, and its award number, project titles, and investigators sit in fields no works list can select: a grant row on a works list is untitled and the page's `notice` says so. Read a grant's `award`, `projects`, and investigators with crossref_get_work on its DOI. To check funder or license terms across many works, name `funder` or `license` in `fields` on crossref_search_works rather than calling crossref_get_work per DOI (25 funders come back per work by default, up to 500 with `funderLimit`; `funderCount` is the deposited total). Offset pages of a works list, or of a search, can repeat or skip works: to read every one, walk with `works_cursor="*"`, or on crossref_search_works with `cursor="*"` and `sort="created"`.

### Filter syntax

- **OR on one key.** The filter object holds one value per key, but Crossref ORs a repeated key and the server joins pairs with commas, so a value carrying `,key:value` adds a second pair: `{"issn":"0028-0836,issn:1476-4687"}`, `{"type":"journal-article,type:proceedings-article"}`, `{"doi":"10.1038/171737a0,doi:10.1007/s11277-021-09072-0"}`. Different keys AND together. No value can contain a comma. One call holds 100 DOIs in a `doi` filter, or 70 in the long `10.1002/(sici)…` form. `container-title` and `group-title` match the whole title exactly, letter case included; filter on `issn` for a journal. `license.url` matches the URL exactly as deposited, and `https`, `http`, and the trailing slash vary, so OR all four spellings of a Creative Commons URL. An aliased DOI matches no row in a `doi` filter; crossref_get_work resolves it to its prime record.
- **Dates.** `from-pub-date` and `until-pub-date` take `YYYY`, `YYYY-MM`, or `YYYY-MM-DD`; a bare year covers the whole year. `from-created-date` bounds when the DOI was registered rather than published. Dissertations and most standards deposit their date as `approved` rather than a publication date, so a pub-date filter finds none of them — bound them with `from-approved-date` and `until-approved-date`. A recorded publication date can lie in the future, so a newest-published list can lead with dates that have not arrived.
- **Types.** Crossref's own type names: a preprint is `posted-content`. An unknown type comes back as `invalid_parameter` listing every valid one.
- **Publisher scope.** `member` (numeric ID) matches the works a publisher holds now, under every prefix, including titles transferred to it; `prefix` matches the prefix a record is registered under, whoever holds it now — normally the one its DOI starts with. bioRxiv and medRxiv preprints are the exception to read carefully: their DOIs begin `10.1101/` or `10.64898/`, and the record's prefix is now `10.64898` (member openRxiv) for both, so `prefix:10.64898` finds the preprints of both servers, while `prefix:10.1101` finds Cold Spring Harbor Laboratory Press's own records, journal articles chiefly, not bioRxiv or medRxiv. Where a prefix is shared with journals, add `type:posted-content` to keep to preprints.
- **A journal article's preprint.** crossref_search_works with `{"relation.type":"is-preprint-of","relation.object":"<the article DOI>"}` returns preprints that deposited that relation. `relation.object` matches case-sensitively against the DOI as the preprint deposited it, while Crossref lowercases DOIs in its own fields, so send the DOI as the preprint wrote it (a preprint pointing at `10.1130/B39277.1` is found by that spelling and not by `10.1130/b39277.1`). A preprint that deposited no relation does not match; the article's own `relations` from crossref_get_work list its `has-preprint` entries. The other direction needs the same care: a preprint's own record can omit its published version, and `relation.object` matches case-sensitively here too. crossref_get_work on the preprint returns `publishedVersions`, ORing Crossref's lowercased DOI with the caller's spelling when they differ only in case (and stating the case-sensitivity caveat in `notice` when none match); when searching directly with crossref_search_works (`{"relation.type":"has-preprint","relation.object":"<preprint DOI>"}`), preserve original preprint DOI casing or OR casing variants (`"10.x/lower,relation.object:10.x/Mixed"`).
- **Counting.** For "how many", call crossref_search_works with `rows: 0` and read `totalResults`. For a breakdown (per year, per type, per publisher), add `facets` — `{"published":"*","publisher-name":10}` — in the same call: each facet is that field's values with their counts over every record `totalResults` counts, highest first. A work carrying several values (affiliations, update types) counts under each and one carrying none under none, so a facet's counts need not sum to `totalResults`. A facet whose values fill its limit may have more: `notice` names it, and a larger count (up to 1000) or a narrower filter reaches the rest.

### Formatting citations

Use crossref_format_citations when you need formatted BibTeX (`bibtex`), RIS (`ris`), or CSL-styled bibliography text (`text`) for Crossref DOIs; structured metadata (fields for inspection or filtering) stays with crossref_get_work.

- **Long bibliographies.** One call formats 25 distinct DOIs and returns the rest in `remainingDois`; pass those back until none remain. A numbered style starts at 1 in every call, so renumber when joining the results.
- **Retractions.** A citation string does not show a retraction: read `notice` and each item's `updatedBy` before using the list. `notice` also names any citation the check did not cover.
- **Crossref DOIs only.** HTTP 308 aliases resolve transparently. A DOI Crossref has no record of (DataCite, JaLC, etc.) returns per-item `doi_not_found`, and a record it cannot format, such as a grant, `format_unavailable`, without failing the rest of the batch.
- **CSL style IDs (`format: "text"`).** `style` defaults to `"apa"` (ignored with a notice on `bibtex` and `ris`) and is lowercased before sending. Crossref rejects some common names — including `vancouver` and `chicago-note-bibliography` — with `style_not_found` (aborting the batch); verified Crossref style IDs include `apa`, `ieee`, `chicago-author-date`, `elsevier-vancouver`, `nature`, and `modern-language-association`.
