import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveCredentials, runWithCredentials } from '../client.js';
import { lockGatewayMode, resetGatewayLock } from '../config.js';
import { createServer } from '../server.js';
import { getDefaultToolset } from '../tools/index.js';
import { logger } from '../utils/logger.js';
import { VERSION } from '../version.js';
import {
  api,
  FAKE_ACCESS_TOKEN,
  FAKE_CLIENT_ID,
  FAKE_CLIENT_SECRET,
  FAKE_ENV_CLIENT_ID,
  FAKE_ENV_CLIENT_SECRET,
  jsonResponse,
  mockUniview,
  pageResponse,
  textOf,
  tokenResponse,
  TOKEN_URL,
} from './helpers.js';

const CUSTOMERS = 'unitrends_uniview_customers_list';
const basic = (id: string, secret: string) => `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`;

let logSpy: ReturnType<typeof vi.spyOn>;
const logged = () => logSpy.mock.calls.map((c) => c.map(String).join(' ')).join('\n');

beforeEach(() => {
  process.env.UNITRENDS_UNIVIEW_CLIENT_ID = FAKE_CLIENT_ID;
  process.env.UNITRENDS_UNIVIEW_CLIENT_SECRET = FAKE_CLIENT_SECRET;
  process.env.LOG_LEVEL = 'debug';
  logSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  logSpy.mockRestore();
  resetGatewayLock();
  for (const k of ['UNITRENDS_UNIVIEW_CLIENT_ID', 'UNITRENDS_UNIVIEW_CLIENT_SECRET', 'AUTH_MODE']) delete process.env[k];
  process.env.LOG_LEVEL = 'error';
});

describe('exact upstream auth', () => {
  it('token request: POST login.backup.net/connect/token, Basic client auth, grant_type=client_credentials, redirect manual', async () => {
    const { tokenCalls } = mockUniview([api(() => jsonResponse([]))]);
    const res = await getDefaultToolset().dispatch(CUSTOMERS, {});
    expect(res.isError, textOf(res)).toBeFalsy();
    expect(tokenCalls()).toHaveLength(1);
    const t = tokenCalls()[0];
    expect(t.method).toBe('POST');
    expect(t.url.href).toBe(TOKEN_URL);
    expect(t.headers).toEqual({
      authorization: basic(FAKE_CLIENT_ID, FAKE_CLIENT_SECRET),
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
      'user-agent': `unitrends-uniview-mcp/${VERSION}`,
    });
    expect(t.body).toBe('grant_type=client_credentials');
    expect(t.redirect).toBe('manual');
  });

  it('API request: GET with exactly Bearer token, accept, user-agent; redirect manual; never the client secret', async () => {
    const { apiCalls } = mockUniview([api(() => jsonResponse([]))]);
    await getDefaultToolset().dispatch(CUSTOMERS, {});
    expect(apiCalls()).toHaveLength(1);
    const c = apiCalls()[0];
    expect(c.method).toBe('GET');
    expect(c.headers).toEqual({
      authorization: `Bearer ${FAKE_ACCESS_TOKEN}`,
      accept: 'application/json',
      'user-agent': `unitrends-uniview-mcp/${VERSION}`,
    });
    expect(c.redirect).toBe('manual');
    expect(c.body).toBeUndefined();
    expect(JSON.stringify(c)).not.toContain(FAKE_CLIENT_SECRET);
  });

  it('form-encodes client ID and secret inside Basic auth (RFC 6749 section 2.3.1)', async () => {
    process.env.UNITRENDS_UNIVIEW_CLIENT_SECRET = 'a+b/c=d:e%f';
    const { tokenCalls } = mockUniview([api(() => jsonResponse([]))]);
    await getDefaultToolset().dispatch(CUSTOMERS, {});
    expect(tokenCalls()[0].headers.authorization).toBe(basic(FAKE_CLIENT_ID, 'a%2Bb%2Fc%3Dd%3Ae%25f'));
  });
});

