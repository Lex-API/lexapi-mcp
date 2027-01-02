# Changelog

All notable changes to `@lexapi/mcp`. Versions follow [semver](https://semver.org); while the package is 0.x, a minor bump can change behaviour.

## Unreleased

### Changed
- `lex_check_citation` looks an article up in the version of the act for `date` (default today) when a newer version exists. An article deleted or renumbered since is `found: false` with `foundAsPublished: true`, and an inserted one is found. It costs 1–5 credits more; at most 16 in all.
- A parameter that a tool does not have is an error. Before, it was dropped without a word, so `date_to` beside `filters` looked as if it had been applied.
- `lex_semantic_case_law` shows one result per case: the judgment, with its opinion or summary named in `sameCase`. `limit` counts cases.
- `lex_semantic_case_law` and `lex_semantic_legislation` send a similarity floor of 0.5 when `min_score` is not set (before: 0.7, set by the API). Questions in other languages than English got one or two results.
- A later page of an outline (`offset`) holds only the article list, so it shows many more articles per call.
- `lex_act_history` lists acts that only supplement the act in `supplementedBy`, and every correction notice under `corrigenda`.
- `lex_transposition`: `truncated` is true also when the page holds only a part of the measures.

### Added
- `withdrawal` (the notice that withdrew a proposal), `pendingAmendments` (amending acts with a date of effect still to come) and `changeMarkers` (which act each `▼M2` or `►C1` in a consolidated text stands for), and `changes` on the named consolidated versions (LexAPI API 4.2.0 or later).
- `lex_search`: `matched`, `matchedLanguage`, `matchedActNumber` and `matchedActName` say how a result was found.
- `annulment` (the judgments that declared an act void or invalid) on documents, metadata and search hits; `checkedAt` and `notifiedBeforeAct` in `lex_transposition` (LexAPI API 4.2.0 or later).
- A note when the part asked for with `include` is not in the text.
- `lex_semantic_case_law` returns the Court's own `ruling` instead of the model-written summary (LexAPI API 4.2.0 or later). A summary shown without one says that a model wrote it.
- `lex_resolve` and `lex_transposition` say when a CELEX number names no document (`exists: false`; LexAPI API 4.2.0 or later). `lex_resolve` gives no links then.

## 0.8.1 — 2027-01-02

### Fixed
- Judgments and orders come with their ruling: `operativePart`, ahead of the paragraphs, in `lex_get_document`, `lex_get_documents_batch` and `lex_get_document_by_url` (LexAPI API 3.4.0 or later). Before, the paragraphs ended at the costs and nothing said that the ruling was missing. It is in the outline too, and a cut never hides it. `include: ["operativePart"]` reads the ruling alone. A judgment or order without a separate ruling says so in `note`.
- `offset` is described as what it is: a number of items, not of characters.
- `lex_search` and `lex_recent_documents` leave out rows without any field.

## 0.8.0 — 2027-01-02

### Added
- `repeal` (which act repeals this one) and `corrigenda` (correction notices for the text) on documents and metadata, and `repeal` on `lex_semantic_legislation` hits (LexAPI API 4.1.0 or later). `lex_check_citation` and `lex_act_history` pass them on. An act can have `repeal` and `inForce: true`.

## 0.7.1 — 2026-12-28

### Fixed
- A `503` with the code `TIMEOUT` or `UPSTREAM_ERROR` is treated like the `504` and `502` with that code: same error text, same `reason` in the workflow tools, and a `TIMEOUT` is not retried automatically. The advice to narrow with `jurisdictions` is given only for `lex_counterparts`.
- The text of a `TIMEOUT` names the wait when the API sends `Retry-After`.
- `lex_export`: when counting the matching rows times out, the error says to narrow the filters and that the 1-credit admission is kept.

## 0.7.0 — 2026-12-23

### Added
- `wording` on `lex_get_document`, `lex_get_documents_batch` and `lex_get_document_by_url` (LexAPI API 3.5.0 or later): `"current"` returns an act in its version for today and says which one it is (`celexRequested`, `asOfVersion`). Use the text only when `asOfResolved` is `true`; otherwise `asOfReason` and `asOfCaveat` say why no current text is established. `inForce` says whether the act is in force today (`null`: not known). For a repealed act whose newest version is only a repeal notice, the version before it is returned, and `repealNotice` names the notice; such an act can still be in force in part (`inForce: true`). Corrigenda that no consolidated version includes are not looked up. Without `wording` nothing changes. Where it was not applied (an older API, or a document it is not offered for), the result carries `wordingNote`.
- `consolidationStatus` (`newer_version_exists`, `no_newer_version`, `unknown`) and the id of the newer version, and `repealNotice`, on documents, metadata and the rows of `lex_search` and `lex_recent_documents`. `lex_check_citation` and `lex_act_history` pass it on; they no longer say `"not_reported"` when the API gives a status. When a newer version exists, `lex_check_citation` says so next to the article it quotes.
- `lex_semantic_legislation` (LexAPI API 3.7.0 or later): hits carry `consolidationStatus`, the id of the newer version and `repealNotice`, as on documents; `lex_research` passes them on. `wording: "current"` returns each hit in the version of its act for today. A hit whose current text is not established has no text; `asOfReason` and `asOfCaveat` say why. Not together with `asOf`. An older API ignores the parameter; the result then carries `wordingNote`.
- Tools that take a CELEX number of an EU document accept numbers with slashes, such as `12012E/TXT` or `C/2026/06429` (LexAPI API 3.6.0 or later). The tools on the citation graph (`lex_cited_by`, `lex_cites`, `lex_citation_network`, `lex_citation_path`, `lex_related`, `lex_counterparts`) do not.

### Changed
- `lex_resolve`: an identifier that resolves to no document returns `celex: null` with the `reason`, no longer an error.

### Fixed
- `lex_get_document`, `lex_get_documents_batch`, `lex_get_document_by_url`: a document without text has `content: null` also with `articleId` or `include`. It was left out, and a note said that no article matched.
- `lex_check_citation`, `lex_act_history`: `exists` is `false` only when a number in a complete standard form (`32016R9999`) is not found. Any other number that is not found is `"unknown"`, with a note: cut short (`32016R679`, `C/2026/6429`, `21994A1223` without its `(01)`), in an old form (`61962J0026`), a decision since 2023 that can have four or five digits (`32024D9999`), or worked out from an ELI or a consolidated version.
- `lex_check_citation`, `lex_act_history`: a case number that is not found (`62012CJ0594`) is `"unknown"`, no longer `false`: EUR-Lex gives a judgment in joined cases the number of the first case only. The note says how to look the case up.
- `lex_check_citation`: when `lex_resolve` confirms a number and the read does not find it, `exists` is `"unknown"`, no longer `false`.
- `lex_check_citation`: a CELEX that is cut short (`32016R679`, `62010CJ468`, `C/2026/6429`) is resolved first (1 credit), and the document it stands for (`32016R0679`) is checked (LexAPI API 3.6.0 or later). When it fits none or more than one, `exists` is `"unknown"` and the reason says why. `basis.celex` says that the number was completed.
- `lex_check_citation`: when the API returns another number than the one given, without having looked it up, that document is not read: `exists` is `"unknown"`.
- `lex_check_citation`: a CELEX with a tag (`62025TJ0204_EXT`) is resolved (1 credit) instead of read without its tag, so a document that exists only with the tag is found (LexAPI API 3.6.0 or later).
- `lex_check_citation`, `lex_act_history`: when only the number without its tag was looked up and not found, `exists` is `"unknown"`, no longer `false`.
- `lex_check_citation`: a link or number with slashes (`12012E/TXT`) is looked up; it was reported as unreadable or unrecognised. So is the ELI of a treaty (`eli/treaty/tfeu_2016/oj`).
- `lex_check_citation`: when no CELEX number is found for an ELI, the note no longer says that the register has no such document: it can have one without a CELEX number.
- `lex_get_documents_batch`: a document that does not have the article asked for says so, as in `lex_get_document`. With an `include` that leaves the articles out, both name that as the reason. A note that the text was truncated stays beside it.

## 0.6.2 — 2026-12-11

### Fixed
- `lex_research`: when a search finds no hit with a score of at least `min_score`, the API returns its closest matches instead. These were merged into `results` like real matches. Each is now marked `belowMinScore: true` and listed after every hit that reached the floor; the search's entry in `sources` carries `hitsBelowMinScore`, and the result carries `minScore` and, when any result is below it, `belowMinScore` (count, the searches concerned and a note on how to treat them). The tool description says they are not matches.
- `lex_research`: hits are ranked by score within each group (at or above the floor, then below it), whatever order a search returned them in.
- `lex_research`: `min_score` is described with its default, 0.7.
- `lex_research`: a hit without a score is marked `belowMinScore`; a marked score is shown rounded down, so it never reads as reaching the floor; equal scores keep the order the searches were made in; when some searches did not run, the note no longer says that nothing relevant exists.

## 0.6.1 — 2026-11-22

### Added
- Hosted server: with `LEXAPI_MCP_OPENAI_CHALLENGE` set, `GET` / `HEAD /.well-known/openai-apps-challenge` returns that value as plain text (OpenAI domain verification); unset or empty, the path is not served.

### Changed
- The 32 read-only tools state `destructiveHint: false` (it was left unset), so every tool carries `readOnlyHint`, `destructiveHint` and `openWorldHint` as booleans.
- `lex_test_webhook` is marked destructive (it sends a request that cannot be recalled); the `secret` argument of `lex_create_webhook` says to leave it out unless the user supplied one.

## 0.6.0 — 2026-11-22

Four new tools (37 in all, 32 read-only); none removed or renamed. Released with LexAPI API 3.0.0, which lex-api.com serves from this date: nothing to change on the API side.

### Breaking: what to change when upgrading from 0.5.1
- `lex_get_document_version`: read `snapshotDate` instead of `asOf` in the result (same value; it is the date a snapshot was looked up for, not an in-force date).
- `lex_semantic_case_law.filters`: only `court`, `date_from`, `date_to`, `case_number`, `ecli`, `language`. Any other key is now a validation error (0.5.1 forwarded it): send `date_from` / `date_to`, not `dateFrom` / `dateTo`. `language` must be one of the 10 indexed lowercase codes (`en`, `fr`, `de`, `es`, `it`, `sl`, `el`, `nl`, `pt`, `pl`); 0.5.1 forwarded any value.
- `lex_semantic_legislation.filters`: only `language` (the same 10 codes). Remove every other key.
- `lex_update_webhook.searchCriteria`: same fields and types as on `lex_create_webhook`; an unknown key or a mistyped value is now refused instead of forwarded.
- `lex_national_semantic_case_law`: `hyde` is gone from the schema and the result. 0.5.1 forwarded it; the national index never rewrites queries and the API charged the flat 5 credits either way, so a call that still sends it is accepted, the value is not forwarded, and results and cost are the same.

### Behaviour changes: nothing to do
- A redirect from the API to another host is not followed (0.5.1 followed it and sent the API key); the call fails and names the host.
- A `500`/`502`/`503` with `Retry-After` is retried once after that wait when it is at most 10 s and fits in the call's deadline; otherwise the error names the wait.
- Error texts changed: a failed subscription payment (`403 PAYMENT_PAST_DUE`) and the snapshot 404s (`boundary_unknown`, `before_tracking`) have their own text; other 403 and 404 texts say what was charged; an error body without a code no longer repeats its message prefix; a wait of more than an hour reads "more than an hour"; the `semantics` text of the version tools is reworded. Do not match on error wording.
- Tool descriptions and the server instructions now tell the model, for today's law, to pass today's date as `asOf` on `lex_semantic_legislation` and to use only hits with `asOfResolved: true`; without asOf, acts no longer in force are marked inForce: false where their status is known; since-amended or repealed provisions are not marked. Agents that follow this pass `asOf` on more searches; each such call can cost up to 15 more credits (at most 3 live version fetches × 5). The instructions also name the three workflow tools, which cost the sum of the calls they make.

### Added
- **`lex_check_citation`** (read-only): whether a CELEX, EUR-Lex URL, ELI, ECLI or national id exists, its title and link, whether an article is in its text and whether the act is in force today; `"unknown"` means not checked, not absent.
  At most 11 credits: 1 to resolve a URL, ELI or ECLI, one read (1 / 4 / 5), a second read when the article is not matched; a national id costs 1, or nothing when LexAPI does not list its country.
- **`lex_act_history`** (read-only): the acts that amend, correct or repeal an EU act, with its status today; the list may be incomplete.
  Cost: 1 + the act's metadata (1 / 4 / 5) + the same per date read, up to 10 dates: at most 56.
- **`lex_research`** (read-only): one query as semantic searches over EU legislation, EU case law and chosen live countries, merged; `sources` reports each search.
  5 credits per search: 2 searches by default, at most 16 (80 credits); national searches also count against the national-law allowance; no search starts once credits or the rate limit run out.
- **`lex_legislation_as_of`** (read-only): the version of an EU act listed for a date and, optionally, one provision of it; a text only when `asOfResolved` is `true`; it does not say whether a provision applied on the date.
  1 credit, or 4 / 5 when a provision's text is fetched. Needs nothing from the user: the API serves it.
- **`lex_national_semantic_legislation`: `asOf`**: labels whether today's wording already applied on a date (Austria and Spain at present); it never returns earlier wording.
  No extra cost.
- Hosted server: signing in grants the `lex` scope, which covers every tool; API keys are not subject to scopes. A token limited to `lex:read` or `lex:webhooks`, refused in 0.5.1, is now accepted and offered only the tools of its scopes.
- Every API request carries an `X-LexAPI-Client` header (server version, `hosted` or `stdio`, the tool, and in stdio mode the MCP client's name); the `User-Agent` is unchanged.
- The API's in-force label (`inForce`, `notInForceReason`, `endOfValidity`, `entryIntoForce`) on the document and metadata tools and on `lex_semantic_legislation` hits, when the API sends it.
- `sourceUrl` (http or https only) on the EU document tools, `lex_get_national_document` and the semantic search hits.
- Snapshot fields: `lex_get_document_version` returns `kind`, `observedFrom`, `observedUntil` and, for a future date, `dateInFuture` and `warning`, and points to `lex_legislation_as_of` when the API names the in-force lookup; `lex_document_versions` returns `observedFrom`.

### Changed
- Webhook `searchCriteria` on create and update accept what the API accepts: any 4-digit `year` (number or string), `domain` in any case, and `null` for any field (0.5.1 refused a `year` given as a string, alone or in a list, a `year` outside 1950–2100, a lower-case `domain` and `null`; a list of number years was accepted then too).
- The citation tools and `lex_counterparts` accept national ids with letters outside ASCII and `:` or `+`; national ids and `lex_list_national_documents.q` typed with combining marks are sent composed (NFC).
- CELEX and date patterns and the upper bound of whole-number parameters are no longer published in the schema; the same values are accepted and refused as before.
- `lex_export` results on credit plans carry a `billing` line.
- Descriptions: every parameter is described; plan limits are read from `lex_info` (`maxPages`, `maxBatchSize`, `maxWebhooks`); what holds for every national tool is said once, in the server instructions; `asOfCaveat` and national partial-result notes are reworded; with `LEXAPI_MCP_READ_ONLY` the descriptions do not name the hidden tools.

## 0.5.1 — 2026-11-16

### Changed
- Every tool carries `annotations.title`. `lex_update_webhook` is annotated `destructiveHint: true` (it replaces the watch list and can remove search criteria).
- Tool descriptions, server instructions and error messages describe behaviour and results instead of instructing the model.
- `lex_counterparts`: the description and README say counterparts follow EU-act links recorded by the national source or notified to the Commission as measures.
- README: claude.ai menu path, privacy notice and support contact.

## 0.5.0 — 2026-11-16

Brings the citation-graph tools in line with LexAPI API 2.11.0 (transposition, counterparts, edge provenance and filters); **requires LexAPI API 2.11.0**. The coverage fields of API 2.12.0 / 2.13.0 are passed through unchanged.

### Added
- **`lex_transposition`** (5 credits, every plan): the measures the member states (and the United Kingdom) notified to the Commission for an EU act, grouped by country, from the Publications Office's Cellar records. The API's `note` — a notification is not a finding that the measure transposes the act, or transposes it completely — is always kept, and the tool description tells the model to say so. On BUSINESS, SCALE and ENTERPRISE, for live countries, the measures LexAPI holds carry `id` / `resolved` / `resolution` / `resolutionBasis`, and measures recorded by the national source itself are added (`provenance: "source"`); `termsRequired` is surfaced. `jurisdictions` and `resolvedOnly` are forwarded; the measures are bounded by `limit` (default 50, at most 200) / `offset` across countries and about 40,000 characters per result, with every country's `counts` and `source.cellar.attribution` kept; when the API truncated its answer, the result says so and where the full numbers are.
- **`lex_counterparts`** (20 credits, BUSINESS, SCALE and ENTERPRISE only): a national document's counterparts in the other live countries, through the EU acts it transposes or implements, ranked 1–3; an EU act as `id` lists its measures the same way. `jurisdictions` is forwarded; output is bounded to 25 EU acts and about 40,000 characters per call (`offset`) and `limit` counterparts per act (default 10, at most 50).
- **Edge filters** on `lex_cited_by`, `lex_cites`, `lex_citation_network`, `lex_citation_path` and `lex_related`: `citationType` now takes a list (and the new type `transposition`), plus `provenance`, `resolution` and `jurisdictions`. Lists are sent comma-separated; values are validated before the call.
- `language` (the language of the titles shown) on `lex_cited_by`, `lex_cites`, `lex_citation_network`, `lex_citation_path`, `lex_related`, `lex_transposition` and `lex_counterparts`.
- **`unresolved`** on `lex_cites` and `lex_citation_network` (national document ids): the references that could not be turned into an edge, the first 100 shown, with `unresolvedTruncated`.
- Citation results show each edge group's `provenance` and `resolution`, and a node's `jurisdiction` (national documents only) and `documentKind`; `lex_cited_by` / `lex_cites` keep `totalEdges` and `countsSource` (API 2.10.0), `lex_citation_network` keeps `paging.countsSource`. `lex_citation_stats` passes `byJurisdiction`, `byProvenance` and `transposition` through.
- `describeError`: a legacy-shape `400 INVALID_PARAMS` now shows `param` and `allowed`; `403 NATIONAL_TERMS_NOT_ACCEPTED` points at the one-time acceptance in the dashboard (`acceptUrl`); a `503 TIMEOUT` (counterparts) says it was refunded and to narrow with `jurisdictions`.
- `lex_national_semantic_case_law` / `lex_national_semantic_legislation` keep `partial` / `partialReason` (`SEARCH_INCOMPLETE`): the national index could not complete the search, so results may be incomplete; both descriptions say so.
- `describeError`: `422 NATIONAL_SEMANTIC_FILTER_UNREACHABLE` says the index cannot search that slice completely, that it is not a "no matches" answer, and to rephrase the query or change the filters (not retryable as is); a `503 NATIONAL_SEMANTIC_UNAVAILABLE` with `partialReason: "SEARCH_INCOMPLETE"` says it is not a "no matches" answer and gives the wait, or — without one — to try later or rephrase.
- `lex_resolve`'s description explains `resolvedVia` (incl. `eli-cellar`) and `verified` (passed through when the API sends them); it suggests checking the CELEX only for an unverified `eli` answer.

### Changed
- A `503` whose body says `TIMEOUT` (a server-side time budget ran out) is no longer retried automatically; other 503s are retried as before.
- A `503` with `partialReason: "SEARCH_INCOMPLETE"` is retried at most once, only after its wait (`Retry-After`, else the body's `retryAfter`; at most 10 s) and only when at least 15 s of the call's deadline is left after it; without a wait it is not retried. Other 503s are retried as before, and a 503 is never described as a rate limit.
- `lex_national_coverage`'s description mentions the `citationGraph` measurements it returns.

## 0.4.0 — not published (included in 0.5.0)

Adds national-law support (member-state legislation and case law alongside EUR-Lex; **requires LexAPI API 2.8.0**) and **Sign in with LexAPI** on the hosted server.

### National document shape (API 2.8.0)
- The national tools present the same fields for every country, read from the normalized contract and never from a source's raw keys (Austria's `gericht`, Germany's `aktenzeichen`, the Netherlands' `zaaknummer`, …): `documentKind` (`act` | `decision`) on listing rows, documents and semantic hits; on a decision, `lex_get_national_document` flattens `decision` into `court`, `chamber`, `caseNumbers` and `citedNorms` (`{ text, documentId }`) — also when the decision has no text; articles are `{ number, title, section, text, inForceFrom, inForceTo }` (a unit without text keeps `text: null`). The text's language facts (`textLanguages` when it differs from the document's language, `textLanguage`, `embeddedForeignText`) and a confirmed `repeal` are surfaced at the top level. Null-filled summary fields are compacted away, as before.
- `lex_national_semantic_case_law` hits take `documentKind`, `title`, `ecli` and `dateOfDocument` from each hit's `document` (LexAPI's own record), falling back to the index's metadata; `court` and `caseNumbers` come from the index. `lex_national_semantic_legislation` hits add `documentKind`, `documentType`, `valid_from` and `law_type`.

