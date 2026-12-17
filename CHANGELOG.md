# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Released versions are appended by semantic-release from Conventional Commits.

## [Unreleased]

### Security

- Bump vite to 7.3.8 (via lockfile refresh) to fix CVE-2026-140097 / GHSA-p4f5-76q4-ffq7 in the dev server (WYREAI-2194).

### Added

- Read-only MCP server for the Unitrends UniView cloud portal public API (WYREAI-512), with stdio and stateless streamable HTTP (Conduit gateway) transports.
- Twelve read-tier tools, one per operation in the published OpenAPI spec: customers, appliances, backups (with replication status), BackupIQ alerts, assets (optionally with last backup), Endpoint Backup assets, Spanning domains (users left out by default via `include[users]=false`; personal data only on opt-in) and domain users (v2 and v1), Entra ID domains, and the latest agent version.
- OAuth 2.0 client_credentials against `https://login.backup.net/connect/token` with HTTP Basic client authentication, and an in-memory bearer-token cache keyed by SHA-256 of the `[client_id, client_secret]` pair that refreshes 60 seconds before `expires_in` (capped at one hour), shares one in-flight request per credential that no single caller's cancellation can abort, and on an API 401 drops the token and retries once with a fresh one.
- Fixed hosts only: no base-URL input, origin and exact-path check on every API URL, `redirect: "manual"` with every 3xx refused on both hosts, and response bodies bounded at 4 MiB while streaming.
- Pagination passthrough: `page_number`/`page_size` forwarded (page_size capped at 1000), the vendor `Paging-*` headers returned as `paging`, and no automatic paging.
- Parameter validation before any request: enums, UUIDs, ISO 8601 date-times, non-negative safe-integer MB sizes, `page_number` capped at int32, the `include[...]` bracket params limited to documented keys and values, and a validated, percent-encoded `domain_id`.
- Vendor errors mapped to tool errors with HTTP status, hint, problem-details text, and the vendor request id (`traceId` or request-id headers, at most 128 plain characters), and `Retry-After` in seconds or HTTP-date form; OAuth token endpoint errors mapped with `error` and `error_description`.
- Redaction of the client secret, bearer tokens (exact match in both error and success output, plus JWT/JWE/Bearer/Basic shapes), and credential-named fields in all tool output and logs.
- Gateway mode that reads credentials only from `X-Unitrends-UniView-Client-ID` and `X-Unitrends-UniView-Client-Secret`, never from the environment; `X-Conduit-Tool-Tiers` narrowing where an empty header exposes zero tools; and S2S verification that refuses to start without a real `CONDUIT_S2S_SECRET`.
- Dockerfile (digest-pinned base, non-root, `npm ci --ignore-scripts`, gateway mode by default), CI, gitleaks, mcp-assert evals, release workflow, stdio smoke script, and destructive-tool lint.

### Fixed

- JWT/JWE redaction now runs in linear time. The previous `\beyJ...{8,}(?:\.[...]*){2,4}` pattern was quadratic on near-miss text such as `-eyJ-eyJ...` (a 250K-character string took ~17 s; 4M characters now take ~10 ms). It is replaced by a single-pass scanner that also redacts JWTs glued to preceding text or to each other.
- Bearer and `authorization: Basic` redaction now runs in linear time on every supported Node version. On Node 22 the `(?<=authorization["']?\s*[:=]\s*["']?)Basic` lookbehind re-scanned whitespace runs backwards from each position (64K characters of `" \t"` took ~2.4 s; 32M never finished). Both patterns are replaced by a literal-anchor search plus a forward scan that redacts exactly what the regexes did (checked against them by a differential fuzz test) and never touches the regex backtrack stack (32M-character inputs take ~0.1 s).
- Oversized list pages are redacted once and then measured, instead of being re-serialized and re-redacted at every step of the fitting search.
- When a single list item is larger than `UNITRENDS_UNIVIEW_MAX_RESPONSE_CHARS`, the response now carries the start of that item as text in `truncated_item` (with `paging` kept and a hint saying so) instead of an empty page.
- The HTTP transport answers 400 to a request target that does not parse as a URL (for example `//h:99999/`) instead of raising an unhandled promise rejection.

### Changed

- Release images are now signed with cosign keyless signing (Sigstore, GitHub OIDC), by digest. The release workflow pin moves to `WYRE-AI/reusable-workflows@4c8ca03`, and the caller grants `actions: read` where it was missing. See "Verifying the image" in the README.

