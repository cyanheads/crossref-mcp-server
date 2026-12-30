# crossref-mcp-server: Design

Why this server has the shape it has. `CLAUDE.md` holds the working rules for changing it; this document holds what the tools are for, the facts about Crossref that constrain them, and the decisions behind behavior that would otherwise look arbitrary.

## Purpose and boundaries

Crossref is the largest DOI registration agency for scholarly publishing. Its public REST API holds the metadata publishers deposit for more than 190 million works: journal articles, books, chapters, conference papers, preprints, dissertations, standards, grants, peer reviews. The server gives an agent that record as deposited, for four jobs:

1. **Resolve a reference.** Turn a DOI or a citation string into the canonical record.
2. **Check a work.** Has it been retracted or corrected, who funded it, under which license, what does it cite.
3. **Collect works.** Everything a journal, funder, publisher, or query covers, with counts by year, type, or publisher.
4. **Cite.** BibTeX, RIS, or a formatted bibliography.

What it leaves out:

- **Who cites a work.** Crossref publishes the count, not the list. OpenAlex has the citation graph, and the tools that return a count say so.
- **Full text.** The record carries the links a publisher registered. A link does not mean open access.
- **Subject classification.** Crossref's `subject` is empty on nearly every record, so no tool returns it.
- **DOIs from other agencies.** DataCite, JaLC, and the rest keep their own metadata. A not-found answer names the agency that holds the DOI and, where one is served, its citation.
- **Anything derived.** No scores, no merged retraction status, no guessed dates. A field Crossref does not have is absent.

It is read-only, keyless, and stateless. An operator can set `CROSSREF_MAILTO`, the contact address Crossref asks for in return for the higher limits of its "polite" pool. It is one address per deployment, and a caller cannot change it.

## The tools

| Tool | Job | Crossref route |
|:-----|:----|:---------------|
| `crossref_search_works` | Find works by text and filters; count them by facet | `/works` |
| `crossref_get_work` | One DOI's full record | `/works/{doi}` |
| `crossref_get_references` | What a work cites, paged | `/works/{doi}`, the `reference` array |
| `crossref_format_citations` | Citations for up to 25 DOIs a call | `/works/{doi}/transform` |
| `crossref_search_journals` | A journal by title or ISSN, with its works on request | `/journals`, then `/works` filtered on its ISSNs |
| `crossref_search_funders` | A funder by name or ID, with its funded works on request | `/funders`, then `/funders/{id}/works` |
| `crossref_get_member` | A publisher, by ID or name: prefixes, DOI counts, how completely it deposits | `/members/{id}`, `/members` |
| `crossref_get_prefix` | Which publisher registered a DOI prefix | `/prefixes/{prefix}` |

**References are a separate tool because of their size.** Most works deposit none, and the median list among those that do is 28 entries, but one bibliography record holds 25,814, about 5.9 MB whole. Crossref cannot serve the list alone, so the tool fetches the full record and returns a page of the array.

**Citations are a separate tool because they are a batch.** A caller holds a list of DOIs and wants one block of text back. The payload is not JSON, each DOI is a request of its own, and one that fails must not cost the others. `crossref_get_work` keeps the structured record.

**Journals and funders are two tools, not one with a mode.** They have different identifiers, output, and follow-up calls. Each returns its works list through `include_works`, because naming a journal and asking for its recent papers is one question.

**Members and prefixes are two tools because they answer different questions.** A prefix record says who registered the prefix. The member record says who the publisher is and what it deposits. A work's own `memberId` says who publishes it now.

**A publisher's name is an input on `crossref_get_member`, not a tool of its own.** The name search returns whole member records and nearly always ends in one, so a separate tool would cost a second call and a ninth description.

**The published skill, `crossref-guide`, carries what no single description can:** when a match is good enough to cite, which of two routes to a works list answers the question, what a missing field proves. The server defines no resources, since records are fetched live and the tools already reach every one, and no prompts.

## Upstream facts

These were checked against the live API. Each one shapes a tool.

### Paging and order

| | `/works` | `/funders/{id}/works` | `/journals`, `/funders` search |
|:--|:--|:--|:--|
| `offset + rows` ceiling | 10,000 | 10,000 | 100,000 |
| Cursor | yes | yes | no |
| `select=` | yes | yes | not used |
| `rows` maximum | 1,000 | 1,000 | 1,000 |