### Added
- **5 tools**: `lex_national_coverage` (which countries are live, and their legislation/case-law/semantic coverage, sources, licences and attribution — call this first), `lex_list_national_documents` (browse by title/type), `lex_get_national_document` (fetch one by id), `lex_national_semantic_case_law` and `lex_national_semantic_legislation` (separate tools, mirroring the `lex_semantic_case_law` / `lex_semantic_legislation` split — different filters and billing notes). Every tool but the coverage one states in its description that a country may be registered but not yet available to customers, and to call `lex_national_coverage` first.
- **National-law allowance**: `X-National-Limit` / `X-National-Remaining` / `X-National-Reset` response headers are surfaced as `allowance: { limit, remaining, resetsAt }` on every national tool's result (omitted for BUSINESS and higher, which have no separate limit). A `402 NATIONAL_ALLOWANCE_EXHAUSTED` gets its own actionable message in `describeError`, distinct from the credit-pool `CREDITS_EXHAUSTED` message: it's a separate monthly counter, a credit top-up does not help, and it resets at the start of next UTC month.
- `attribution` (the official source and its licence, e.g. RIS, gesetze-im-internet.de, Normattiva, Légifrance/Judilibre, the Rechtspraak open data) is kept on every national document and every semantic hit — never dropped by response shaping, since it's required legal attribution, not optional context.
- National legislation search has no `asOf` parameter (not supported for national law); national case-law search accepts `hyde` for schema compatibility with `lex_semantic_case_law` but it is always a no-op (the national index never rewrites, so it never costs the 15-credit premium).
- **`includeNational` on the citation-graph tools** (`lex_cited_by`, `lex_cites`, `lex_citation_network`, `lex_citation_path`, `lex_related`, `lex_citation_stats`): also returns/follows national neighbours of live countries (BUSINESS, SCALE and ENTERPRISE only — 403 below that). `celexNumber` and `lex_citation_path`'s `from`/`to` now also accept a national document id directly (e.g. `"AT-NOR-12345"`); `includeNational` is carried through response shaping. `lex_extract_citations` is unchanged (CELEX/EU-only).
- A national document its source withdrew (a takedown, a pseudonymisation fix) now answers `410 DOCUMENT_WITHDRAWN` — a dedicated `describeError` branch says it's gone for good (not retryable), to drop any cached copy, and not to try to identify who it was about. Covers both envelope shapes: the typed one (`lex_get_national_document`) and the legacy one (citation tools for a withdrawn national id). `lex_list_national_documents` gained `cursor` (pages past the first 1,000 rows that `page` reaches) and the response fields `totalExact`/`hasMore`/`nextCursor`; `q`'s minimum length is 3; its cost stays 3 credits flat.
- A licensing/permitted-use guardrail in `SERVER_INSTRUCTIONS`: consolidated national texts are not authentic; never re-identify anonymised/pseudonymised parties; never evaluate/compare/predict individual French judges (art. 33 loi n° 2019-222).
- **Sign in with LexAPI** on the hosted server (`https://mcp.lex-api.com/v1`). MCP clients that support MCP authorization (OAuth 2.1) can connect with your LexAPI account instead of a pasted API key: add the URL, sign in, approve the consent page. Calls are billed to your plan exactly as with an API key, and you can disconnect the app at any time from the LexAPI dashboard.
- OAuth Protected Resource Metadata (RFC 9728) at `https://mcp.lex-api.com/.well-known/oauth-protected-resource/v1`. An unauthenticated request gets `401` with `WWW-Authenticate: Bearer realm="lexapi", resource_metadata="…", scope="lex"`; a rejected or expired token gets `error="invalid_token"`, so clients refresh or re-authorize.
- A connection that is revoked while in use is answered with `401 invalid_token` where possible, or with a tool error asking to reconnect.
- `/health` reports whether sign-in is enabled.
### Changed
- `409 NATIONAL_SEMANTIC_NOT_ENABLED` and `503 NATIONAL_SEMANTIC_UNAVAILABLE` get their own `describeError` messages (point at the right country/tools, not the account); the 404 branch detects a national miss and stops pointing at `lex_resolve`/`lex_search`. `lex_national_semantic_legislation`'s `query` has a minimum length of 3 characters, matching case law. Both national semantic tools' `language` accepts the 24 official EU language codes rather than the 10 languages of the EU semantic index (a national index holds one language, and not all are in that list). `lex_get_national_document`'s cost note is "5 reserved, settles at 1" (a pool under 5 credits still 402s). `lex_list_national_documents`' `documentType` accepts up to 200 characters.
- `lex_get_national_document`'s outline reading hint points at `view "full"` + `offset` (that tool has no `articleId`/`include` parameter).
- README: how to connect from claude.ai / Claude Desktop (custom connector), Claude Code (`claude mcp add --transport http lexapi https://mcp.lex-api.com/v1`, then `/mcp` → *Authenticate*) and other MCP clients; the API-key option remains documented. The FREE-plan note now points to the pricing page instead of quoting an allowance.
- `server.json`: the remote's `Authorization` header is now optional (sign-in is discovered from the server's 401); version 0.4.0.
- Hosted server: a credential that cannot be a LexAPI API key (contains a `.` or is over 8192 characters) is answered `401` by the MCP server instead of being forwarded. No valid API key is affected.
- API keys (`Authorization: Bearer lex_…` or `x-api-key`) keep working on the hosted server exactly as before; when both headers are sent with sign-in enabled, `x-api-key` takes precedence.

