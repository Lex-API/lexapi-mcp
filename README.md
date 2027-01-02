# LexAPI MCP

[Model Context Protocol](https://modelcontextprotocol.io) server for [LexAPI](https://lex-api.com/?ref=npm-mcp) — EU and national law for AI assistants: EUR-Lex legislation parsed to article level, CJEU case law, member-state legislation and case law (in the countries that are live), the typed citation graph, and semantic search (including **the version of an act listed for a date**). Works with Claude, Cursor, VS Code and any other MCP client.

Ask your assistant *"what does Article 17 GDPR require?"*, *"which acts amended REACH?"* or *"what were the own-funds requirements for banks in June 2019?"* — the model calls LexAPI and answers from the source text, with CELEX citations.

You need a LexAPI account. With the hosted server you **sign in with LexAPI** from your MCP client; with the npm package, use an API key from [lex-api.com/dashboard](https://lex-api.com/dashboard?ref=npm-mcp). There is a FREE plan, no card required; see [lex-api.com/pricing](https://lex-api.com/pricing?ref=npm-mcp).

## Connect to the hosted server (sign in with LexAPI)

The server is hosted at **`https://mcp.lex-api.com/v1`** (Streamable HTTP). Add that URL to your client and sign in with your LexAPI account when it asks. Calls are billed to your plan like your own API key; you can disconnect at any time under *Dashboard → Connected apps*.

### claude.ai and Claude Desktop

*Customize → Connectors → Add custom connector*, name it `LexAPI`, URL `https://mcp.lex-api.com/v1`, then *Connect* and sign in. Connectors added on claude.ai are also available in Claude Desktop (same account).

### Claude Code

```bash
claude mcp add --transport http lexapi https://mcp.lex-api.com/v1
```

Then run `/mcp` in Claude Code and choose *Authenticate* for `lexapi`; your browser opens the LexAPI sign-in.

### Other MCP clients

Any client that supports MCP authorization (OAuth 2.1) connects the same way: point it at `https://mcp.lex-api.com/v1`.

### Scopes

Signing in to the hosted server grants the `lex` scope, which covers every tool. API keys are not subject to scopes.

### With an API key instead

Clients without OAuth support send a key from the dashboard as `Authorization: Bearer lex_...`:

```bash
claude mcp add --transport http lexapi https://mcp.lex-api.com/v1 --header "Authorization: Bearer lex_..."
```

## Run it locally (npm, API key)

### Claude Desktop (local)

Add to `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "lexapi": {
      "command": "npx",
      "args": ["-y", "@lexapi/mcp"],
      "env": { "LEXAPI_API_KEY": "lex_..." }
    }
  }
}
```

Restart Claude Desktop.

### Claude Code (local)

```bash
claude mcp add lexapi --env LEXAPI_API_KEY=lex_... -- npx -y @lexapi/mcp
```

### Cursor, VS Code and other stdio clients

Run `npx -y @lexapi/mcp` with `LEXAPI_API_KEY` in the environment (Cursor: `~/.cursor/mcp.json`; VS Code: `.vscode/mcp.json`; same `command` / `args` / `env` shape as above).

The npm package needs Node.js 20 or newer.

## Tools

Every call is billed from your LexAPI credit pool like the REST endpoint it wraps; each tool's description states its cost.

Five tools write (`lex_extract_citations`, which adds to LexAPI's shared citation graph, and the webhook create / update / delete / test tools); `LEXAPI_MCP_READ_ONLY=true` hides them on the local server. The hosted server has no read-only switch for its users.

| Tool | What it does | Credits |
|---|---|---|
| `lex_check_citation` | Look a citation up: whether the document exists, its title and link, an article, and whether the act is in force today. | 0–6 (+ a second read, 1–5, when an article is not matched, and 1–5 for the version of an amended act; at most 16) |
| `lex_act_history` | The acts that amend, correct or repeal an EU act, with its in-force status today. | 2–6 (+ 1–5 per date read, up to 10 dates) |
| `lex_research` | One query over EU legislation, EU case law and the national law of chosen live countries. | 5 per search: 10 by default, at most 80 |
| `lex_semantic_legislation` | Find legislation articles by meaning; `wording: "current"` gives each hit the version for today, `asOf` the version listed for a date. | 5 (+ up to 5 per version fetch with `wording` or `asOf`) |
| `lex_semantic_case_law` | Find judgments, orders and AG opinions by meaning. | 5 (15 with `hyde`) |
| `lex_search` | Structured EUR-Lex search: text, dates, type, author, procedure, collection. | 3 per page |
| `lex_recent_documents` | What was published in the last N days. | 3 per 10 results (default 20 → 6); unfiltered usually 3 |
| `lex_resolve` | URL / ELI / ECLI → CELEX, or `null` with the reason. | 1 |
| `lex_get_document` | A document by CELEX: an outline for large acts, then an article or selected parts. | 1 corpus · 4 Cellar · 5 live |
| `lex_get_documents_batch` | Up to 50 documents at once (plan-capped). | per document, as above |
| `lex_get_metadata` | Metadata only. | 1 · 4 · 5 |
| `lex_get_document_by_url` | A document from a pasted EUR-Lex URL. | 1 · 4 · 5 |
| `lex_legislation_as_of` | The version of an EU act listed for a date and, optionally, one article, annex or recital of it. | 1 (4 · 5 when the text is fetched) |
| `lex_document_versions` | LexAPI's observed version history of a document: fetch snapshots, not the law in force on a date. | 1 |
| `lex_get_document_version` | One observed snapshot, by version number or the one held at the end of a date. | 1 |
| `lex_cited_by` · `lex_cites` | Inbound / outbound citations, with each edge's type and provenance. | 1 |
| `lex_citation_network` | Both directions in one call. | 20 |
| `lex_citation_path` | Shortest citation chain between two documents. | 20 |
| `lex_related` | Documents citing the same acts. | 20 |
| `lex_citation_stats` | Citation graph totals and most-cited documents. | 20 |
| `lex_extract_citations` | Add a document's outbound citations to the graph. | 5 (1 if already done) |
| `lex_transposition` | Measures member states notified to the Commission for an EU act, by country. | 5 |
| `lex_counterparts` | A national act's counterparts in other live countries (BUSINESS+). | 20 |
| `lex_export` | Corpus rows by type, author, collection, language or date (BUSINESS+). | 1 per row, at least 1 per call |
| `lex_national_coverage` | Which countries' national law is live, with sources and licences. | free |
| `lex_list_national_documents` | Browse a country's national legislation and case law. | 3 |
| `lex_get_national_document` | A national document by id. | 1 |
| `lex_national_semantic_case_law` · `lex_national_semantic_legislation` | Semantic search over one country's case law / legislation. On legislation, `asOf` labels whether today's wording already applied on a date; it never returns earlier wording. | 5 |
| `lex_info` | Your plan, credit balance and limits. | free |
| `lex_list_webhooks` · `lex_get_webhook` | Your webhooks and their deliveries. | free |
| `lex_create_webhook` · `lex_update_webhook` · `lex_delete_webhook` · `lex_test_webhook` | Webhooks for new documents and changes to watched acts (paid plans). | free |

The first three tools are made of the calls the others make: a value the API did not return is reported as `unknown`, and a part that could not be fetched is named with the reason. `exists` is `false` only when no document has the number; a case number that is not found is `unknown`, because EUR-Lex gives a judgment in joined cases the number of the first case only. Two values are computed by the tools from what the API returned: `onDate.status` (a date compared with the returned dates) and `celexYear` (the year in a CELEX number). The citation-graph tools accept national document ids and an `includeNational` option (BUSINESS+). Every national result carries `attribution` (the official source and its licence); LexAPI's Terms require it to be kept with republished content. Consolidated texts are labelled as not authentic; cite the act as published in the Official Journal.

On `lex_semantic_legislation`, for today's version pass `wording: "current"` and use only hits with `asOfResolved: true`; an unresolved hit has no text, and `asOfReason` says why. Then check `inForce`: a repealed act resolves too, to its last wording. Without `wording`, hits carry the indexed text: `consolidationStatus` says whether a newer consolidated version of the act exists (`unknown` or absent: not established), and `inForce: false` marks acts not in force today, where known.

`lex_get_document` returns an act's own CELEX as first published; `consolidationStatus` says whether a newer consolidated version exists. `no_newer_version` does not mean that the act was never amended: an amendment may not be consolidated yet (`wording: "current"` checks that). With `wording: "current"` it returns the act in its version for today; use the text only when `asOfResolved` is `true`, and check `inForce`: a repealed act resolves to its last wording, and `repealNotice` names the notice when its newest version is only that. An act with a `repealNotice` can still be in force in part (`inForce: true`).

`lex_legislation_as_of` with `{ "document": "32016R0679", "asOf": "2019-06-01", "provision": "art_17" }` returns the version listed for 1 June 2019 (`02016R0679-20160504`) and Article 17 in it.
The version and text are established only when `asOfResolved` is `true`; otherwise `asOfReason` says why and no text is returned.

## Configuration

| Env var | Default | Purpose |
|---|---|---|
| `LEXAPI_API_KEY` | *(required)* | Your API key from [lex-api.com/dashboard](https://lex-api.com/dashboard?ref=npm-mcp). |
| `LEXAPI_BASE_URL` | `https://lex-api.com/api/v1` | API base URL. |
| `LEXAPI_MCP_READ_ONLY` | off | `true` hides every tool that is not read-only (webhook writes, `lex_extract_citations`). |
| `LEXAPI_TIMEOUT_MS` | `55000` | Deadline per tool call, retries included. Raise it only together with your MCP client's tool timeout. |

`npm run start:http` (or the `Dockerfile`) runs the Streamable HTTP transport (`POST /v1`, `GET /health`, `PORT` default 3000). With `LEXAPI_MCP_OPENAI_CHALLENGE` set, it also serves that value as plain text at `/.well-known/openai-apps-challenge` (OpenAI domain verification); unset, the path is not served. A self-hosted copy accepts API keys only; sign in with LexAPI is a feature of the hosted server.

Error messages state what to do (a 402 gives the credits needed and the reset date, a 429 how long to wait). Full API reference: [lex-api.com/docs](https://lex-api.com/docs?ref=npm-mcp).

## Privacy and support

- With each API request the server sends an `X-LexAPI-Client` header naming itself and its version, how it runs (`hosted` or `stdio`), the tool being called and, in stdio mode, the MCP client's name and version.
- The server sends credentials only to the configured API origin (`LEXAPI_BASE_URL`) and does not follow redirects to other hosts. A redirect from the API is followed only on that same origin (scheme, host and port; a different port is a different origin, also when `LEXAPI_BASE_URL` names a non-default port), or from `http` to `https` on the same host when both use their default port.
- Privacy notice: [lex-api.com/privacy](https://lex-api.com/privacy?ref=npm-mcp)
- Support: [support@lex-api.com](mailto:support@lex-api.com) · [lex-api.com/support](https://lex-api.com/support?ref=npm-mcp)

## Training data

Using LexAPI content to train, fine-tune or evaluate models needs a separate licence ([Terms §6](https://lex-api.com/terms?ref=npm-mcp#acceptable-use)). [Arieta Data](https://data.arietalabs.com/?ref=npm-mcp), a sister product from Arieta Labs, licenses datasets drawn from the same corpus for training, retrieval and evaluation.

## Development

```bash
npm install
npm test            # build + tests (mocked API, no network)
npm run typecheck && npm run lint
```

`tests/fixtures/operation-weights.json` holds the API's credit weights, which a test compares with the costs in the tool descriptions and this README. The maintainers refresh it when a weight changes in the API.

## License

MIT
