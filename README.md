<div align="center">
  <h1>@cyanheads/crossref-mcp-server</h1>
  <p><b>Resolve DOIs, search 190M+ Crossref works, fetch references, format citations, and look up journals, funders, and publishers via MCP. STDIO or Streamable HTTP.</b>
  <div>8 Tools • 1 Resource</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.7.1-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/crossref-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/crossref-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/crossref-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/crossref-mcp-server/releases/latest/download/crossref-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22crossref-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fcrossref-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://crossref.caseyjhand.com/mcp](https://crossref.caseyjhand.com/mcp)

</div>

---

## Overview

Scholarly metadata from the Crossref REST API. Resolve DOIs, search 190M+ works, fetch reference lists, format citations, and look up journals, funders, and publishers. Records and search results carry the retractions and corrections Crossref has on file. Runs as a stdio process, a local Streamable HTTP server, or the public hosted endpoint above. Ships the `crossref-guide` agent skill (`skill://crossref-guide/SKILL.md`), which MCP clients read for confirming citation matches, filter syntax, funder counts, and current versus former publishers.

### Tools

| Tool | Description |
|:---|:---|
| `crossref_get_work` | Get the full Crossref record for a DOI, retractions and corrections included |
| `crossref_search_works` | Search works by free text, citation, or filter, and count matches by year, publisher, type, and more |
| `crossref_get_references` | List the works a DOI cites, with their DOIs where known |
| `crossref_search_journals` | Find journals by ISSN or title, with an optional list of recent works |
| `crossref_search_funders` | Find funders by name or registry ID, with an optional list of funded works |
| `crossref_get_member` | Get a publisher's DOI counts, work types, and metadata coverage, by name or member ID |
| `crossref_get_prefix` | Find the publisher that registered a DOI prefix |
| `crossref_format_citations` | Format citations as BibTeX, RIS, or a CSL style such as APA, with retractions flagged |

### Resources

| Resource | Description |
|:---|:---|
| `skill://crossref-guide/SKILL.md` | The `crossref-guide` agent skill, as Markdown |

## Capability reference

### `crossref_get_work` <sub>tool</sub>

- One DOI per call. The record holds titles, authors, editors, reviewers and thesis chairs (`contributors`), abstract or description, journal or book, volume and pages, dates, funders, licenses, full-text links, related identifiers, trial registrations, and citation counts, wherever Crossref has them
- `updatedBy` lists the retractions, corrections, expressions of concern, and new versions recorded against the work, each with its `source` (`publisher` or `retraction-watch`). With `CROSSREF_RETRACTION_REASONS` on, a `retraction-watch` entry also gives its `reasons`, here, in search results, and in citations, and `notice` names a record Retraction Watch files as something else, such as a reinstatement. `updateTo` lists the works this record is itself a notice for
- Authors are paged: `limit` defaults to 25 and goes up to 10,000, `authorCount` is the total, and `nextOffset` continues. A grant's investigators are paged the same way. Every other field comes back whole
- Some types add their own fields: `award` and `projects` on a grant, `review` on a peer review, `standardsBody` on a standard, `description` on a dataset, and `version` and `publishedVersions` on a preprint, the second listing the articles that name it as their preprint

---

### `crossref_search_works` <sub>tool</sub>

- Search with `query`, or match one field with `queryTitle`, `queryAuthor`, `queryContributor` (editors, reviewers, and thesis chairs as well as authors), `queryAffiliation`, or `queryContainerTitle`. Text matches any of its words, so use `filter` for a count or a complete list. `queryBibliographic` takes a whole citation and finds its DOI; check the top hit's title, author, and year, since near matches come back even when Crossref doesn't hold the cited work
- `filter` takes Crossref's own keys with string values: `{"type": "journal-article", "from-pub-date": "2024-01-01"}`. To accept either of two values, repeat the key after a comma: `{"type": "journal-article,type:book"}`. A `doi` filter takes up to 100 DOIs, so with `rows` set to match, one call can check a reading list for retractions
- `rows` defaults to 20 and goes up to 500, or 1,000 when `fields` leaves out `abstract` and `assertion`. `fields` picks from 37 names, and eight of them, `funder` and `license` included, come back only when named. A work shows up to 25 authors, 25 editors, 25 other contributors, and 25 funders; `authorLimit` and `funderLimit` go up to 500. `authorDetails: true` adds each person's ORCID, affiliations, and roles
- `facets` counts every match by year, publisher, type, funder, and 17 other facets, up to 1,000 values each: `{"published": "*", "publisher-name": 10}`. `rows: 0` returns the counts alone

---

### `crossref_get_references` <sub>tool</sub>