## 0.3.0 — 2026-10-26

Brings the server in line with the current LexAPI API (API changelog up to the consolidated-text / `asOf` release).

### Added
- **`asOf` on `lex_semantic_legislation`** — the law as in force on a date. Hits carry `asOf`, `asOfResolved`, `asOfReason`, `asOfVersion`, `matchedVersion`; the response carries `asOf` / `asOfSummary`, plus an `asOfCaveat` when some hits could not be resolved to that date.
- **Consolidated-text labels** surfaced on legislation hits (`consolidated`, `consolidatedAsOf`, `baseCelex`, `consolidatedNote`, `baseAct`) and derived on documents fetched by a consolidated CELEX, with a `citing` note telling the model to cite the authentic act.
- 16 tools for endpoints the server did not cover: `lex_info`, `lex_resolve`, `lex_get_documents_batch`, `lex_document_versions`, `lex_get_document_version`, `lex_citation_path`, `lex_related`, `lex_citation_stats`, `lex_extract_citations`, `lex_export`, `lex_list_webhooks`, `lex_get_webhook`, `lex_create_webhook`, `lex_update_webhook`, `lex_delete_webhook`, `lex_test_webhook`.
- `lex_export` (API 2.3.0): `dateFrom` / `dateTo` (the API's document-date filter now works), `changedSince` (rows whose text changed) and `documentTypeCode` (type families); `documentType` is described as an exact, case-insensitive label match; `fetchedSince` / `changedSince` take a date or a date-time with a timezone, validated exactly as the API does (zone `Z`, `±HH:MM` or `±HHMM`; optional seconds; a 1–9 digit fraction; calendar-valid dates, also for `dateFrom` / `dateTo`). The result carries `truncatedBy` (`limit`, `max_rows` or `credits`) next to `truncated`. The cost is stated exactly: 1 credit per row returned, at least 1 per call — a 1-credit admission, a reservation up to `limit`, a refund of unreturned rows, and a 402 before anything is returned when the pool cannot cover the reservation.
- Webhook URLs are checked before the call: https, port 443/8443, no credentials, no single-label / internal / reserved hostnames, no private, loopback, link-local or other special-purpose IP literals (IPv4-mapped and NAT64 included) — the DNS-free half of the API's egress guard; the API remains authoritative.
- Missing parameters: `lex_get_document` `language`, `acceptLanguages`, `articleId`, `include`; `lex_get_document_by_url` `articleId`, `include`, `bypassCorpus`; `lex_get_metadata` `bypassCorpus`; `lex_search` `month`, `procedure`, `domain`, `subdomain`, `fresh`; `lex_recent_documents` `domain`, `subdomain`; `lex_citation_network` `citationType`, `limit`, `offset`; semantic tools `language`, `include`; `lex_semantic_case_law` `hyde` and typed `filters` (`court`, `date_from`, `date_to`, `case_number`, `ecli`).
- Server `instructions` (workflow, citing consolidated texts, `asOf` vs. version snapshots, credit awareness), tool `title`s, server `title` / `websiteUrl`.
- `LEXAPI_MCP_READ_ONLY` hides the webhook-changing tools; `LEXAPI_TIMEOUT_MS`.
- Hosted HTTP server also accepts `x-api-key`; answers `405` to GET/DELETE (stateless), `413` to oversized bodies (and closes the connection), `WWW-Authenticate` on `401`; validates `Origin` (MCP spec, DNS-rebinding defence): browser origins must be listed in `LEXAPI_MCP_ALLOWED_ORIGINS`, requests without `Origin` are allowed.
- Cancellation: an MCP `notifications/cancelled` (or a closed HTTP connection) aborts the upstream LexAPI request. Progress notifications every 10 s when the request carries a progress token (they do not raise the timeout: a server cannot tell whether the client resets its timeout on progress).
- `asOfCaveat` groups unresolved hits by reason: `notInForce` (that is the answer), `retryable`, `needsCredits`, `unavailable`, each with guidance.
- Long items (a giant annex, a `fullText` without blank lines) are split into parts that `offset` pages through; the outline's article list is bounded by `maxChars` and paged with `offset`; the outline hint only suggests parts the document has.
- Tests (vitest: unit, in-memory MCP, Streamable HTTP and stdio end-to-end against a mock API), ESLint, CI, `scripts/smoke-stdio.mjs`.

### Changed
- **Responses are compact and bounded.** Tool output is unindented JSON without the `subscription` / `usage` envelopes, legacy duplicate fields, opaque upstream metadata or snapshot-scoped ids. `lex_get_document` (and by-URL / batch / version snapshots) return the full body only when it fits `maxChars` (default 40,000 characters) — otherwise an outline with article ids, and `articleId` / `include` / `offset` to read on. v0.2 returned the whole document (hundreds of KB for large acts), which most clients truncate.
- `textAvailability` is passed through verbatim whenever text is missing (reason, languages, consolidated pointers); language fallback (`languageRequested`, `languageFallback`) and `titleLanguage` are kept.
- **Errors are actionable**: 402 states the credits needed, available and the reset date; 429 the wait; 401/403/404/5xx what to do. Both the typed and the legacy error envelopes are parsed.
- 429s from the legacy daily quota and monthly semantic quota (no `Retry-After`) say "exhausted until `usage.resetsAt` — do not retry", instead of "wait a minute".
- A top-level string `code` on a legacy-shape error body is now the error code, ahead of the legacy `error` text. A 429 with `code: "QUOTA_EXHAUSTED"` is never retried (even with a short `Retry-After`), carries no retry-after, exposes `resetsAt` (the body's `resetsAt`, else `usage.resetsAt`) and says "exhausted until <resetsAt> — do not retry, tell the user". Servers without the `code` are still recognised by the old shape check.
- `lex_export` no longer presents a partial export as the result: a stream without its `_done` trailer, a `_done` with `complete: false`, or a line whose only key is `_error` returns an error naming the rows received; an `_error` line is never returned as a row.
- One 55 s deadline per tool call (under the 60 s default of MCP clients), shared by all attempts, backoff and 429 waits; `LEXAPI_TIMEOUT_MS` raises it.
- The API key is validated at startup (no whitespace / control characters); network errors never echo runtime text (undici can quote header values).
- Retries: a 429 is retried once only when `Retry-After` ≤ 10 s (v0.2 slept on any Retry-After, twice); 500/502/503 and network errors once; 504 never (it already spent a 90 s upstream budget); webhook create/test/delete never. Every call has one deadline (55 s default; v0.2 had no timeout).
- Inputs are validated by the MCP SDK (zod) before any API call.
- CELEX inputs accept consolidated (`02016R0679-20180524`) and corrigendum (`32013R0952R(04)`) forms, lower case and a `CELEX:` prefix — v0.2's pattern rejected the first two.
- Enums synced with the API: document type `staff-working-document` added and `opinion-act` removed (the API ignores it); citation type `corrigendum`; author `civil-service-tribunal`; semantic `language` limited to the indexed languages.
- Defaults lowered to cut credit and token use: `lex_recent_documents` `limit` 20 (was 50, i.e. 15 credits when filtered), citation `limit` 50 (was 100).
- Tool descriptions rewritten: costs per call, when to use which tool, FREE plans can use semantic search (credit plans), legislation `filters` honour only `language`.
- `@modelcontextprotocol/sdk` ^1.0.0 → ^1.32.2 (protocol 2025-11-25), high-level `McpServer` API; `zod` added; dependency overrides removed (`npm audit`: 0 vulnerabilities).
- `User-Agent: lexapi-mcp/<version>` on every request.

### Breaking
- Tool output shape changed (compact; large documents outlined). Prompts that relied on v0.2's raw API JSON (e.g. `document.content.fullText` always present) need `include: ["fullText"]`.
- Inputs are validated before any call; v0.2 forwarded anything. Newly rejected:
  - `documentType: "opinion-act"` (it never filtered anything);
  - `lex_semantic_case_law.query` shorter than 3 characters (the semantic index rejects it; the API answered 502);
  - semantic `language` outside the 10 indexed languages (`en, fr, de, es, it, sl, el, nl, pt, pl`); document/search `language` outside the 24 EU codes;
  - `lex_search.maxPages` above 100 (the highest plan cap); `year` outside 1950–2100; `month` outside 1–12;
  - malformed CELEX numbers, dates not in `YYYY-MM-DD`, unknown webhook `searchCriteria` keys.
- Smaller defaults: `lex_recent_documents` `limit` 20 (was 50), citation `limit` 50 (was 100).
- `LEXAPI_MCP_READ_ONLY` also hides `lex_extract_citations`.
- One 55 s deadline per tool call (v0.2: no timeout at all) unless `LEXAPI_TIMEOUT_MS` is set.
- Hosted HTTP: browser requests with an `Origin` not listed in `LEXAPI_MCP_ALLOWED_ORIGINS` get 403; a malformed key (whitespace inside the value) gets 401 `malformed_api_key`; an oversized body is drained (up to 16 MB / 5 s) and answered 413, then the connection closes.
- Webhook `url` values that are not public https URLs are rejected at validation.
- Tool names are unchanged.

## 0.2.0
- Hosted Streamable HTTP transport (`/v1`, Bearer auth) for mcp.lex-api.com; `server.json` advertises it.

## 0.1.x
- Initial ten tools over stdio; registry metadata; README fixes.
