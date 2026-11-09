/**
 * OAuth 2.0 client_credentials against UniView's OpenIddict server, with an
 * in-memory bearer-token cache keyed by sha256(client_id:client_secret). The
 * token lifetime is not documented, so the cache follows expires_in and
 * refreshes 60 seconds early; a response without a usable expires_in is not
 * cached. Concurrent callers with the same credential share one request.
 */
import { createHash } from 'node:crypto';
import { basicAuthorization } from './auth.js';
import { redactText } from './redact.js';
import { readBoundedText, fetchNoRedirect, parseJson, USER_AGENT } from './upstream.js';
import { UniviewApiError, type UniviewCredentials } from './types.js';

export const TOKEN_URL = new URL('https://login.backup.net/connect/token');

const REFRESH_MARGIN_MS = 60_000;
const MAX_CACHED_CREDENTIALS = 500;
const MAX_TOKEN_RESPONSE_BYTES = 64 * 1024;

interface CachedToken {
  token: Promise<string>;
  /** Epoch ms after which the token must not be reused. 0 = in flight or never reusable. */
  freshUntil: number;
}

const cache = new Map<string, CachedToken>();

function cacheKey(creds: UniviewCredentials): string {
  return createHash('sha256').update(`${creds.clientId}:${creds.clientSecret}`).digest('hex');
}

/** A valid bearer token for these (already validated) credentials. */
export function getAccessToken(creds: UniviewCredentials): Promise<string> {
  const key = cacheKey(creds);
  const hit = cache.get(key);
  if (hit && (hit.freshUntil === 0 || Date.now() < hit.freshUntil)) return hit.token;

  const entry: CachedToken = { token: Promise.resolve(''), freshUntil: 0 };
  entry.token = requestToken(creds).then(
    ({ token, expiresInSeconds }) => {
      const lifetime = expiresInSeconds * 1000 - REFRESH_MARGIN_MS;
      if (lifetime > 0) entry.freshUntil = Date.now() + lifetime;
      else if (cache.get(key) === entry) cache.delete(key);
      return token;
    },
    (err: unknown) => {
      if (cache.get(key) === entry) cache.delete(key);
      throw err;
    },
  );
  if (cache.size >= MAX_CACHED_CREDENTIALS) evict();
  cache.set(key, entry);
  return entry.token;
}

/** Drops the cached token (e.g. after the API answered 401), so the next call requests a new one. */
export function invalidateAccessToken(creds: UniviewCredentials): void {
  cache.delete(cacheKey(creds));
}

/** Test-only. */
export function resetTokenCache(): void {
  cache.clear();
}

function evict(): void {
  const now = Date.now();
  for (const [key, entry] of cache) if (entry.freshUntil !== 0 && entry.freshUntil <= now) cache.delete(key);
  // Still full: drop the oldest insertion.
  if (cache.size >= MAX_CACHED_CREDENTIALS) cache.delete(cache.keys().next().value!);
}

async function requestToken(creds: UniviewCredentials): Promise<{ token: string; expiresInSeconds: number }> {
  const res = await fetchNoRedirect(
    TOKEN_URL,
    {
      method: 'POST',
      headers: {
        authorization: basicAuthorization(creds),
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
        'user-agent': USER_AGENT,
      },
      body: 'grant_type=client_credentials',
    },
    'token request',
  );
  const text = await readBoundedText(res, MAX_TOKEN_RESPONSE_BYTES);
  const body = parseJson(text) as { access_token?: unknown; token_type?: unknown; expires_in?: unknown; error?: unknown; error_description?: unknown } | undefined;

  if (!res.ok) {
    const code = typeof body?.error === 'string' ? ` ${body.error}` : '';
    const hint = res.status === 400 || res.status === 401 ? ': UniView rejected the client ID or secret (check UniView > API Access)' : '';
    const detail = typeof body?.error_description === 'string' ? ` ${body.error_description.slice(0, 500)}` : '';
    throw new UniviewApiError(redactText(`UniView token request failed (HTTP ${res.status}${code})${hint}.${detail}`, [creds.clientSecret]), res.status);
  }
  if (typeof body?.access_token !== 'string' || !body.access_token) {
    throw new UniviewApiError('UniView token response had no access_token.', res.status);
  }
  if (body.token_type !== undefined && String(body.token_type).toLowerCase() !== 'bearer') {
    throw new UniviewApiError('UniView token response was not a Bearer token.', res.status);
  }
  const expiresIn = typeof body.expires_in === 'number' && Number.isFinite(body.expires_in) ? body.expires_in : 0;
  return { token: body.access_token, expiresInSeconds: expiresIn };
}