- Returns the works a DOI cites, each with the citation text as deposited and, where known, a DOI for `crossref_get_work`. `doiAssertedBy` says whether the publisher supplied that DOI or Crossref matched it
- `limit` defaults to 100 and goes up to 4,000, `referenceCount` is the total, and `nextOffset` continues
- Outgoing references only. Crossref counts the works that cite a DOI but doesn't list them; use OpenAlex for those

---

### `crossref_search_journals` <sub>tool</sub>

- Look up one journal by `issn`, print or electronic, or search titles with `query`. Each query word has to match the start of a title word, so write "Journal", not "J"
- Returns the publisher, ISSNs, DOI counts, and `coverage`: the share of the journal's works deposited with abstracts, references, funders, and so on. The counts and shares cover works with an issued date. An `issn` lookup adds DOI counts by year
- `include_works: true` adds a page of the journal's latest works. It needs a single journal, so a title that matches several fails as `ambiguous_journal` and lists their ISSNs. To narrow works by date or type, use `crossref_search_works` with an `issn` filter
- `rows` defaults to 10 and goes up to 1,000. It sizes the list of journals, or the list of works when `include_works` is set

---

### `crossref_search_funders` <sub>tool</sub>

- Look up one funder by `funder_doi`, as a registry ID (`100000001`) or full DOI (`10.13039/100000001`), or search names with `query`, which matches words the way the journal search does
- Returns the name, country, and alternate names. A `funder_doi` lookup adds `worksCount`, `descendants` (the registry IDs of the funders under it), and `descendantWorksCount` (a count that includes theirs). Both counts leave out grants. A retired entry names its successor in `replacedBy`
- `include_works: true` adds a page of funded works and, like the journal list, needs a single match (`ambiguous_funder`). `rows` works as it does for journals
- The funded-works list covers the funders under this one too, while a `funder` filter on `crossref_search_works` counts only the ID you give it. Neither finds a work that names the funder only by its ROR ID

---

### `crossref_get_member` <sub>tool</sub>

- A member is an organization that registers DOIs, usually a publisher. Send its name in `query`, or its numeric `member_id`, which is the `memberId` on any work it holds now
- A name that matches several members fails with the list of them, each with its ID and DOI count. Only registered names are searched: Taylor & Francis is under Informa UK Limited
- `notice` says when the member was found under another spelling or is registered under another name, and when it holds no works, as after a sale or merger
- Returns the publisher's names, DOI prefixes, DOI counts, counts by work type, and `coverage` as on a journal. Only the counts by type include works with no issued date
- `work_type`, such as `journal-article`, adds the coverage of that type alone. The overall figure mixes journals with preprints, books, and everything else the publisher registers

---

### `crossref_get_prefix` <sub>tool</sub>

- Takes the part of a DOI before the slash (`10.1038`) and returns the publisher's name and its `memberId` for `crossref_get_member`
- It names whoever registered the prefix. A journal that changes publisher keeps its DOIs, so for a work's current publisher use the `memberId` on the work

---

### `crossref_format_citations` <sub>tool</sub>

- `format` is `bibtex`, `ris`, or `text`. For `text`, `style` takes a CSL style ID: `apa` by default, or others such as `ieee`, `nature`, `chicago-author-date`, and `elsevier-vancouver`
- One call formats 25 DOIs. Send up to 500, and the rest come back in `remainingDois` for the next call
- Each DOI has its own `status`: `ok` with a `citation`, or `error` with a `reason`. A style Crossref doesn't accept (`style_not_found`) or a rate limit fails the whole call
- A citation's text doesn't show a retraction. Read `notice`, which names works that were retracted, withdrawn, or questioned and any it couldn't check, and `updatedBy` on each citation

---

### `skill://crossref-guide/SKILL.md` <sub>resource</sub>

- Plain Markdown, no parameters. The tools work without it
- Also in the npm package, the `.mcpb` bundle, and the Docker image as `skills/crossref-guide/SKILL.md`

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

Crossref-specific:

- DOIs can be pasted as copied: as a doi.org link, after a `doi:` label, or inside brackets or quotation marks. One that isn't found is cleaned up and tried once more; if that works, `notice` names both spellings
- A page size over a tool's limit returns the limit and says so in `notice`. Set `CROSSREF_CLAMP_LIMITS=false` to reject it instead
- Works page two ways. Offset pages stop at 10,000 results and can repeat or skip works. A cursor walk reads every match once: `cursor: "*"` with `sort: "created"` on `crossref_search_works`, or `works_cursor: "*"` on the journal and funder tools. Journal and funder name searches page by offset, up to 100,000
- `crossref_get_work`, `crossref_get_references`, and `crossref_get_prefix` name the agency that registered a DOI or prefix Crossref doesn't hold. For a DOI from DataCite, JaLC, mEDRA, KISTI, or OP, the error also carries the work's citation when doi.org has one
- Publishers choose what to deposit. A missing abstract, reference list, funder, or `updatedBy` means Crossref has none on file, not that none exists
- No API key. Rate limits, server errors, and dropped connections are retried with backoff, honoring `Retry-After`