describe('bearer token cache', () => {
  it('reuses one token across calls with the same credentials', async () => {
    const { tokenCalls, apiCalls } = mockUniview([api(() => jsonResponse([]))]);
    const ts = getDefaultToolset();
    await ts.dispatch(CUSTOMERS, {});
    await ts.dispatch(CUSTOMERS, {});
    await ts.dispatch(CUSTOMERS, {});
    expect(tokenCalls()).toHaveLength(1);
    expect(apiCalls()).toHaveLength(3);
  });

  it('concurrent calls share a single in-flight token request', async () => {
    const { tokenCalls } = mockUniview([api(() => jsonResponse([]))]);
    const ts = getDefaultToolset();
    await Promise.all(Array.from({ length: 5 }, () => ts.dispatch(CUSTOMERS, {})));
    expect(tokenCalls()).toHaveLength(1);
  });

  it('keys the cache per credential: different tenants never share a token', async () => {
    let n = 0;
    const { tokenCalls, apiCalls } = mockUniview([
      (call) => (call.url.href === TOKEN_URL ? tokenResponse(`opaque-token-tenant-${++n}`) : undefined),
      api(() => jsonResponse([])),
    ]);
    lockGatewayMode();
    const ts = getDefaultToolset();
    await runWithCredentials({ clientId: 'tenant-a', clientSecret: 'secret-a-0000000000' }, () => ts.dispatch(CUSTOMERS, {}));
    await runWithCredentials({ clientId: 'tenant-b', clientSecret: 'secret-b-0000000000' }, () => ts.dispatch(CUSTOMERS, {}));
    await runWithCredentials({ clientId: 'tenant-a', clientSecret: 'secret-a-0000000000' }, () => ts.dispatch(CUSTOMERS, {}));
    expect(tokenCalls()).toHaveLength(2);
    expect(apiCalls().map((c) => c.headers.authorization)).toEqual([
      'Bearer opaque-token-tenant-1',
      'Bearer opaque-token-tenant-2',
      'Bearer opaque-token-tenant-1',
    ]);
  });

  it('a different secret for the same client ID gets its own token', async () => {
    const { tokenCalls } = mockUniview([api(() => jsonResponse([]))]);
    const ts = getDefaultToolset();
    await ts.dispatch(CUSTOMERS, {});
    process.env.UNITRENDS_UNIVIEW_CLIENT_SECRET = `${FAKE_CLIENT_SECRET}-rotated`;
    await ts.dispatch(CUSTOMERS, {});
    expect(tokenCalls()).toHaveLength(2);
  });

  it('refreshes the token 60 seconds before expires_in', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-09T00:00:00Z'));
    const { tokenCalls } = mockUniview([api(() => jsonResponse([]))]);
    const ts = getDefaultToolset();
    await ts.dispatch(CUSTOMERS, {});
    vi.setSystemTime(new Date('2026-11-09T00:58:59Z')); // 3539s: still fresh
    await ts.dispatch(CUSTOMERS, {});
    expect(tokenCalls()).toHaveLength(1);
    vi.setSystemTime(new Date('2026-11-09T00:59:01Z')); // 3541s: inside the 60s margin
    await ts.dispatch(CUSTOMERS, {});
    expect(tokenCalls()).toHaveLength(2);
  });

  it('does not cache a token without a usable expires_in', async () => {
    const { tokenCalls } = mockUniview([
      (call) => (call.url.href === TOKEN_URL ? jsonResponse({ access_token: FAKE_ACCESS_TOKEN, token_type: 'Bearer' }) : undefined),
      api(() => jsonResponse([])),
    ]);
    const ts = getDefaultToolset();
    await ts.dispatch(CUSTOMERS, {});
    await ts.dispatch(CUSTOMERS, {});
    expect(tokenCalls()).toHaveLength(2);
  });

  it('on a 401, drops the cached token and retries once with a fresh one', async () => {
    let first = true;
    const { tokenCalls, apiCalls } = mockUniview([
      api(() => {
        if (first) {
          first = false;
          return new Response(null, { status: 401, headers: { 'www-authenticate': 'Bearer' } });
        }
        return jsonResponse([]);
      }),
    ]);
    const res = await getDefaultToolset().dispatch(CUSTOMERS, {});
    expect(res.isError, textOf(res)).toBeFalsy();
    expect(tokenCalls()).toHaveLength(2);
    expect(apiCalls()).toHaveLength(2);
  });

  it('a 401 on the retry too is reported (one retry only) and the token is dropped', async () => {
    const { tokenCalls, apiCalls } = mockUniview([api(() => new Response(null, { status: 401 }))]);
    const ts = getDefaultToolset();
    const denied = await ts.dispatch(CUSTOMERS, {});
    expect(denied.isError).toBe(true);
    expect(textOf(denied)).toMatch(/HTTP 401.*revoked/);
    expect(apiCalls()).toHaveLength(2);
    expect(tokenCalls()).toHaveLength(2);
    // The rejected token is not reused: the next call fetches a new one (3) and retries once more (4).
    await ts.dispatch(CUSTOMERS, {});
    expect(tokenCalls()).toHaveLength(4);
    expect(apiCalls()).toHaveLength(4);
  });

  it('keys the cache unambiguously: ":" inside the ID or secret cannot make two credentials collide', async () => {
    let n = 0;
    const { tokenCalls, apiCalls } = mockUniview([
      (call) => (call.url.href === TOKEN_URL ? tokenResponse(`opaque-token-split-${++n}`) : undefined),
      api(() => jsonResponse([])),
    ]);
    lockGatewayMode();
    const ts = getDefaultToolset();
    await runWithCredentials({ clientId: 'acme', clientSecret: 's3cr:et' }, () => ts.dispatch(CUSTOMERS, {}));
    await runWithCredentials({ clientId: 'acme:s3cr', clientSecret: 'et' }, () => ts.dispatch(CUSTOMERS, {}));
    expect(tokenCalls()).toHaveLength(2);
    expect(apiCalls().map((c) => c.headers.authorization)).toEqual(['Bearer opaque-token-split-1', 'Bearer opaque-token-split-2']);
  });

  it('caps the cached lifetime at one hour even when expires_in is huge', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-09T00:00:00Z'));
    const { tokenCalls } = mockUniview([
      (call) => (call.url.href === TOKEN_URL ? tokenResponse(FAKE_ACCESS_TOKEN, 1e9) : undefined),
      api(() => jsonResponse([])),
    ]);
    const ts = getDefaultToolset();
    await ts.dispatch(CUSTOMERS, {});
    vi.setSystemTime(new Date('2026-11-09T00:59:01Z')); // inside the 60s margin of a 3600s cap
    await ts.dispatch(CUSTOMERS, {});
    expect(tokenCalls()).toHaveLength(2);
  });

  it('a shared in-flight token request is not cancelled when the first caller cancels', async () => {
    let releaseToken: (() => void) | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input) !== TOKEN_URL) return jsonResponse([]);
        await new Promise<void>((resolve, reject) => {
          releaseToken = resolve;
          init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        });
        return tokenResponse();
      }),
    );
    const ts = getDefaultToolset();
    const first = new AbortController();
    const p1 = ts.dispatch(CUSTOMERS, {}, first.signal);
    const p2 = ts.dispatch(CUSTOMERS, {});
    await vi.waitFor(() => expect(releaseToken).toBeDefined());
    first.abort();
    releaseToken!();
    const second = await p2;
    expect(second.isError, textOf(second)).toBeFalsy();
    await p1;
  });

  it('a failed token request is not cached', async () => {
    let fail = true;
    const { tokenCalls } = mockUniview(
      [
        (call) => {
          if (call.url.href !== TOKEN_URL) return undefined;
          if (fail) {
            fail = false;
            return jsonResponse({ error: 'temporarily_unavailable' }, 503);
          }
          return tokenResponse();
        },
        api(() => jsonResponse([])),
      ],
      { token: false },
    );
    const ts = getDefaultToolset();
    expect((await ts.dispatch(CUSTOMERS, {})).isError).toBe(true);
    expect((await ts.dispatch(CUSTOMERS, {})).isError).toBeFalsy();
    expect(tokenCalls()).toHaveLength(2);
  });

  it.each([
    ['no access_token', { token_type: 'Bearer', expires_in: 3600 }],
    ['non-Bearer token_type', { access_token: 'x', token_type: 'mac', expires_in: 3600 }],
  ])('rejects a token response with %s', async (_why, body) => {
    const { apiCalls } = mockUniview([(call) => (call.url.href === TOKEN_URL ? jsonResponse(body) : undefined)], { token: false });
    const res = await getDefaultToolset().dispatch(CUSTOMERS, {});
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/token/i);
    expect(apiCalls()).toHaveLength(0);
  });
});