- A cursor is a search-after key. The token decodes from base64 to the last row's sort values and DOI, so it changes on every page, and it runs from about 40 to 90 characters. The last page with records still carries one, and Crossref has at times returned one on the empty page after it. An empty page is the only reliable end.
- Crossref refuses `published`, `published-print`, `published-online`, and `issued` as a sort beside a cursor (`sort-criteria-incompatible-with-cursor`). It walks `created`, `deposited`, `indexed`, `updated`, `score`, `is-referenced-by-count`, and `references-count`.
- A cursor walk with no sort runs by registration date, oldest first, even when the request has a query. `order` without `sort` is ignored.
- Offset pages sorted by publication date reshuffle works that share a date, so consecutive pages can repeat one and miss another. Relevance scores also vary a little between identical requests.

### Selecting fields

- `/works/{doi}` refuses `select=`. On the list routes it takes whole top-level fields and never cuts inside an array, so long author lists have to be bounded here.
- Select names are case-sensitive: `DOI`, not `doi`.
- `institution`, `subtype`, `description`, and `version` are not selectable. No works list can return them, and `crossref_get_work` is the only tool that does.
- Without `select=`, a list returns whole records, reference lists included. A 1,000-row page of works funded by the US National Science Foundation is 23.3 MB whole and 0.39 MB with the nine names its summary reads.

### Size limits

- Crossref assembles a page in a buffer of 104,857,600 bytes. A page that passes it gets HTTP 500 with a body naming `ContentTooLongException`, every time. Long author lists are what fill one. The sizes in the message are not proportional to `rows`, so no row count can be computed from them.
- The request line is limited to about 8,000 characters, answered with 414 or 431.
- A facet returns at most 1,000 values. Its `value-count` is the number returned, not the number that exist.

### Filters

- Keys are hyphenated. The filter string is split on commas with no escape, so no value can contain one. Repeating a key means OR.
- There is no open-access filter. `license.url` with a Creative Commons URL is the closest, and it matches the exact spelling deposited: `http` or `https`, with or without the final slash. `directory:DOAJ` passes validation and then answers 500.
- `container-title` and `group-title` match a whole title, letter case included, as Crossref stores it, with `&`, `<`, and `>` escaped.
- An `issn` value is read leniently: digits and `X` are kept, and the first run of seven digits and a check character is the ISSN. A value with no such run gets a 500.
- `relation.object` is case-sensitive, although Crossref lowercases the DOI on every record.
- A retired DOI is an alias. `/works/{doi}` follows it to the prime record; a `doi` filter matches nothing.

### What the data looks like

- **Almost nothing is guaranteed.** A field is absent because a publisher did not deposit it, or `null` because Crossref knows the value is unknown. A route that returns one record also writes a field the record lacks as `null`, where a list leaves the key out: `10.56279/bmrj.v27i1.7` has a `null` publisher. Those are dropped as the record arrives. Abstracts, affiliations, and reference lists are often missing, reference lists most of all before 2000.
- **Dates.** A record has up to four publication-date fields. `published` tracks the earlier of the print and online dates, and `issued` is the only one Crossref guarantees. A record with no known date holds `[[null]]` there.
- **Reviewers and thesis chairs are not authors.** Crossref moved a peer review's reviewer from `author` to `contributor` in May 2026, and theses carry chairs in `chair`. `query.author` matches neither; `query.contributor` matches everyone. About a quarter of theses hold one `contributor` entry with no name and `role: [null]`.
- **A person's `role` can say more than the list they are on:** `corresponding-author`, or a CRediT code such as `formal-analysis`.
- **Dissertations and most standards have no publication date.** All 1.1 million dissertations carry `approved` and none carries a publication date, so a publication-date filter matches none of them. `from-approved-date` and `until-approved-date` do.
- **A dataset has a description where an article has an abstract.** About a third of sampled datasets carry one, as do some databases and components, and none of those carries an abstract as well.
- **DOI counts and coverage shares leave out works with no issued date.** PLOS's record counts about 422,000 works, while its counts by type add 4.7 million components. The overall share also mixes types: Elsevier's abstracts are on its preprints and hardly ever on its journal articles.
- **An organization may be named by ROR alone.** In samples, about 3.5% of funding acknowledgements and 2.6% of affiliations had a ROR ID and no name.
- **A journal's works are split across its ISSNs.** BMJ's record lists seven; one of them holds 5,514 of its 456,306 works, none newer than 1988. An ISSN can also belong to two records: `1536-6065` is on both *Physical Review* and *Physical Review (Series I)*.
- **A prefix outlives a sale.** `10.1155` is registered to Hindawi (member 98), while `10.1155/2024/9760680` is published by Wiley (member 311).
- **Update links can be wrong.** The retracted Lancet paper `10.1016/S0140-6736(20)31180-6` lists four of its own notices as works that *it* retracts, so whether a work was retracted is read from `updated-by` alone.
- **A preprint's record can leave out its published version** while the article's record names the preprint. `10.1101/2020.03.22.002386` deposits an empty `relation: {}`, which is common; the Nature article that followed it does name it.
- **Grants have no title, abstract, or authors.** They carry an award number and projects with investigators, one of them 540 people long. `select=` refuses those fields, so a grant on a works list has no title.
- **Funder counts differ by route.** `/funders/{id}/works` includes the funder's sub-agencies; the `funder` filter does not (about 574,000 works against 467,000 for the National Science Foundation). The registry's own counts leave out grant records, which both of the others include. None of them sees a work that names the funder only by ROR.