Agent-friendly output:

- `updatedBy` is on records, search results, and citations, so checking a list for retractions doesn't take a call per DOI
- `notice` explains what a page can't show on its own: why it is empty, that a limit was applied, that a DOI is an alias, or where to continue
- Titles, abstracts, and citation strings are plain text, with JATS, HTML, and MathML converted. DOIs and links are passed through as deposited
- Errors carry a typed `reason` (`doi_not_found`, `unknown_filter`, `invalid_parameter`, `page_too_large`, and others) and a hint on what to do next

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http crossref-mcp-server https://crossref.caseyjhand.com/mcp
```

Or run it locally:

```sh
claude mcp add crossref-mcp-server -- npx -y @cyanheads/crossref-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "crossref-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/crossref-mcp-server"]
    }
  }
}
```

No account or key is needed. Your email in `CROSSREF_MAILTO` (`-e CROSSREF_MAILTO=your-email@example.com`, or an `env` entry) puts requests in Crossref's [polite pool](https://www.crossref.org/documentation/retrieve-metadata/rest-api/access-and-authentication/), which raises the rate limit from 5 to 10 DOI lookups and from 1 to 3 searches per second. For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `CROSSREF_MAILTO` | Contact email sent to Crossref with every request, for the polite pool's higher rate limits. Never sent to doi.org, which the server asks about DOIs Crossref doesn't hold. | none |
| `CROSSREF_BASE_URL` | Crossref API base URL. | `https://api.crossref.org` |
| `CROSSREF_TIMEOUT_MS` | Timeout for each attempt at a request, in ms (`1000` to `60000`). A value above `25000` can let a call outlast the 60 s that MCP clients wait by default. | `10000` |
| `CROSSREF_CLAMP_LIMITS` | Apply a tool's limit when a page size or the length of `dois` is over it, with a notice. Set `false` to reject the call instead. | `true` |
| `CROSSREF_NORMALIZE_INPUTS` | Accept DOIs and funder DOIs as pasted, with spaces, labels, brackets, or a link missing its `https://`. Set `false` to take only a bare DOI, a `https://doi.org/` or `https://dx.doi.org/` link, or a `doi:` prefix. | `true` |
| `CROSSREF_RETRACTION_REASONS` | Say why each retraction, correction, or expression of concern on record with Retraction Watch was issued. The first call that needs it downloads [the data Crossref publishes](https://gitlab.com/crossref/retraction-watch-data), about 70 MB, and a call after a day renews it. About 6 MB stays in memory. | `false` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. | `stateless` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). A relative path resolves against the application root, which for an installed server is the server package's own directory. | `<app-root>/logs` |
| `OTEL_ENABLED` | Enable [OpenTelemetry](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for every server setting and the common framework overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.5.0](https://bun.sh/) or higher (or Node.js v24+).

- **Clone and install**:

  ```sh
  git clone https://github.com/cyanheads/crossref-mcp-server.git
  cd crossref-mcp-server && bun install
  cp .env.example .env   # set CROSSREF_MAILTO as needed
  ```

- **Build and run the production version**:

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:http
  # or
  bun run start:stdio
  ```

- **Run checks and tests**:
  ```sh
  bun run devcheck  # Lints, formats, type-checks, and more
  bun run test      # Runs the test suite
  ```

### Docker

```sh
docker run --rm -p 3010:3010 ghcr.io/cyanheads/crossref-mcp-server:latest
```

The image defaults to HTTP transport, stateless session mode, and logs to `/var/log/crossref-mcp-server`. To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/crossref-mcp-server:latest"]`. To build locally, `docker build -t crossref-mcp-server .`; OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/mcp-server/tools` | Tool definitions (`definitions/*.tool.ts`) and the input, paging, and output helpers they share. |
| `src/services/crossref` | Crossref client: requests, retries, paging, text cleanup, and the doi.org lookups for DOIs Crossref doesn't hold. |
| `src/services/retraction-watch` | Reader for the Retraction Watch data, used when `CROSSREF_RETRACTION_REASONS` is on. |
| `src/config` | Server-specific environment variable parsing and validation with Zod. |
| `tests/` | Unit and integration tests, mirroring the `src/` structure. |
| `skills/` | The published `crossref-guide` agent skill. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for logging, `ctx.state` for storage
- Register new tools in the `allToolDefinitions` array in `src/mcp-server/tools/definitions/index.ts`
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.