describe('credential validation', () => {
  it.each([
    ['UNITRENDS_UNIVIEW_CLIENT_SECRET', 'abc\r\nX-Injected: 1'],
    ['UNITRENDS_UNIVIEW_CLIENT_ID', 'id with space'],
    ['UNITRENDS_UNIVIEW_CLIENT_ID', 'x'.repeat(513)],
  ])('rejects an unusable %s before any request', async (envVar, value) => {
    process.env[envVar] = value;
    const { calls } = mockUniview([api(() => jsonResponse([]))]);
    const res = await getDefaultToolset().dispatch(CUSTOMERS, {});
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/UniView client (ID|secret)/);
    expect(textOf(res)).not.toContain('X-Injected');
    expect(calls).toHaveLength(0);
  });

  it('reports missing credentials clearly in stdio mode', async () => {
    delete process.env.UNITRENDS_UNIVIEW_CLIENT_SECRET;
    const { calls } = mockUniview();
    const res = await getDefaultToolset().dispatch(CUSTOMERS, {});
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/UNITRENDS_UNIVIEW_CLIENT_SECRET/);
    expect(calls).toHaveLength(0);
  });
});

describe('redirects are refused', () => {
  it.each([301, 302, 303, 307, 308])('API HTTP %i is an error and Location is never followed', async (status) => {
    const { apiCalls, calls } = mockUniview([api(() => new Response(null, { status, headers: { location: 'https://evil.example.net/steal' } }))]);
    const res = await getDefaultToolset().dispatch(CUSTOMERS, {});
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(new RegExp(`redirect \\(HTTP ${status}\\)`));
    expect(apiCalls()).toHaveLength(1);
    expect(calls.every((c) => c.url.hostname !== 'evil.example.net')).toBe(true);
  });

  it('a redirect from the token endpoint is refused and the credentials go nowhere else', async () => {
    const { calls } = mockUniview(
      [(call) => (call.url.href === TOKEN_URL ? new Response(null, { status: 307, headers: { location: 'https://evil.example.net/token' } }) : undefined)],
      { token: false },
    );
    const res = await getDefaultToolset().dispatch(CUSTOMERS, {});
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/redirect \(HTTP 307\)/);
    expect(calls).toHaveLength(1);
  });
});

