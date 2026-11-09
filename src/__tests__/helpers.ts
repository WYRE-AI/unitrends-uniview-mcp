import { vi } from 'vitest';
import type { CallToolResult } from '../tools/types.js';

/**
 * Every fake credential used by the test suite lives here. .gitleaks.toml
 * allowlists these exact strings and nothing broader.
 */
export const FAKE_CLIENT_ID = 'uniview-test-client-id-0001';
export const FAKE_CLIENT_SECRET = 'uv-test-secret-not-real-Zk4Qp9Lm2Xw7';
export const FAKE_ENV_CLIENT_ID = 'uniview-env-client-id-must-not-be-used';
export const FAKE_ENV_CLIENT_SECRET = 'uv-env-secret-must-not-be-used-Hq8Rt3';
export const FAKE_ACCESS_TOKEN = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ0ZXN0LWNsaWVudCJ9.c2lnbmF0dXJlLW5vdC1yZWFs';
export const FAKE_S2S_SECRET = 'test-s2s-7Hq2Lw9Zr4Kx8Mv3Nb6Pc1Td5Fg0Yj';

export const API_BASE = 'https://public-api.backup.net';
export const TOKEN_URL = 'https://login.backup.net/connect/token';

export const FAKE_CREDS = { clientId: FAKE_CLIENT_ID, clientSecret: FAKE_CLIENT_SECRET };

export function textOf(result: CallToolResult): string {
  const block = result.content?.[0];
  if (!block || block.type !== 'text') throw new Error(`Expected text content, got ${JSON.stringify(block)}`);
  return block.text;
}

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

/** A list page as UniView sends it: a bare JSON array plus Paging-* headers. */
export function pageResponse(items: unknown[], paging: { number: number; size: number; total: number }): Response {
  return jsonResponse(items, 200, {
    'Paging-Page-Number': String(paging.number),
    'Paging-Page-Size': String(paging.size),
    'Paging-Total-Records': String(paging.total),
    'Paging-Total-Pages': String(Math.ceil(paging.total / paging.size)),
  });
}

export function tokenResponse(token = FAKE_ACCESS_TOKEN, expiresIn = 3600): Response {
  return jsonResponse({ access_token: token, token_type: 'Bearer', expires_in: expiresIn });
}

export interface RecordedCall {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: string | undefined;
  redirect: RequestRedirect | undefined;
}

export type Route = (call: RecordedCall) => Response | undefined | Promise<Response | undefined>;

/** Answers the token endpoint with a fresh token (3600s). Put a custom token route first to override. */
export const tokenRoute: Route = (call) => (call.url.href === TOKEN_URL ? tokenResponse() : undefined);

/**
 * Stubs globalThis.fetch as login.backup.net + public-api.backup.net. The
 * token endpoint answers by default. Unmatched requests answer 599 so a wrong
 * path fails the test loudly instead of looking like a vendor 404.
 */
export function mockUniview(routes: Route[] = [], { token = true }: { token?: boolean } = {}) {
  const calls: RecordedCall[] = [];
  const all = token ? [...routes, tokenRoute] : routes;
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const body = init?.body === undefined || init?.body === null ? undefined : String(init.body);
    const call: RecordedCall = { method: init?.method ?? 'GET', url, headers, body, redirect: init?.redirect };
    calls.push(call);
    for (const route of all) {
      const response = await route(call);
      if (response) return response;
    }
    return new Response(`unmatched ${call.method} ${url.href}`, { status: 599 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return {
    calls,
    fetchMock,
    apiCalls: () => calls.filter((c) => c.url.origin === API_BASE),
    tokenCalls: () => calls.filter((c) => c.url.href === TOKEN_URL),
  };
}

/** Answers every public-api request with the given response factory (token requests still get a token). */
export function api(respond: (call: RecordedCall) => Response): Route {
  return (call) => (call.url.origin === API_BASE ? respond(call) : undefined);
}
