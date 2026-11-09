import { createHmac } from 'node:crypto';
import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveCredentials } from '../client.js';
import { isGatewayMode, resetGatewayLock } from '../config.js';
import { resolveHttpConfig, s2sSecretProblem, startHttpServer, StartupError, type HttpConfig } from '../http.js';
import { resetToolsets } from '../tools/index.js';
import {
  FAKE_ACCESS_TOKEN,
  FAKE_CLIENT_ID,
  FAKE_CLIENT_SECRET,
  FAKE_ENV_CLIENT_ID,
  FAKE_ENV_CLIENT_SECRET,
  FAKE_S2S_SECRET,
  jsonResponse,
  tokenResponse,
  TOKEN_URL,
} from './helpers.js';

const ENV_KEYS = [
  'AUTH_MODE',
  'CONDUIT_S2S_SECRET',
  'MCP_ALLOW_INSECURE_DEV',
  'MCP_HTTP_HOST',
  'MCP_HTTP_PORT',
  'MCP_ALLOWED_HOSTS',
  'UNITRENDS_UNIVIEW_CLIENT_ID',
  'UNITRENDS_UNIVIEW_CLIENT_SECRET',
  'UNITRENDS_UNIVIEW_TOOL_TIERS',
];
const saved = new Map(ENV_KEYS.map((k) => [k, process.env[k]]));
const servers: Server[] = [];
const realFetch = globalThis.fetch;

beforeEach(() => {
  for (const k of ENV_KEYS) delete process.env[k];
});
afterEach(async () => {
  vi.unstubAllGlobals();
  resetGatewayLock();
  resetToolsets();
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});
afterAll(() => {
  for (const [k, v] of saved) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

function mint(secret: string, t = Math.floor(Date.now() / 1000)): string {
  return `t=${t},v1=${createHmac('sha256', secret).update(`t=${t}`).digest('hex')}`;
}

async function listen(overrides: Partial<HttpConfig> = {}): Promise<number> {
  const config: HttpConfig = { s2sSecret: FAKE_S2S_SECRET, host: '127.0.0.1', port: 0, authMode: 'gateway', allowedHosts: null, ...overrides };
  const server = await startHttpServer(config);
  servers.push(server);
  return (server.address() as AddressInfo).port;
}

const listTools = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
const callCustomers = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'unitrends_uniview_customers_list', arguments: {} } });

const gatewayHeaders = { 'x-unitrends-uniview-client-id': FAKE_CLIENT_ID, 'x-unitrends-uniview-client-secret': FAKE_CLIENT_SECRET };
const basicOf = (id: string, secret: string) => `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`;

function post(port: number, body: string, headers: Record<string, string> = {}, path = '/mcp') {
  return realFetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body,
  });
}

/** Loopback traffic goes to the real fetch (the server under test); UniView traffic is recorded and mocked. */
function stubUniviewOnly() {
  const upstream: Array<{ url: string; authorization: string | null }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.hostname === '127.0.0.1') return realFetch(input, init);
      upstream.push({ url: url.href, authorization: new Headers(init?.headers).get('authorization') });
      if (url.href === TOKEN_URL) return tokenResponse();
      return jsonResponse([{ id: 'c1', name: 'Contoso MSP' }]);
    }),
  );
  return upstream;
}

type RpcResult = { result: { tools?: Array<{ name: string }>; content?: Array<{ text: string }>; isError?: boolean } };