## Rules all tools share

**Both result surfaces carry the same data.** Some clients read `structuredContent`, others only `content[]`. `format()` renders every value and never shortens a list. When a list has to be bounded, the handler bounds it once, the response carries the full total beside the page, and an input reaches the rest. The caveats and counts go through the enrichment block, which the framework writes to both.

**Lists with a long tail are paged; the rest come back whole.** Authors, a grant's investigators, and references are paged on the tools that return one record. `crossref_search_works` already pages works, so it cuts each work's authors, editors, other contributors, and funders at a limit, shows the total, and names `crossref_get_work` as the way to the rest. On `crossref_get_work`, editors, contributors, update links, relations, assertions, and trial numbers are never cut: none runs long in any sample, and no other tool could reach what a cap left out.

**Page caps are sized by what a client receives.** Each input is capped at Crossref's own maximum, lowered only where a page of that size runs well past a megabyte on one surface. `crossref_search_works` has two row caps: 500 when the selection includes `abstract` or `assertion`, which are free text of any length, and 1,000 otherwise. The figures behind each cap are in `page-size.ts`.

**An input with one clear reading is accepted.** A DOI is read as pasted, a blank string is an omitted input, an oversized page size becomes the largest page, a window that crosses the offset ceiling is cut to the rows that fit. The response says what was changed. An operator who wants strict validation instead sets `CROSSREF_CLAMP_LIMITS=false` or `CROSSREF_NORMALIZE_INPUTS=false`. An input with two readings is refused: a name that matches several journals, a cursor beside an offset.

**A caveat is said once, in `notice`,** in the order that matters to the reader: a retraction before a page range.

**An empty page explains itself.** It renders no block of its own, so the notice comes first and says which cause applies: nothing matched, the offset is past the end, or the walk is finished.

**Text is cleaned, identifiers are not.** DOIs, ISSNs, URIs, and type codes are returned exactly as deposited.

## Deadlines and retries

MCP clients commonly give up after 60 seconds, and a caller that gives up learns nothing. The time limits exist to answer before that:

| Scope | Limit | Constant |
|:------|:------|:---------|
| One attempt | 10 s, set by `CROSSREF_TIMEOUT_MS` | `server-config.ts` |
| One request with its retries | 25 s | `REQUEST_DEADLINE_MS` |
| All requests of one tool call | 50 s | `CALL_DEADLINE_MS` |
| A citation batch | 45 s | `CITATION_BATCH_DEADLINE_MS` |

The last three rise to `CROSSREF_TIMEOUT_MS` when an operator sets it higher. Transient failures are retried up to three times with exponential backoff, or after the wait `Retry-After` names. Three failures look transient and are not retried. A body that arrives complete and does not parse, and a page too large to assemble, fail the same way every time. An attempt that used its whole window costs another full window to repeat. When a deadline runs out, the caller gets the last completed attempt's rate limit if there was one, since that wait is still the right next move.

