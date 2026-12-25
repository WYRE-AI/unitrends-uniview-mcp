# Unitrends UniView MCP Server

A read-only [Model Context Protocol](https://modelcontextprotocol.io) server for the **Unitrends UniView** cloud portal public API (Kaseya). One UniView API credential gives an MSP a cross-customer view of backup jobs and replication, BackupIQ alerts, appliance health and storage, protected assets, Endpoint Backup devices, and Spanning SaaS backup tenants.

This is a different product from the on-prem Unitrends appliance API (the `unitrends-mcp` server, which talks to each appliance with a base URL and username/password). UniView is the multi-tenant portal at `backup.net`.

Every tool is a `GET` against the fixed host `https://public-api.backup.net`. The published API has no write operations, and nothing here can change, restore, or delete anything.

## Tools

| # | Tool | Endpoint |
| --- | --- | --- |
| 1 | `unitrends_uniview_customers_list` | `GET /v1/customers` |
| 2 | `unitrends_uniview_appliances_list` | `GET /v1/appliances` (online state, version, storage size/free in MB, Helix status) |
| 3 | `unitrends_uniview_backups_list` | `GET /v1/backups` (status `Successful/Warning/Failed/InProgress/Unknown`, replication status) |
| 4 | `unitrends_uniview_backupiq_alerts_list` | `GET /v1/backupiq/alerts` (`type` is required by UniView) |
| 5 | `unitrends_uniview_assets_list` | `GET /v1/assets` (`include: {"backups": "last", "links": "all"}`) |
| 6 | `unitrends_uniview_epb_assets_list` | `GET /api/epb/v1/assets` (Endpoint Backup) |
| 7 | `unitrends_uniview_spanning_domains_list` | `GET /v2/spanning/domains` (users left out by default; **personal data** with `include: {"users": "true"}`) |
| 8 | `unitrends_uniview_spanning_domain_users_list` | `GET /v2/spanning/domains/{domain_id}/users` (**personal data**) |
| 9 | `unitrends_uniview_spanning_domains_list_v1` | `GET /v1/spanning/domains` (older shape; prefer #7; users left out by default; **personal data** with `include: {"users": "true"}`) |
| 10 | `unitrends_uniview_spanning_domain_users_list_v1` | `GET /v1/spanning/domains/{domain_id}/users` (**personal data**; prefer #8) |
| 11 | `unitrends_uniview_entra_domains_list` | `GET /v1/entra/domains` |
| 12 | `unitrends_uniview_agent_latest_get` | `GET /v1/agents/latest` |

The whole catalog is one table in [`src/tools/catalog.ts`](src/tools/catalog.ts), written against the [published OpenAPI spec](https://apidoc-public-api.backup.net/swagger/public_api-v1/swagger.json).

**Output.** Every tool returns `{"data": <vendor body>, "paging": {...}}`. `data` is the vendor JSON unchanged (a bare array for list endpoints). `paging` carries the vendor's `Paging-Page-Number`, `Paging-Page-Size`, `Paging-Total-Records`, and `Paging-Total-Pages` response headers as `page_number`, `page_size`, `total_records`, `total_pages`, and is left out when the vendor sends none.

**Pagination.** List tools take the vendor's `page_number` (default 1) and `page_size` (default 50) and pass them through. The server never pages automatically. The spec allows `page_size` up to int32 and documents no lower maximum, so the server caps it at 1000.

**Large pages.** When a page is larger than `UNITRENDS_UNIVIEW_MAX_RESPONSE_CHARS`, items are dropped from the end of `data` until it fits; `paging` is kept, and the response adds `truncated: true`, `returned_items`, `total_items_in_page`, and a `truncation_hint`. Repeat the request with a smaller `page_size` to see the dropped items. If the first item alone exceeds the cap, `data` is empty and `truncated_item` holds the start of that item's JSON text (cut, not parseable), with `paging` still kept.

**Parameters.** Enums (`status`, `replication_status`, `helix_status`, `severity`, `type`, `is_muted`, `order_by`, `order_direction`) are checked before any request, as are UUIDs (`customer_id`, `asset_key`, `key`, `id` on customers) and ISO 8601 date-times (`start_time_*`, `complete_time_*`). `include` is sent in the vendor's bracket form (`include[backups]=last`) with only the documented keys and values. The Spanning domain lists always send `include[users]=false` unless the caller sets `include: {"users": "true"}`: UniView otherwise embeds every user's email in every domain, which is personal data and can exceed the response caps. Integers must be safe integers; `page_number` is capped at the spec's int32 maximum. `domain_id` is validated (no `.`, `..`, `/`, `\`, encoded separators, or control characters) and percent-encoded. Arguments a tool does not declare are dropped, so no base URL or host can be passed in.

**Errors.** Vendor errors come back as tool errors (`isError: true`) with the HTTP status, a hint, the problem-details `title`/`detail`, and the vendor request id (`traceId` from the body, else the `x-request-id`/`request-id`/`x-correlation-id` header, and only if it is at most 128 plain characters) as `request_id`. A 429 includes `Retry-After` in either the seconds or the HTTP-date form. Redirects (any 3xx) from either host are refused and never followed.

## Authentication

UniView uses OAuth 2.0 `client_credentials`. Create a credential in **UniView Portal > settings icon > API Access > + New**; it gives a Client ID and a Client Secret, and the secret is shown only once. It can be revoked on the same page.

> One credential reads the **whole UniView tenant** that issued it: every customer, appliance, asset, backup, and alert. UniView documents no way to limit a credential by customer or scope, so treat the secret like a tenant-wide read key.

For each tool call the server:

1. Gets a bearer token: `POST https://login.backup.net/connect/token` with `Authorization: Basic base64(client_id:client_secret)`, `Content-Type: application/x-www-form-urlencoded`, body `grant_type=client_credentials`. Each part is form-encoded before base64 (RFC 6749 section 2.3.1), which changes nothing for the usual alphanumeric IDs and secrets.
2. Calls the API with `Authorization: Bearer <token>`, `Accept: application/json`, and `User-Agent: unitrends-uniview-mcp/<version>`.

Tokens are cached in memory per SHA-256 of the `[client_id, client_secret]` pair until 60 seconds before `expires_in`, capped at one hour (the lifetime is not documented, so the server follows the token response). A token response without `expires_in` is not cached. Concurrent calls with the same credential share one token request, and one caller cancelling does not cancel it for the others. When the API answers 401, the cached token is dropped and the call is retried once with a fresh token; only a second 401 is reported. The client secret and tokens are never logged; both are redacted from tool output and logs.

| Mode | Where the credential comes from |
| --- | --- |
| stdio | `UNITRENDS_UNIVIEW_CLIENT_ID` and `UNITRENDS_UNIVIEW_CLIENT_SECRET` |
| HTTP, `AUTH_MODE=env` | The same two variables (startup refuses a missing or malformed value) |
| HTTP, `AUTH_MODE=gateway` (container default) | The `X-Unitrends-UniView-Client-ID` and `X-Unitrends-UniView-Client-Secret` headers on each request, **only**. A request missing either gets HTTP 401. The environment is never read, and the process stays locked to gateway mode once started. |

## Tool tiers

All tools are tier `read`, and `read` is the default (`UNITRENDS_UNIVIEW_TOOL_TIERS=read`). Conduit's `X-Conduit-Tool-Tiers` header can only narrow the set, and a present-but-empty (or non-`read`) header exposes zero tools.

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `UNITRENDS_UNIVIEW_CLIENT_ID` | | API client ID (stdio and `AUTH_MODE=env` only) |
| `UNITRENDS_UNIVIEW_CLIENT_SECRET` | | API client secret (stdio and `AUTH_MODE=env` only) |
| `UNITRENDS_UNIVIEW_TOOL_TIERS` | `read` | Tool tiers to expose; `read` is the only tier |
| `MCP_TRANSPORT` | `stdio` | `stdio` or `http` (the image sets `http`) |
| `AUTH_MODE` | `env` | `env` or `gateway` (the image sets `gateway`) |
| `MCP_HTTP_HOST` | `127.0.0.1` | Bind address (the image sets `0.0.0.0`) |
| `MCP_HTTP_PORT` | `8080` | HTTP port |
| `CONDUIT_S2S_SECRET` | | Required for HTTP. At least 32 characters, not a placeholder; generate with `openssl rand -hex 32` |
| `MCP_ALLOWED_HOSTS` | | Optional Host-header allowlist for `/mcp` |
| `MCP_ALLOW_INSECURE_DEV` | | `1` starts HTTP without `CONDUIT_S2S_SECRET`, bound to 127.0.0.1 (local development only) |
| `UNITRENDS_UNIVIEW_REQUEST_TIMEOUT_MS` | `30000` | Per-request timeout (max 120000) |
| `UNITRENDS_UNIVIEW_MAX_RESPONSE_CHARS` | `60000` | Tool output cap |
| `UNITRENDS_UNIVIEW_MAX_UPSTREAM_BYTES` | `4194304` | Upstream body cap, enforced while streaming |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |

See [`.env.example`](.env.example).

## HTTP transport security

- Startup refuses an empty, short, placeholder, or repeated-pattern `CONDUIT_S2S_SECRET`.
- `/mcp` requires a valid `X-Gateway-S2S` HMAC header (5-minute skew) and accepts only `POST`; bodies over 1 MiB get 413.
- Each request gets a fresh stateless MCP server, and the tool call runs inside that request's credential scope (`AsyncLocalStorage`), so concurrent tenants never share credentials or tokens.
- `/health` is unauthenticated and reveals nothing but liveness and mode.

## Development

```bash
npm ci --ignore-scripts
npm run build
npm test               # vitest, no network
npm run lint
npm run lint:destructive
npm run typecheck
npm run smoke          # spawns dist/index.js over stdio; no network
```

Run locally over stdio with a real credential:

```bash
UNITRENDS_UNIVIEW_CLIENT_ID=... UNITRENDS_UNIVIEW_CLIENT_SECRET=... node dist/index.js
```

## Open questions

- **Region.** The spec lists one server, `https://public-api.backup.net`. Whether non-US UniView tenants use a different host is not documented; confirm with the first tenant at onboarding.
- **`include` wire form.** `include[backups]=last` is sent percent-encoded (`include%5Bbackups%5D=last`), which ASP.NET Core model binding normally decodes; not yet confirmed against the live API.
- **Rate limits** are not documented. A 429 is reported with `Retry-After` when sent.
- **Token lifetime** is not documented; the cache follows `expires_in`.

## Verifying the image

Release images on `ghcr.io/wyre-ai/unitrends-uniview-mcp` are signed with
[cosign](https://docs.sigstore.dev/cosign/overview/) keyless signing (Sigstore,
GitHub OIDC) by the shared
[release workflow](https://github.com/WYRE-AI/reusable-workflows#verifying-the-image).
Releases published before signing was turned on are not signed.

**cosign v3 or later is required.** Images are signed with cosign v3, which uses
the new Sigstore bundle format; cosign v2 does not find the signature.

Resolve the tag to a digest, then verify the digest:

```bash
IMAGE=ghcr.io/wyre-ai/unitrends-uniview-mcp
DIGEST=$(docker buildx imagetools inspect "$IMAGE:latest" --format '{{json .Manifest.Digest}}' | tr -d '"')

cosign verify "$IMAGE@$DIGEST" \
  --certificate-identity-regexp '^https://github\.com/WYRE-AI/reusable-workflows/\.github/workflows/mcp-server-release\.yml@.+$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-github-workflow-repository WYRE-AI/unitrends-uniview-mcp \
  --certificate-github-workflow-ref refs/heads/main \
  --certificate-github-workflow-trigger push
```

Deploy by the `@sha256:...` digest, not a tag. Each release's workflow summary
prints the digest and this command with the values filled in.

## License

Apache-2.0
