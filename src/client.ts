/**
 * The only path to the UniView public API. Both hosts are compile-time
 * constants (never tenant-supplied), so there is no base-URL, host-allowlist,
 * or DNS-pinning layer; what remains is the request contract:
 * - GET only, fixed headers, redirect: "manual" and every 3xx is an error;
 * - the URL is built from an already-encoded path and checked to stay on
 *   https://public-api.backup.net at exactly that path;
 * - response bodies are bounded while streaming;
 * - vendor errors keep HTTP status, detail, and the vendor request id;
 * - list pages come back with the vendor's Paging-* headers as `paging`.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { validateCredentials } from './auth.js';
import { CLIENT_ID_ENV, CLIENT_SECRET_ENV, isGatewayMode, maxUpstreamBytes } from './config.js';
import { redactText } from './redact.js';
import { getAccessToken, invalidateAccessToken } from './token.js';
import { ArgumentError, CredentialError, UniviewApiError, type UniviewCredentials } from './types.js';
import { fetchNoRedirect, parseJson, readBoundedText, USER_AGENT } from './upstream.js';

export { runWithAbortSignal } from './upstream.js';

export const API_BASE = 'https://public-api.backup.net';

/** Gateway-mode request headers (Node lowercases incoming names). */
export const CLIENT_ID_HEADER = 'x-unitrends-uniview-client-id';
export const CLIENT_SECRET_HEADER = 'x-unitrends-uniview-client-secret';

const credentialStore = new AsyncLocalStorage<UniviewCredentials>();

/** Runs fn with per-request credentials (gateway mode: from the X-Unitrends-UniView-* headers). */
export function runWithCredentials<T>(creds: UniviewCredentials, fn: () => T): T {
  return credentialStore.run(creds, fn);
}

/** The per-request (gateway) secret in scope, if any. Used by the logger to redact it exactly. */
export function scopedClientSecret(): string | undefined {
  return credentialStore.getStore()?.clientSecret.trim() || undefined;
}

/** Per-request credentials if in scope; otherwise the env vars, except in gateway mode, which never reads env. */
export function resolveCredentials(): UniviewCredentials {
  const scoped = credentialStore.getStore();
  if (scoped) return scoped;
  if (isGatewayMode()) {
    throw new CredentialError('No UniView credentials on this request. Gateway mode requires the X-Unitrends-UniView-Client-ID and X-Unitrends-UniView-Client-Secret headers.');
  }
  const clientId = process.env[CLIENT_ID_ENV]?.trim();
  const clientSecret = process.env[CLIENT_SECRET_ENV]?.trim();
  if (!clientId) throw new CredentialError(`No UniView client ID configured. Set ${CLIENT_ID_ENV}.`);
  if (!clientSecret) throw new CredentialError(`No UniView client secret configured. Set ${CLIENT_SECRET_ENV}.`);
  return { clientId, clientSecret };
}

export type QueryValue = string | number | boolean;

export interface ApiRequest {
  /** Path with every dynamic segment already validated and percent-encoded. */
  path: string;
  /** Wire names as the vendor expects them, e.g. `page_size` or `include[backups]`. */
  query?: Record<string, QueryValue | undefined>;
}

export interface Paging {
  page_number?: number;
  page_size?: number;
  total_records?: number;
  total_pages?: number;
}

/** What every tool returns: the vendor body unchanged, plus the vendor's paging headers when sent. */
export interface ApiResult {
  data: unknown;
  paging?: Paging;
}

export function buildUrl(path: string, query: ApiRequest['query'] = {}): URL {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.append(key, String(value));
  }
  const qs = params.toString();
  const url = new URL(`${path}${qs ? `?${qs}` : ''}`, API_BASE);
  if (url.origin !== API_BASE || url.pathname !== path) {
    throw new ArgumentError('Refusing to call a path outside the UniView public API.');
  }
  return url;
}

const PAGING_HEADERS: ReadonlyArray<[keyof Paging, string]> = [
  ['page_number', 'paging-page-number'],
  ['page_size', 'paging-page-size'],
  ['total_records', 'paging-total-records'],
  ['total_pages', 'paging-total-pages'],
];

function pagingOf(headers: Headers): Paging | undefined {
  const paging: Paging = {};
  for (const [field, header] of PAGING_HEADERS) {
    const n = Number.parseInt(headers.get(header) ?? '', 10);
    if (Number.isFinite(n)) paging[field] = n;
  }
  return Object.keys(paging).length ? paging : undefined;
}

export async function univiewGet(rawCreds: UniviewCredentials, req: ApiRequest): Promise<ApiResult> {
  const creds = validateCredentials(rawCreds);
  const url = buildUrl(req.path, req.query);
  const token = await getAccessToken(creds);
  const label = `GET ${req.path}`;

  const res = await fetchNoRedirect(
    url,
    { method: 'GET', headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'user-agent': USER_AGENT } },
    label,
  );
  if (!res.ok) {
    if (res.status === 401) invalidateAccessToken(creds);
    throw await vendorError(res, [creds.clientSecret, token]);
  }

  const text = await readBoundedText(res, maxUpstreamBytes());
  const data = text.trim() ? parseJson(text) : null;
  if (data === undefined) throw new UniviewApiError(`UniView returned a non-JSON body for ${label}.`, res.status);
  const paging = pagingOf(res.headers);
  return paging ? { data, paging } : { data };
}

const MAX_VENDOR_MESSAGE = 1000;

const HINTS: Record<number, string> = {
  400: ': bad request (check the filter values)',
  401: ': UniView rejected the access token (the API credential may have been revoked)',
  403: ': this API credential is not allowed to read this resource',
  404: ': resource not found',
  429: ': rate limited',
};

/** ASP.NET problem details: { title, detail, status, traceId, errors }. Anything else is shown as trimmed text. */
async function vendorError(res: Response, secrets: readonly string[]): Promise<UniviewApiError> {
  const text = await readBoundedText(res, 64 * 1024).catch(() => '');
  const body = parseJson(text) as { title?: unknown; detail?: unknown; errors?: unknown; traceId?: unknown; requestId?: unknown } | undefined;

  let message: string | undefined;
  if (body && typeof body === 'object') {
    const parts = [body.title, body.detail].filter((p): p is string => typeof p === 'string' && p.length > 0);
    if (body.errors && typeof body.errors === 'object') parts.push(JSON.stringify(body.errors));
    message = parts.join(' ') || undefined;
  } else {
    message = text.trim() || undefined;
  }
  const requestId =
    (typeof body?.traceId === 'string' && body.traceId) ||
    (typeof body?.requestId === 'string' && body.requestId) ||
    res.headers.get('x-request-id') ||
    res.headers.get('request-id') ||
    res.headers.get('x-correlation-id') ||
    undefined;

  const status = res.status;
  const retryAfter = status === 429 ? Number.parseInt(res.headers.get('retry-after') ?? '', 10) : Number.NaN;
  const parts = [
    `UniView API error (HTTP ${status})${HINTS[status] ?? ''}.`,
    message ? message.slice(0, MAX_VENDOR_MESSAGE) : undefined,
    Number.isFinite(retryAfter) ? `Retry after ${retryAfter}s.` : undefined,
    requestId ? `(request_id: ${requestId})` : undefined,
  ];
  return new UniviewApiError(redactText(parts.filter(Boolean).join(' '), secrets), status, requestId);
}