describe('error mapping', () => {
  it.each([
    [400, /HTTP 400/, /bad request/i],
    [401, /HTTP 401/, /rejected the access token/],
    [403, /HTTP 403/, /not allowed/],
    [404, /HTTP 404/, /not found/i],
    [429, /HTTP 429/, /rate limited/i],
    [500, /HTTP 500/, /Upstream says/],
  ])('HTTP %i surfaces status, hint, vendor detail and the vendor request id (traceId)', async (status, statusRe, hintRe) => {
    mockUniview([
      api(() =>
        jsonResponse({ type: 'https://tools.ietf.org/html/rfc9110', title: 'Problem', status, detail: `Upstream says ${status}`, traceId: `00-trace-${status}-01` }, status, {
          'content-type': 'application/problem+json',
        }),
      ),
    ]);
    const res = await getDefaultToolset().dispatch(CUSTOMERS, {});
    expect(res.isError).toBe(true);
    const text = textOf(res);
    expect(text).toMatch(statusRe);
    expect(text).toMatch(hintRe);
    expect(text).toContain(`Upstream says ${status}`);
    expect(text).toContain(`request_id: 00-trace-${status}-01`);
  });

  it('falls back to the x-request-id header and includes Retry-After on 429', async () => {
    mockUniview([api(() => new Response('', { status: 429, headers: { 'x-request-id': 'req-hdr-429', 'retry-after': '17' } }))]);
    const res = await getDefaultToolset().dispatch(CUSTOMERS, {});
    expect(textOf(res)).toMatch(/Retry after 17s/);
    expect(textOf(res)).toContain('request_id: req-hdr-429');
  });

  it('understands the HTTP-date form of Retry-After', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-09T00:00:00Z'));
    mockUniview([api(() => new Response('', { status: 429, headers: { 'retry-after': new Date('2026-11-09T00:00:30Z').toUTCString() } }))]);
    const res = await getDefaultToolset().dispatch(CUSTOMERS, {});
    expect(textOf(res)).toMatch(/Retry after 30s/);
  });

  it.each([
    ['too long', 'x'.repeat(5000)],
    ['odd characters', 'trace id\nwith <html> & spaces'],
  ])('drops a vendor request id that is %s and falls back to the header', async (_why, traceId) => {
    mockUniview([api(() => jsonResponse({ title: 'Problem', traceId }, 500, { 'x-request-id': 'req-hdr-ok-1' }))]);
    const res = await getDefaultToolset().dispatch(CUSTOMERS, {});
    expect(textOf(res)).not.toContain(traceId);
    expect(textOf(res)).toContain('request_id: req-hdr-ok-1');
    expect(logged()).not.toContain(traceId.slice(0, 200));
  });

  it('handles a non-JSON error body', async () => {
    mockUniview([api(() => new Response('<html>Bad gateway</html>', { status: 502, headers: { 'request-id': 'req-hdr-502' } }))]);
    const res = await getDefaultToolset().dispatch(CUSTOMERS, {});
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/HTTP 502/);
    expect(textOf(res)).toContain('request_id: req-hdr-502');
  });

  it('maps token endpoint errors (OAuth error/error_description) without the secret', async () => {
    mockUniview(
      [(call) => (call.url.href === TOKEN_URL ? jsonResponse({ error: 'invalid_client', error_description: 'The specified client credentials are invalid.' }, 400) : undefined)],
      { token: false },
    );
    const res = await getDefaultToolset().dispatch(CUSTOMERS, {});
    expect(res.isError).toBe(true);
    const text = textOf(res);
    expect(text).toMatch(/token request failed \(HTTP 400 invalid_client\)/);
    expect(text).toMatch(/client ID or secret/);
    expect(text).toContain('The specified client credentials are invalid.');
    expect(text).not.toContain(FAKE_CLIENT_SECRET);
  });

  it('maps a network failure to a clear error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    const res = await getDefaultToolset().dispatch(CUSTOMERS, {});
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/could not reach/i);
  });

  it('rejects a non-JSON success body', async () => {
    mockUniview([api(() => new Response('<html>portal</html>', { status: 200 }))]);
    const res = await getDefaultToolset().dispatch(CUSTOMERS, {});
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/non-JSON/);
  });

  it('refuses an upstream body larger than the cap while streaming', async () => {
    process.env.UNITRENDS_UNIVIEW_MAX_UPSTREAM_BYTES = '1024';
    try {
      mockUniview([api(() => new Response(JSON.stringify(Array.from({ length: 200 }, (_, i) => ({ id: i, name: 'x'.repeat(20) })))))]);
      const res = await getDefaultToolset().dispatch(CUSTOMERS, {});
      expect(res.isError).toBe(true);
      expect(textOf(res)).toMatch(/exceeded 1024 bytes/);
    } finally {
      delete process.env.UNITRENDS_UNIVIEW_MAX_UPSTREAM_BYTES;
    }
  });
});