Some requests only improve an answer already in hand: a preprint's published version, the respellings of a journal title, the retraction check on a citation batch. Those get one attempt's time, retry only a rate limit, and never fail the call. The response says what could not be checked.

After a not-found, the server asks the DOI registry at `https://doi.org` who holds the DOI, whatever `CROSSREF_BASE_URL` says. When the answer is DataCite, JaLC, mEDRA, KISTI, or OP, a second request reads the citation from there. Neither request carries the operator's contact address, which was given for Crossref's use.

## Text normalization

Publishers deposit JATS XML, HTML, MathML, and escaped fragments of each into fields that read as text. Every such field is turned into one line of plain text, by the pass that fits its origin:

| Field | Pass | An unknown tag is |
|:------|:-----|:------------------|
| Titles, container titles, dataset and grant descriptions, competing-interest statements | `normalizeMarkupText` | markup, removed |
| Abstracts | `normalizeAbstract` | markup, removed |
| Reference strings | `normalizeReferenceText` | something a person typed, kept |
| Names, places, other plain values | `normalizeText` | not looked for |

The difference in the third column is the central decision. A title is XML, so a bracket in it came from markup. A reference is a citation somebody typed, and its brackets can be content: `Silicon <100> nanowires`, `<http://faostat.fao.org/>`, the `<131::AID-QUA4>` inside a DOI. In a sample of 49,700 works, 3,063 reference fields had a bracket. The rule cleaned 2,467 of them and deleted no text. Stripping every bracket would have deleted URLs, Miller indices, and typed notes.

A bracket is removed when one of these says it is markup, in this order: its shape (a name straight after `<`, attributes as `name="value"`), a region it sits in (a formula, a structured citation, a set of alternatives), or its element name. A name counts only if it is not an ordinary word and nothing of its value lives in an attribute. A link's tags always come out. Where its text does not carry its address, the address follows in parentheses, `BMP-2 (http://www.uniprot.org/uniprot/P12643)`: the address is the part a reader can use, and a raw tag around it is about 100 characters of namespace declarations.

What the passes keep that a plain strip would lose:

- **Formulas.** MathML stores roots, exponents, and fractions as structure, so removing tags turns `(Np)/(N−p)` into `NpN−p`. A deposited TeX annotation is used where there is one, and otherwise the tree is written out in linear notation. Of the publishers sampled, only the American Mathematical Society deposits TeX.
- **Numeric superscripts.** `10<sup>16</sup>` reads `10^{16}`, not `1016`.
- **Abstract structure.** Headings end in `: `, list items are separated by `; `, table rows by `||` and cells by `|`.
- **One copy of an `<alternatives>` set.** The first encoding with text wins, since ranking notations is not this server's call.
- **Escaped markup.** Some publishers escape HTML into a JATS field, once or twice. There it is removed as markup. In a reference it is what the publisher wrote, and stays.
- **Character references.** The full HTML5 set is decoded in a single pass. In samples the rare names never converged on a short list.

`content[]` is Markdown, so a client's renderer reads each value a second time and can eat a bracket the passes kept. The escape happens in `format()`, not in the value, which keeps `structuredContent` free of backslashes.

Every pass is linear in the length of the field, including on text made of thousands of tags nobody closed.

**Accepted losses.** A lone `<b>` or `<p>` typed as content in a reference is removed. A bracketed single word in a title is removed, because it cannot be told from a structural tag.

## Decisions in force

### Searching and paging

