# crossref-mcp-server - Directory Structure

Generated on: 2026-12-30 02:10:28

```text
crossref-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   ├── 0.3.x/
│   ├── 0.4.x/
│   ├── 0.5.x/
│   ├── 0.6.x/
│   ├── 0.7.x/
│   └── template.md
├── docs/
│   └── design.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── release-github.ts
│   ├── split-changelog.ts
│   └── tree.ts
├── skills/
│   └── crossref-guide/
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── mcp-server/
│   │   ├── prompts/
│   │   │   └── definitions/
│   │   ├── resources/
│   │   │   └── definitions/
│   │   └── tools/
│   │       ├── definitions/
│   │       │   ├── format-citations.tool.ts
│   │       │   ├── get-member.tool.ts
│   │       │   ├── get-prefix.tool.ts
│   │       │   ├── get-references.tool.ts
│   │       │   ├── get-work.tool.ts
│   │       │   ├── index.ts
│   │       │   ├── search-funders.tool.ts
│   │       │   ├── search-journals.tool.ts
│   │       │   └── search-works.tool.ts
│   │       ├── blank-input.ts
│   │       ├── cursor-notice.ts
│   │       ├── doi-input.ts
│   │       ├── grant-rows.ts
│   │       ├── markdown-text.ts
│   │       ├── metadata-coverage.ts
│   │       ├── name-search-notice.ts
│   │       ├── name-search-page.ts
│   │       ├── page-size.ts
│   │       ├── registration-agency.ts
│   │       ├── retraction-reasons.ts
│   │       ├── search-works-fields.ts
│   │       ├── search-works-summary.ts
│   │       ├── work-abstract.ts
│   │       ├── work-assertions.ts
│   │       ├── work-contributors.ts
│   │       ├── work-dates.ts
│   │       ├── work-description-version-standards.ts
│   │       ├── work-funders-licenses-links.ts
│   │       ├── work-grants-reviews.ts
│   │       ├── work-locators.ts
│   │       ├── work-published-versions.ts
│   │       ├── work-relations.ts
│   │       ├── work-titles.ts
│   │       ├── work-updates.ts
│   │       └── works-list.ts
│   ├── services/
│   │   ├── crossref/
│   │   │   ├── abstract-outline.ts
│   │   │   ├── blank-editor.ts
│   │   │   ├── bounded-text.ts
│   │   │   ├── citation-batch.ts
│   │   │   ├── citation-text.ts
│   │   │   ├── cited-works.ts
│   │   │   ├── crossref-client.ts
│   │   │   ├── crossref-service.ts
│   │   │   ├── date-parts.ts
│   │   │   ├── doi-registry.ts
│   │   │   ├── doi.ts
│   │   │   ├── html-entities.ts
│   │   │   ├── inline-separator.ts
│   │   │   ├── link-text.ts
│   │   │   ├── markup-elements.ts
│   │   │   ├── markup-text.ts
│   │   │   ├── mathml.ts
│   │   │   ├── name-checks.ts
│   │   │   ├── name-query.ts
│   │   │   ├── name-records.ts
│   │   │   ├── name-search.ts
│   │   │   ├── paging.ts
│   │   │   ├── published-versions.ts
│   │   │   ├── types.ts
│   │   │   ├── upstream-errors.ts
│   │   │   ├── upstream-rejections.ts
│   │   │   ├── works-filter.ts
│   │   │   └── works-query.ts
│   │   └── retraction-watch/
│   │       ├── csv-columns.ts
│   │       └── retraction-watch-service.ts
│   └── index.ts
├── tests/
│   ├── config/
│   │   └── server-config.test.ts
│   ├── fixtures/
│   │   ├── csl/
│   │   │   ├── 10.11501_3075355.json
│   │   │   ├── 10.1400_123456.json
│   │   │   ├── 10.2760_180576.json
│   │   │   ├── 10.3743_kosim.2014.31.4.049.json
│   │   │   ├── 10.48550_arxiv.2507.06261.json
│   │   │   └── 10.5281_zenodo.3242074.json
│   │   ├── errors/
│   │   │   └── content-too-long-500.json
│   │   ├── funders/
│   │   │   ├── 100000002.json
│   │   │   ├── 100000054.json
│   │   │   ├── 501100000780.json
│   │   │   └── 501100001659.json
│   │   ├── mathml/
│   │   │   ├── 10.1090-s0002-9939-05-08007-x.json
│   │   │   ├── 10.1090-s0025-5718-00-01296-5.json
│   │   │   └── 10.1186-s13661-014-0236-x.json
│   │   ├── retraction-watch/
│   │   │   └── records.csv
│   │   └── works/
│   │       ├── __snapshots__/
│   │       │   ├── get-work-existing-fields.snap
│   │       │   ├── get-work-stripped-records.snap
│   │       │   └── search-works-people.snap
│   │       ├── facets/
│   │       │   ├── retraction-journal-issue.json
│   │       │   └── retraction-published-publisher-name.json
│   │       ├── has-preprint/
│   │       │   ├── 10.1101_2020.03.22.002386.json
│   │       │   ├── 10.1101_2025.11.10.687519.json
│   │       │   ├── 10.1364_opticaopen.29459153.v1.json
│   │       │   ├── 10.20944_preprints202302.0051.v34.json
│   │       │   └── 10.2139_ssrn.4944457.json
│   │       ├── 10.1002_alz.70069.json
│   │       ├── 10.1007_978-3-030-58452-8_1.json
│   │       ├── 10.1016_j.apsusc.2007.01.131.json
│   │       ├── 10.1016_j.chemosphere.2021.130212.json
│   │       ├── 10.1016_s0140-6736_20_31180-6.json
│   │       ├── 10.1016_s0140-6736_20_31324-6.json
│   │       ├── 10.1038_s41586-020-2649-2.json
│   │       ├── 10.1038_s41598-025-13404-6.json
│   │       ├── 10.1039_c8tx00041g.json
│   │       ├── 10.1039_d4ra08825e_v2_review1.json
│   │       ├── 10.1093_esj_aakag023.1154.json
│   │       ├── 10.1093_oxfordhb_9780199355228.001.0001.json
│   │       ├── 10.1096_fasebj.29.1_supplement.729.14.json
│   │       ├── 10.1101_2020.03.22.002386.json
│   │       ├── 10.1101_2025.10.16.25338155.json
│   │       ├── 10.1101_2025.11.10.687519.json
│   │       ├── 10.1103_physrevd.109.023023.json
│   │       ├── 10.1109_icetce.2011.5774727.json
│   │       ├── 10.1109_ieeestd.2016.7485978.json
│   │       ├── 10.1111_1460-6984.13007.json
│   │       ├── 10.1136_gut.2010.223362.28.json
│   │       ├── 10.1136_gutjnl-2012-302514d.71.json
│   │       ├── 10.1136_gutjnl-2023-331742.json
│   │       ├── 10.1155_2024_9760680.json
│   │       ├── 10.11606_t.48.2015.tde-14122015-153241.json
│   │       ├── 10.1186_s13071-025-06765-4.json
│   │       ├── 10.1186_s40425-019-0765-z.json
│   │       ├── 10.1257_rct.20049-2.0.json
│   │       ├── 10.1364_oe.572415.json
│   │       ├── 10.1364_opticaopen.29459153.v1.json
│   │       ├── 10.14264_d171147.json
│   │       ├── 10.20944_preprints202302.0051.v34.json
│   │       ├── 10.2139_ssrn.4944457.json
│   │       ├── 10.2172_207649.json
│   │       ├── 10.22261_jea.5gsnt8.json
│   │       ├── 10.26434_chemrxiv-2025-l1bzs.json
│   │       ├── 10.32388_kkcnxz.json
│   │       ├── 10.32469_10355_60386.json
│   │       ├── 10.3390_lubricants14090356.json
│   │       ├── 10.35802_220488.json
│   │       ├── 10.4028_b-orkie8.json
│   │       ├── 10.4135_cqresrre20081017.json
│   │       ├── 10.4324_9781032694238.json
│   │       ├── 10.46936_incite_60012472.json
│   │       ├── 10.47094_978-65-6036-545-2.json
│   │       ├── 10.47379_ls21017.json
│   │       ├── 10.5194_amt-2017-159-rc2.json
│   │       ├── 10.52044_hfsp.lt0002402017-l.pc.gr.163608.json
│   │       ├── 10.5256_f1000research.147174.r355552.json
│   │       ├── 10.5256_f1000research.210046.r547643.json
│   │       ├── 10.54499_la_p_0104_2020.json
│   │       ├── 10.56279_bmrj.v27i1.7.json
│   │       ├── 10.5980_jpnjurol.98.194_2.json
│   │       ├── 10.61147_oee-00043966.json
│   │       ├── 10.61686_aialz48365.json
│   │       ├── 10.69777_334076.json
│   │       ├── 10.7202_1116509ar.json
│   │       ├── 10.7554_elife.03714.json
│   │       └── 10.7554_elife.107162.2.json
│   ├── helpers/
│   │   ├── citation-requests.ts
│   │   ├── content.ts
│   │   ├── crossref-responses.ts
│   │   ├── meter.ts
│   │   ├── mock-service.ts
│   │   ├── retraction-watch.ts
│   │   └── scaling.ts
│   ├── prompts/
│   ├── resources/
│   ├── scripts/
│   │   └── agent-doc-entry.test.ts
│   ├── services/
│   │   ├── crossref/
│   │   │   ├── blank-editor.test.ts
│   │   │   ├── citation-batch.test.ts
│   │   │   ├── citation-text.test.ts
│   │   │   ├── crossref-client.test.ts
│   │   │   ├── crossref-service.test.ts
│   │   │   ├── date-parts.test.ts
│   │   │   ├── doi.test.ts
│   │   │   ├── html-entities.test.ts
│   │   │   ├── markup-regions.test.ts
│   │   │   ├── markup-text.test.ts
│   │   │   ├── mathml.test.ts
│   │   │   ├── name-query.test.ts
│   │   │   ├── name-search.test.ts
│   │   │   ├── numeric-superscripts.test.ts
│   │   │   ├── paging.test.ts
│   │   │   ├── upstream-classification.test.ts
│   │   │   └── works-filter.test.ts
│   │   └── retraction-watch/
│   │       ├── csv-columns.test.ts
│   │       └── retraction-watch-service.test.ts
│   ├── tools/
│   │   ├── cursor-notice.test.ts
│   │   ├── date-surface.test.ts
│   │   ├── doi-input.test.ts
│   │   ├── format-citations.tool.test.ts
│   │   ├── get-member-by-name.test.ts
│   │   ├── get-member.tool.test.ts
│   │   ├── get-prefix.tool.test.ts
│   │   ├── get-references.tool.test.ts
│   │   ├── get-work-records.test.ts
│   │   ├── get-work.tool.test.ts
│   │   ├── input-strictness.test.ts
│   │   ├── markdown-surface.test.ts
│   │   ├── markdown-text.test.ts
│   │   ├── mathml-surface.test.ts
│   │   ├── metadata-coverage.test.ts
│   │   ├── name-search-notice.test.ts
│   │   ├── name-search-twins.test.ts
│   │   ├── page-size.test.ts
│   │   ├── registration-agency.test.ts
│   │   ├── retraction-reasons.test.ts
│   │   ├── search-blank-inputs.test.ts
│   │   ├── search-empty-pages.test.ts
│   │   ├── search-funders.tool.test.ts
│   │   ├── search-journals.tool.test.ts
│   │   ├── search-works-fields.test.ts
│   │   ├── search-works.tool.test.ts
│   │   ├── work-contributors.test.ts
│   │   ├── work-dates.test.ts
│   │   ├── work-funders-licenses-links.test.ts
│   │   ├── work-titles.test.ts
│   │   └── works-cursor-walk.test.ts
│   └── index.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CITATION.cff
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