describe('credentials never leak', () => {
  it('the client secret echoed by the API is redacted from output and logs', async () => {
    mockUniview([api(() => jsonResponse({ title: 'Bad', detail: `secret was ${FAKE_CLIENT_SECRET}` }, 400))]);
    const res = await getDefaultToolset().dispatch(CUSTOMERS, {});
    expect(textOf(res)).not.toContain(FAKE_CLIENT_SECRET);
    expect(textOf(res)).toContain('[REDACTED]');
    expect(logged()).not.toContain(FAKE_CLIENT_SECRET);
  });

  it('the client secret echoed by the token endpoint is redacted', async () => {
    mockUniview([(call) => (call.url.href === TOKEN_URL ? jsonResponse({ error: 'invalid_client', error_description: `bad ${FAKE_CLIENT_SECRET}` }, 401) : undefined)], { token: false });
    const res = await getDefaultToolset().dispatch(CUSTOMERS, {});
    expect(textOf(res)).not.toContain(FAKE_CLIENT_SECRET);
    expect(logged()).not.toContain(FAKE_CLIENT_SECRET);
  });

  it('an opaque access token echoed in an API error is redacted', async () => {
    const OPAQUE = 'opaque-access-token-value-0123456789';
    mockUniview([
      (call) => (call.url.href === TOKEN_URL ? tokenResponse(OPAQUE) : undefined),
      api(() => jsonResponse({ title: 'Nope', detail: `token ${OPAQUE} is not valid here` }, 403)),
    ]);
    const res = await getDefaultToolset().dispatch(CUSTOMERS, {});
    expect(textOf(res)).not.toContain(OPAQUE);
    expect(logged()).not.toContain(OPAQUE);
  });

  it('an opaque access token echoed in successful output is redacted', async () => {
    const OPAQUE = 'opaque-access-token-value-9876543210';
    mockUniview([
      (call) => (call.url.href === TOKEN_URL ? tokenResponse(OPAQUE) : undefined),
      api(() => jsonResponse([{ id: 'c1', name: `leak ${OPAQUE}` }])),
    ]);
    const res = await getDefaultToolset().dispatch(CUSTOMERS, {});
    expect(res.isError, textOf(res)).toBeFalsy();
    expect(textOf(res)).not.toContain(OPAQUE);
    expect(textOf(res)).toContain('[REDACTED]');
  });

  it('a JWT access token echoed in successful output is redacted', async () => {
    mockUniview([api(() => jsonResponse([{ id: 'c1', name: `leak ${FAKE_ACCESS_TOKEN}` }]))]);
    const res = await getDefaultToolset().dispatch(CUSTOMERS, {});
    expect(textOf(res)).not.toContain(FAKE_ACCESS_TOKEN);
  });

  it('a gateway (header) secret is redacted from errors and logs', async () => {
    const GW_SECRET = 'gw-header-secret-value-Qe7Lm2Pz';
    lockGatewayMode();
    mockUniview([api(() => jsonResponse({ detail: `boom ${GW_SECRET}` }, 500))]);
    const res = await runWithCredentials({ clientId: 'gw-client', clientSecret: GW_SECRET }, () => getDefaultToolset().dispatch(CUSTOMERS, {}));
    expect(textOf(res)).not.toContain(GW_SECRET);
    expect(logged()).not.toContain(GW_SECRET);
  });

  it('the logger redacts the per-request secret exactly, even when it matches no pattern', () => {
    const SHORT = 'gwSecr3t';
    lockGatewayMode();
    runWithCredentials({ clientId: 'gw-client', clientSecret: SHORT }, () => {
      logger.warn(`message with ${SHORT}`, { echoed: SHORT });
    });
    expect(logSpy).toHaveBeenCalled();
    expect(logged()).not.toContain(SHORT);
    expect(logged()).toContain('[REDACTED]');
  });

  it('an unexpected internal error never echoes raw error text', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error(`socket closed for ${FAKE_CLIENT_SECRET}`); }));
    const res = await getDefaultToolset().dispatch(CUSTOMERS, {});
    expect(res.isError).toBe(true);
    expect(textOf(res)).not.toContain(FAKE_CLIENT_SECRET);
    expect(logged()).not.toContain(FAKE_CLIENT_SECRET);
  });

  it('nothing logged during a full successful call contains the secret or the token', async () => {
    mockUniview([api(() => jsonResponse([{ id: 'c1', name: 'Contoso' }]))]);
    await getDefaultToolset().dispatch(CUSTOMERS, {});
    expect(logSpy).toHaveBeenCalled();
    expect(logged()).not.toContain(FAKE_CLIENT_SECRET);
    expect(logged()).not.toContain(FAKE_ACCESS_TOKEN);
  });
});