- **The works lists on the journal and funder tools take a cursor.** A large journal or funder has hundreds of thousands of works, and offsets reach the first 10,000. Sending the caller to `crossref_search_works` instead would change the answer for a funder, whose filter leaves out sub-agencies.
- **A cursor walk of those lists runs newest-registered first.** Crossref will not walk by publication date, and an unsorted walk would open "recent works" with the oldest.
- **A cursor walk of a query with no sort runs by relevance.** Otherwise a caller who asked a question would get works in registration order.
- **An offset at the ceiling is never handed out as the next page.** It cannot be used, and leaving it out in silence would make a cut list look complete, so the notice states the ceiling, the total, and the way past it.
- **A journal's works are searched under every ISSN on its record,** whichever one the caller passed. One ISSN can hold a small, old part of the journal.
- **`fields` accepts only the names the result can show.** Crossref has 59; a name outside the 37 would be fetched and then dropped with nothing to say so. Eight of the 37 are returned only when named, so a page that did not ask for funders or assertions keeps its size.
- **`rows: 0` is allowed on `crossref_search_works`.** Counts by facet then cost one call with no works in it.
- **A list of known DOIs is checked through the `doi` filter,** about 100 in one call, which is what the length limit on a request leaves room for. The notice names each DOI no record matched, so an alias or a DOI from another agency does not pass for one that was checked.
- **Title and DOI filter values are sent in two spellings.** A title copied from a result reads `&` where Crossref stores `&amp;`, and would match nothing.

### Names and identifiers

- **A DOI is looked up as typed first, and cleaned up only after a 404.** Crossref publishes links with the DOI unescaped, so a `%`, `?`, or `#` may belong to it, and valid DOIs end in `.` or `)`. The second request applies every cleanup at once, which keeps a miss to one extra call. The response names both spellings.
- **A name that matches several records is refused when works were asked for, and always on `crossref_get_member`,** which returns one record. The error lists the candidates and their identifiers. The test is the number of matches, not the rows on the page: `rows: 1` would otherwise pass every time.
- **A name search looks further than the page.** Crossref matches apostrophes and word breaks literally and ranks loosely, so a correct title can return nothing or sit far down the list. A name with no match is tried in up to four respellings. For a publisher the last one leaves dotted initials out, because Crossref matches nothing on most of them, even in a name copied from its own record (`U.S. Fish and Wildlife Service`). A publisher's name is also searched without its "and", since Crossref finds a name registered with `&` by neither spelling: `Royal College of Obstetricians and Gynaecologists` matches the Thai college alone. When the exact name is not on the page, the first 200 matches are read for it, and then the lists of other apostrophe spellings are checked.
- **One match under another name is returned with that name to check.** "Lancet" begins one registered name, a Ukrainian firm's, and The Lancet's publisher is Elsevier. Refusing instead would lose `PLOS`, `Karger`, and most other short names, which find the right member.
- **A member with no works says so.** Crossref keeps the record of a publisher that was sold or merged, name and prefixes included, with every count and share at 0. Of 592 member records read, 80 held no works. Mary Ann Liebert (278) is one, and its journals are SAGE's, so the bare record would say it publishes and deposits nothing.
- **One match is also refused when another apostrophe spelling holds other records.** In a test of 285 journal titles with a possessive, shortened the ways people shorten them, 105 of the 152 forms with a single match had found a different journal.

### Work records

- **`notice` announces a retraction from `updatedBy` alone.** `updateTo` says what a record is a notice for, and the Lancet paper above shows what trusting it would do.
- **Update links are relayed unmerged,** each with its source (publisher or Retraction Watch). The sources can disagree, and a single status would hide that.
- **`contributors` holds everyone whose role has no list of its own,** chairs included, with `roles` saying which. An entry with no name, ORCID, affiliation, or role is Crossref's placeholder and is left out. On `authors`, `editors`, and `translators`, the code that only repeats the list's name is left out too.
- **A search row names people alone until `authorDetails` asks for more.** The details can make a page of names alone up to five times larger, which most searches don't need. It does not lower the `rows` cap: a caller who wants less asks for less.
- **A preprint costs one more request,** which asks Crossref for the works that name it. Its own `relations` cannot be relied on.
- **A description is not read into `abstract`.** Many are captions or labels (`Figure S1`, `x-ray diffraction structure`), and a caller comparing abstracts would take one for a summary of findings.
- **`approved` is its own field.** The date a university approved a thesis is not the date it was published.
- **`titles` and `subtitles` appear only with two or more entries.** A client that cached an earlier output schema rejects a key it does not know, so a list on every record would break that client on every call.
- **A DOI's publisher is read from `memberId` on the work,** never from its prefix.
- **A publication date is read from the first field that states one.** A field holding only unknowns is skipped. A coarser date is not refined from a later field, which could report the online date of a work first published in print.