describe('resolveHttpConfig (startup fails closed)', () => {
  it('refuses an empty S2S secret (the container default)', () => {
    // Mirrors the Dockerfile ENV with no CONDUIT_S2S_SECRET supplied.
    expect(() =>
      resolveHttpConfig({ MCP_TRANSPORT: 'http', MCP_HTTP_PORT: '8080', MCP_HTTP_HOST: '0.0.0.0', AUTH_MODE: 'gateway', UNITRENDS_UNIVIEW_TOOL_TIERS: 'read' }),
    ).toThrow(/CONDUIT_S2S_SECRET is empty/);
  });

  it.each([
    ['changeme', /placeholder/],
    ['replace-with-a-real-secret-0123456789abcdef', /placeholder/],
    ['unknown', /shorter than 32/],
    ['short-but-random-Xy7', /shorter than 32/],
    ['a'.repeat(64), /repeated/],
    ['abcd'.repeat(10), /repeated/],
  ])('refuses weak secret %j', (secret, why) => {
    expect(s2sSecretProblem(secret)).toMatch(why);
    expect(() => resolveHttpConfig({ CONDUIT_S2S_SECRET: secret, AUTH_MODE: 'gateway' })).toThrow(StartupError);
  });

  it('accepts a strong secret and defaults to 127.0.0.1:8080', () => {
    expect(resolveHttpConfig({ CONDUIT_S2S_SECRET: FAKE_S2S_SECRET, AUTH_MODE: 'gateway' })).toMatchObject({
      host: '127.0.0.1',
      port: 8080,
      authMode: 'gateway',
      allowedHosts: null,
    });
  });

  it('insecure dev mode always binds loopback and still refuses a placeholder', () => {
    expect(resolveHttpConfig({ MCP_ALLOW_INSECURE_DEV: '1', MCP_HTTP_HOST: '0.0.0.0', AUTH_MODE: 'gateway' })).toMatchObject({ host: '127.0.0.1', s2sSecret: '' });
    expect(() => resolveHttpConfig({ MCP_ALLOW_INSECURE_DEV: '1', CONDUIT_S2S_SECRET: 'changeme' })).toThrow(StartupError);
  });

  it('env mode requires both UniView credentials in the environment', () => {
    const base = { CONDUIT_S2S_SECRET: FAKE_S2S_SECRET, AUTH_MODE: 'env' };
    expect(() => resolveHttpConfig(base)).toThrow(/UNITRENDS_UNIVIEW_CLIENT_ID/);
    expect(() => resolveHttpConfig({ ...base, UNITRENDS_UNIVIEW_CLIENT_ID: FAKE_CLIENT_ID })).toThrow(/UNITRENDS_UNIVIEW_CLIENT_SECRET/);
    expect(() => resolveHttpConfig({ ...base, UNITRENDS_UNIVIEW_CLIENT_ID: FAKE_CLIENT_ID, UNITRENDS_UNIVIEW_CLIENT_SECRET: 'bad\nsecret' })).toThrow(StartupError);
    expect(() => resolveHttpConfig({ ...base, UNITRENDS_UNIVIEW_CLIENT_ID: FAKE_CLIENT_ID, UNITRENDS_UNIVIEW_CLIENT_SECRET: FAKE_CLIENT_SECRET })).not.toThrow();
  });

  it('a startup error never echoes the secret', () => {
    const bad = `${FAKE_CLIENT_SECRET} with space`;
    try {
      resolveHttpConfig({ CONDUIT_S2S_SECRET: FAKE_S2S_SECRET, AUTH_MODE: 'env', UNITRENDS_UNIVIEW_CLIENT_ID: FAKE_CLIENT_ID, UNITRENDS_UNIVIEW_CLIENT_SECRET: bad });
      expect.unreachable();
    } catch (err) {
      expect((err as Error).message).not.toContain(FAKE_CLIENT_SECRET);
    }
  });

  it('rejects unknown AUTH_MODE', () => {
    expect(() => resolveHttpConfig({ CONDUIT_S2S_SECRET: FAKE_S2S_SECRET, AUTH_MODE: 'gatway' })).toThrow(/AUTH_MODE/);
  });

  it.each([' gateway', 'GATEWAY', '\tGateway\n'])('padded/cased AUTH_MODE %j is gateway at startup and per request', (raw) => {
    expect(resolveHttpConfig({ CONDUIT_S2S_SECRET: FAKE_S2S_SECRET, AUTH_MODE: raw }).authMode).toBe('gateway');
    process.env.AUTH_MODE = raw;
    process.env.UNITRENDS_UNIVIEW_CLIENT_ID = FAKE_ENV_CLIENT_ID;
    process.env.UNITRENDS_UNIVIEW_CLIENT_SECRET = FAKE_ENV_CLIENT_SECRET;
    expect(isGatewayMode()).toBe(true);
    expect(() => resolveCredentials()).toThrow(/X-Unitrends-UniView-Client-ID/);
  });

  it('an unparseable AUTH_MODE at request time fails closed (treated as gateway)', () => {
    process.env.AUTH_MODE = 'gatway';
    process.env.UNITRENDS_UNIVIEW_CLIENT_ID = FAKE_ENV_CLIENT_ID;
    process.env.UNITRENDS_UNIVIEW_CLIENT_SECRET = FAKE_ENV_CLIENT_SECRET;
    expect(() => resolveCredentials()).toThrow(/X-Unitrends-UniView-Client-ID/);
  });
});