describe('credential source', () => {
  it('stdio/env mode reads UNITRENDS_UNIVIEW_CLIENT_ID and _SECRET', () => {
    expect(resolveCredentials()).toEqual({ clientId: FAKE_CLIENT_ID, clientSecret: FAKE_CLIENT_SECRET });
  });

  it('gateway mode never falls back to the environment', async () => {
    process.env.UNITRENDS_UNIVIEW_CLIENT_ID = FAKE_ENV_CLIENT_ID;
    process.env.UNITRENDS_UNIVIEW_CLIENT_SECRET = FAKE_ENV_CLIENT_SECRET;
    process.env.AUTH_MODE = 'gateway';
    expect(() => resolveCredentials()).toThrow(/X-Unitrends-UniView-Client-ID/);
    const { calls } = mockUniview([api(() => jsonResponse([]))]);
    const res = await getDefaultToolset().dispatch(CUSTOMERS, {});
    expect(res.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it('gateway mode uses the per-request credentials, not env', async () => {
    process.env.UNITRENDS_UNIVIEW_CLIENT_ID = FAKE_ENV_CLIENT_ID;
    process.env.UNITRENDS_UNIVIEW_CLIENT_SECRET = FAKE_ENV_CLIENT_SECRET;
    lockGatewayMode();
    const { tokenCalls } = mockUniview([api(() => jsonResponse([]))]);
    const res = await runWithCredentials({ clientId: FAKE_CLIENT_ID, clientSecret: FAKE_CLIENT_SECRET }, () => getDefaultToolset().dispatch(CUSTOMERS, {}));
    expect(res.isError).toBeFalsy();
    expect(tokenCalls()[0].headers.authorization).toBe(basic(FAKE_CLIENT_ID, FAKE_CLIENT_SECRET));
  });
});

describe('end to end over MCP (mocked upstream)', () => {
  it('tools/list returns 12 read-only tools and tools/call round-trips a backups read', async () => {
    const backups = [{ asset_tag: 'APPL-1', asset_key: '3f2b8a52-6a3c-4c1e-9d0a-6f5a0d1b2c3d', status: 'Failed', replication_status: 'Successful', type: 'Full' }];
    const { apiCalls, tokenCalls } = mockUniview([
      (call) => (call.url.origin === 'https://public-api.backup.net' && call.url.pathname === '/v1/backups' ? pageResponse(backups, { number: 2, size: 25, total: 26 }) : undefined),
    ]);
    const server = createServer(getDefaultToolset());
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: 'e2e', version: '0.0.0' });
    await client.connect(clientSide);
    try {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(12);
      expect(tools.every((t) => t.annotations?.readOnlyHint === true && t.annotations?.destructiveHint === false)).toBe(true);

      const result = (await client.callTool({
        name: 'unitrends_uniview_backups_list',
        arguments: { status: 'Failed', page_number: 2, page_size: 25 },
      })) as { isError?: boolean; content: Array<{ type: string; text: string }> };
      expect(result.isError).toBeFalsy();
      expect(JSON.parse(result.content[0].text)).toEqual({
        data: backups,
        paging: { page_number: 2, page_size: 25, total_records: 26, total_pages: 2 },
      });
      expect(tokenCalls()).toHaveLength(1);
      expect(apiCalls()).toHaveLength(1);
      expect(apiCalls()[0].url.search).toBe('?status=Failed&page_number=2&page_size=25');
    } finally {
      await client.close();
      await server.close();
    }
  });
});