### Reasons for a retraction

Crossref's API carries the Retraction Watch record ID of an update and never the reason. Crossref publishes the reasons in a CSV of about 70 MB and 75,000 records, renewed on working days, with an ETag and no smaller form.

- **Off unless the operator turns it on.** It makes a second host and a large download part of a server that otherwise asks Crossref one question at a time. When it is off, the output schema leaves `reasons` out: a caller cannot turn it on, and a field that is never filled reads as a retraction nobody explained.
- **The file is read as a stream and only three columns are kept,** with repeated values held once. That is about 6 MB, so nothing is written to disk.
- **One download serves every caller, and none can cancel it.** A caller waits at most 5 seconds, counted from when the download began, so a slow one holds up the calls that arrive as it starts and no others. After a day the next call renews the copy in the background, and a copy that cannot be renewed is kept.
- **An answer without reasons says why:** the data was not read, or it does not hold the record. A file with one malformed record is refused whole, since a skipped row would make the second statement false.
- **A record filed under another nature than its entry's type is named.** Crossref has no type for a reinstatement and gives a reinstated paper a `retraction` entry (`10.1016/j.ophtha.2023.11.021`), so the reasons beside it would read as those of a standing retraction. The type itself is relayed as Crossref has it. Of 1,367 entries compared, 6 differed, 5 of them reinstatements.

### Citations

- **25 DOIs a call, the rest handed back.** That is what fits the batch deadline when an operator has set no contact address and Crossref allows one request at a time. With one set, three run together.
- **Markup in a citation is converted inside the format's own syntax,** so a BibTeX entry stays valid and its identifiers stay as written.
- **Numbered styles are numbered across the call.** Crossref renders each citation alone and numbers every one 1.
- **An editor label with no name is removed.** For a work without editors, many styles still print the label: MLA gives `Science, edited by , vol. 337`. Crossref's record says whether the work has an editor, so the label comes out only when it has none. Before the title, only a label that opens the citation of a work without authors comes out: the authors stand there, and some publishers deposit the word inside a name (`Bertrand (Eds.)`) or as one (`(eds), M. Kochsiek`). Crossref is asked for the authors only when a citation of the call opens that way, since the lists of 25 large-collaboration papers come to 8 MB. Where a name or the end of a title can still stand, the word has to be printed as a blank label is, in lower case with its own mark: authors are called Ed and `Editors`, and many titles are `Letter to the Editor`. A label in any other form there stays, and so does one in brackets right after a word that ends no title: some styles print the authors after the title.
- **Each batch is checked for retractions in one extra request.** A formatted citation gives no sign that the work was withdrawn.

### Errors

- **Crossref's rejections are mapped, not predicted.** The rules are Crossref's and have changed. The exceptions are an unreadable ISSN, which would come back as an outage, and a journal, funder, or publisher query with no letter or digit, which would return the whole index.
- **A page too large to assemble has its own reason.** Reporting it as an outage would tell the caller to retry a request that can never succeed.
- **A not-found DOI says who holds it.** A DataCite DOI and an invented one need opposite next steps.
- **The upstream URL and response body never reach the caller.** The base URL may be a private mirror.

## Options declined

- **Following references several levels deep.** Requests grow with every level. The caller has the DOIs and can choose which to follow.
- **An events tool.** Crossref closed the public Event Data API on 2026-04-23.
- **A tool for work types.** The list is short, and Crossref names the valid values when it rejects one.
- **Staging results for SQL.** Works are descriptive records, not measurements. `facets` answers the counting questions.
- **Facets on the journal and funder works lists.** `crossref_search_works` counts by facet under an `issn` or `funder` filter. For a funder, add its `descendants` to the filter to match the list.
- **Crossref's maximum as the cap on every page size.** The longest reference list alone is 5.9 MB.
- **Dedicated tools for a journal's or funder's works.** The search tools already return both lists in one response.
- **The framework's `fetchWithTimeout` for Crossref requests.** It throws on a non-2xx status before the rejection body can be read, and that body is what tells the caller which value to correct.
- **Interactive app tools, prompts, and an instructions tool.** Nothing here needs a person in the middle of a call, and the published skill holds the guidance the other two would.