describe('HTTP transport', () => {
  it('/health is open and reveals no credentials', async () => {
    const port = await listen();
    const res = await realFetch(`http://127.0.0.1:${port}/health`);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(JSON.parse(body)).toMatchObject({ status: 'ok', mode: 'gateway' });
    expect(body).not.toContain(FAKE_CLIENT_SECRET);
  });

  it('answers 400 to a request target that does not parse as a URL (no unhandled rejection)', async () => {
    const port = await listen();
    // new URL('//h:99999/', base) throws: a scheme-relative target with an out-of-range port.
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port, path: '//h:99999/', method: 'GET', timeout: 2_000 }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('timeout', () => req.destroy(new Error('no response: the handler crashed')));
      req.on('error', reject);
      req.end();
    });
    expect(status).toBe(400);
    // The server is still up afterwards.
    expect((await realFetch(`http://127.0.0.1:${port}/health`)).status).toBe(200);
  });

  it('rejects /mcp without a valid S2S header', async () => {
    const port = await listen();
    expect((await post(port, listTools, gatewayHeaders)).status).toBe(401);
    expect((await post(port, listTools, { ...gatewayHeaders, 'x-gateway-s2s': mint('wrong-secret-wrong-secret-wrong-secret') })).status).toBe(401);
    expect((await post(port, listTools, { ...gatewayHeaders, 'x-gateway-s2s': mint(FAKE_S2S_SECRET, Math.floor(Date.now() / 1000) - 3600) })).status).toBe(401);
  });

  it('enforces MCP_ALLOWED_HOSTS', async () => {
    const port = await listen({ allowedHosts: new Set(['unitrends-uniview-mcp.internal']) });
    expect((await post(port, listTools, { ...gatewayHeaders, 'x-gateway-s2s': mint(FAKE_S2S_SECRET) })).status).toBe(403);
  });

  it('rejects bodies over 1 MiB with 413', async () => {
    const port = await listen();
    const big = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { pad: 'x'.repeat(1024 * 1024) } });
    // The server answers 413 and drops the socket; the client may see the 413 or an EPIPE/reset mid-upload.
    const outcome = await post(port, big, { ...gatewayHeaders, 'x-gateway-s2s': mint(FAKE_S2S_SECRET) }).then(
      (res) => res.status,
      (err: Error & { cause?: { code?: string } }) => err.cause?.code,
    );
    expect([413, 'EPIPE', 'ECONNRESET']).toContain(outcome);
  });

  it('rejects non-POST methods', async () => {
    const port = await listen();
    const res = await realFetch(`http://127.0.0.1:${port}/mcp`, { method: 'GET', headers: { 'x-gateway-s2s': mint(FAKE_S2S_SECRET) } });
    expect(res.status).toBe(405);
  });

  it.each([
    ['no credential headers', {}],
    ['client ID only', { 'x-unitrends-uniview-client-id': FAKE_CLIENT_ID }],
    ['client secret only', { 'x-unitrends-uniview-client-secret': FAKE_CLIENT_SECRET }],
    ['blank secret', { 'x-unitrends-uniview-client-id': FAKE_CLIENT_ID, 'x-unitrends-uniview-client-secret': '   ' }],
  ])('gateway mode answers 401 with %s, even when env credentials are set', async (_why, headers) => {
    process.env.UNITRENDS_UNIVIEW_CLIENT_ID = FAKE_ENV_CLIENT_ID;
    process.env.UNITRENDS_UNIVIEW_CLIENT_SECRET = FAKE_ENV_CLIENT_SECRET;
    const upstream = stubUniviewOnly();
    const port = await listen();
    const res = await post(port, callCustomers, { ...headers, 'x-gateway-s2s': mint(FAKE_S2S_SECRET) });
    expect(res.status).toBe(401);
    expect(await res.text()).toMatch(/X-Unitrends-UniView-Client-ID and X-Unitrends-UniView-Client-Secret/);
    expect(upstream).toEqual([]);
  });

  it('gateway mode exchanges the header credentials for a token and ignores env', async () => {
    process.env.AUTH_MODE = 'gateway';
    process.env.UNITRENDS_UNIVIEW_CLIENT_ID = FAKE_ENV_CLIENT_ID;
    process.env.UNITRENDS_UNIVIEW_CLIENT_SECRET = FAKE_ENV_CLIENT_SECRET;
    const upstream = stubUniviewOnly();
    const port = await listen();
    const headers = { ...gatewayHeaders, 'x-gateway-s2s': mint(FAKE_S2S_SECRET) };

    const list = (await (await post(port, listTools, headers)).json()) as RpcResult;
    expect(list.result.tools).toHaveLength(12);

    const call = (await (await post(port, callCustomers, headers)).json()) as RpcResult;
    expect(call.result.isError).toBeFalsy();
    expect(call.result.content?.[0].text).toContain('Contoso MSP');
    expect(upstream).toEqual([
      { url: TOKEN_URL, authorization: basicOf(FAKE_CLIENT_ID, FAKE_CLIENT_SECRET) },
      { url: 'https://public-api.backup.net/v1/customers', authorization: `Bearer ${FAKE_ACCESS_TOKEN}` },
    ]);
  });

  it('concurrent calls with different tenant credentials each get their own token', async () => {
    const tenants = Array.from({ length: 12 }, (_, i) => ({ id: `tenant-${i}`, secret: `tenant-secret-${i}-Lq9Zx2`, name: `Tenant ${i}` }));
    const tokenByBasic = new Map(tenants.map((t) => [basicOf(t.id, t.secret), `opaque-token-${t.id}`]));
    const nameByToken = new Map(tenants.map((t) => [`Bearer opaque-token-${t.id}`, t.name]));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input));
        if (url.hostname === '127.0.0.1') return realFetch(input, init);
        const authorization = new Headers(init?.headers).get('authorization') ?? '';
        // Random delay so requests interleave and any shared-credential bug shows up as a mismatch.
        await new Promise((r) => setTimeout(r, Math.random() * 25));
        if (url.href === TOKEN_URL) return tokenResponse(tokenByBasic.get(authorization) ?? 'UNKNOWN');
        return jsonResponse([{ id: 'c', name: nameByToken.get(authorization) ?? 'UNKNOWN' }]);
      }),
    );
    const port = await listen();

    const results = await Promise.all(
      tenants.map(async (t) => {
        const res = await post(port, callCustomers, {
          'x-unitrends-uniview-client-id': t.id,
          'x-unitrends-uniview-client-secret': t.secret,
          'x-gateway-s2s': mint(FAKE_S2S_SECRET),
        });
        return (await res.json()) as RpcResult;
      }),
    );

    results.forEach((r, i) => {
      expect(r.result.isError).toBeFalsy();
      expect(JSON.parse(r.result.content![0].text).data[0].name).toBe(tenants[i].name);
    });
  });

  it('starting in gateway mode locks the process out of env credentials', async () => {
    await listen();
    process.env.UNITRENDS_UNIVIEW_CLIENT_ID = FAKE_ENV_CLIENT_ID;
    process.env.UNITRENDS_UNIVIEW_CLIENT_SECRET = FAKE_ENV_CLIENT_SECRET;
    expect(() => resolveCredentials()).toThrow(/X-Unitrends-UniView-Client-ID/);
  });

  describe('X-Conduit-Tool-Tiers (reduce-only)', () => {
    async function listWith(port: number, extra: Record<string, string>): Promise<string[]> {
      const res = await post(port, listTools, { ...gatewayHeaders, 'x-gateway-s2s': mint(FAKE_S2S_SECRET), ...extra });
      expect(res.status).toBe(200);
      return ((await res.json()) as RpcResult).result.tools!.map((t) => t.name);
    }

    it('absent header or "read" exposes all 12 read tools', async () => {
      const port = await listen();
      expect(await listWith(port, {})).toHaveLength(12);
      expect(await listWith(port, { 'x-conduit-tool-tiers': 'read' })).toHaveLength(12);
      expect(await listWith(port, { 'x-conduit-tool-tiers': 'READ, write, admin' })).toHaveLength(12);
    });

    it('an empty or non-read header exposes zero tools and blocks calls', async () => {
      const upstream = stubUniviewOnly();
      const port = await listen();
      expect(await listWith(port, { 'x-conduit-tool-tiers': '' })).toEqual([]);
      expect(await listWith(port, { 'x-conduit-tool-tiers': 'write,admin' })).toEqual([]);
      const res = (await (await post(port, callCustomers, { ...gatewayHeaders, 'x-gateway-s2s': mint(FAKE_S2S_SECRET), 'x-conduit-tool-tiers': '' })).json()) as RpcResult;
      expect(res.result.isError).toBe(true);
      expect(res.result.content?.[0].text).toBe('Error: Unknown tool: unitrends_uniview_customers_list');
      expect(upstream).toEqual([]);
    });
  });
});
