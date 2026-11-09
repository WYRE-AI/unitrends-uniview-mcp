import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDefaultToolset } from '../tools/index.js';
import { api, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, jsonResponse, mockUniview, pageResponse, textOf } from './helpers.js';

/**
 * One row per endpoint in the published UniView OpenAPI spec (12 GETs): the
 * tool, the arguments a model sends, and the exact upstream request. Query
 * pairs are compared as decoded (key, value) lists in order, so the deepObject
 * `include` param must use the bracket form `include[backups]=last`.
 */
type Row = { tool: string; args: Record<string, unknown>; path: string; query: Array<[string, string]> };

const CUSTOMER = 'd28a556c-d8de-48f9-8a64-90fdf03ec4d0';
const ASSET = '3f2b8a52-6a3c-4c1e-9d0a-6f5a0d1b2c3d';
const T0 = '2026-11-01T00:00:00Z';
const T1 = '2026-11-08T00:00:00Z';

const ROWS: Row[] = [
  {
    tool: 'unitrends_uniview_customers_list',
    args: { id: CUSTOMER, name: 'Contoso', order_by: 'name', order_direction: 'desc', page_number: 2, page_size: 10 },
    path: '/v1/customers',
    query: [['id', CUSTOMER], ['name', 'Contoso'], ['order_by', 'name'], ['order_direction', 'desc'], ['page_number', '2'], ['page_size', '10']],
  },
  {
    tool: 'unitrends_uniview_appliances_list',
    args: {
      customer_id: CUSTOMER,
      asset_tag: 'APPL-1',
      name: 'recovery',
      is_online: false,
      total_mb_size_from: 1000,
      total_mb_size_to: 9000,
      total_mb_free_from: 0,
      total_mb_free_to: 500,
      version: '10.8',
      helix_status: 'AutoUpdate',
      order_by: 'total_mb_free',
      order_direction: 'asc',
      page_number: 1,
      page_size: 50,
    },
    path: '/v1/appliances',
    query: [
      ['customer_id', CUSTOMER],
      ['asset_tag', 'APPL-1'],
      ['name', 'recovery'],
      ['is_online', 'false'],
      ['total_mb_size_from', '1000'],
      ['total_mb_size_to', '9000'],
      ['total_mb_free_from', '0'],
      ['total_mb_free_to', '500'],
      ['version', '10.8'],
      ['helix_status', 'AutoUpdate'],
      ['order_by', 'total_mb_free'],
      ['order_direction', 'asc'],
      ['page_number', '1'],
      ['page_size', '50'],
    ],
  },
  {
    tool: 'unitrends_uniview_backups_list',
    args: {
      customer_id: CUSTOMER,
      asset_tag: 'APPL-1',
      asset_key: ASSET,
      start_time_from: T0,
      start_time_to: T1,
      complete_time_from: '2026-11-01',
      complete_time_to: '2026-11-08T12:30:00+02:00',
      size_from: 0,
      size_to: 2048,
      type: 'Incremental',
      status: 'Failed',
      replication_status: 'Unknown',
      order_by: 'complete_time',
      order_direction: 'desc',
      page_number: 3,
      page_size: 100,
    },
    path: '/v1/backups',
    query: [
      ['customer_id', CUSTOMER],
      ['asset_tag', 'APPL-1'],
      ['asset_key', ASSET],
      ['start_time_from', T0],
      ['start_time_to', T1],
      ['complete_time_from', '2026-11-01'],
      ['complete_time_to', '2026-11-08T12:30:00+02:00'],
      ['size_from', '0'],
      ['size_to', '2048'],
      ['type', 'Incremental'],
      ['status', 'Failed'],
      ['replication_status', 'Unknown'],
      ['order_by', 'complete_time'],
      ['order_direction', 'desc'],
      ['page_number', '3'],
      ['page_size', '100'],
    ],
  },
  {
    tool: 'unitrends_uniview_backupiq_alerts_list',
    args: {
      type: 'job',
      severity: 'critical',
      is_muted: 'all',
      is_dismissed: false,
      customer_id: CUSTOMER,
      customer_name: 'Contoso',
      asset_tag: 'APPL-1',
      appliance_name: 'recovery',
      asset_name: 'sql01',
      asset_key: ASSET,
      job_name: 'Nightly',
      job_type: 'Backup',
      order_by: 'severity',
      order_direction: 'desc',
      created_time_direction: 'asc',
      page_number: 1,
      page_size: 20,
    },
    path: '/v1/backupiq/alerts',
    query: [
      ['type', 'job'],
      ['severity', 'critical'],
      ['is_muted', 'all'],
      ['is_dismissed', 'false'],
      ['customer_id', CUSTOMER],
      ['customer_name', 'Contoso'],
      ['asset_tag', 'APPL-1'],
      ['appliance_name', 'recovery'],
      ['asset_name', 'sql01'],
      ['asset_key', ASSET],
      ['job_name', 'Nightly'],
      ['job_type', 'Backup'],
      ['order_by', 'severity'],
      ['order_direction', 'desc'],
      ['created_time_direction', 'asc'],
      ['page_number', '1'],
      ['page_size', '20'],
    ],
  },
  {
    tool: 'unitrends_uniview_assets_list',
    args: {
      customer_id: CUSTOMER,
      asset_tag: 'APPL-1',
      name: 'sql',
      type: 'Windows',
      ip: '10.0.0.5',
      mac: '00:11:22:33:44:55',
      key: ASSET,
      include: { backups: 'last', links: 'all' },
      order_by: 'name',
      order_direction: 'asc',
      page_number: 1,
      page_size: 5,
    },
    path: '/v1/assets',
    query: [
      ['customer_id', CUSTOMER],
      ['asset_tag', 'APPL-1'],
      ['name', 'sql'],
      ['type', 'Windows'],
      ['ip', '10.0.0.5'],
      ['mac', '00:11:22:33:44:55'],
      ['key', ASSET],
      ['include[backups]', 'last'],
      ['include[links]', 'all'],
      ['order_by', 'name'],
      ['order_direction', 'asc'],
      ['page_number', '1'],
      ['page_size', '5'],
    ],
  },
  {
    tool: 'unitrends_uniview_epb_assets_list',
    args: { id: 'epb-asset-7', name: 'laptop', customer_id: CUSTOMER, order_by: 'storageUsedBytes', order_direction: 'desc', page_number: 1, page_size: 25 },
    path: '/api/epb/v1/assets',
    query: [['id', 'epb-asset-7'], ['name', 'laptop'], ['customer_id', CUSTOMER], ['order_by', 'storageUsedBytes'], ['order_direction', 'desc'], ['page_number', '1'], ['page_size', '25']],
  },
  {
    tool: 'unitrends_uniview_spanning_domains_list',
    args: { include: { users: 'false' }, order_by: 'number_of_users', order_direction: 'desc', page_number: 1, page_size: 10 },
    path: '/v2/spanning/domains',
    query: [['include[users]', 'false'], ['order_by', 'number_of_users'], ['order_direction', 'desc'], ['page_number', '1'], ['page_size', '10']],
  },
  {
    tool: 'unitrends_uniview_spanning_domain_users_list',
    args: { domain_id: 'contoso.onmicrosoft.com', page_number: 2, page_size: 100 },
    path: '/v2/spanning/domains/contoso.onmicrosoft.com/users',
    query: [['page_number', '2'], ['page_size', '100']],
  },
  {
    tool: 'unitrends_uniview_spanning_domains_list_v1',
    args: { include: { users: 'true' }, order_by: 'name', page_size: 10 },
    path: '/v1/spanning/domains',
    query: [['include[users]', 'true'], ['order_by', 'name'], ['page_size', '10']],
  },
  {
    tool: 'unitrends_uniview_spanning_domain_users_list_v1',
    args: { domain_id: 'dom-123', page_number: 1 },
    path: '/v1/spanning/domains/dom-123/users',
    query: [['page_number', '1']],
  },
  {
    tool: 'unitrends_uniview_entra_domains_list',
    args: { order_by: 'mapped_customer_name', order_direction: 'asc', page_number: 1, page_size: 50 },
    path: '/v1/entra/domains',
    query: [['order_by', 'mapped_customer_name'], ['order_direction', 'asc'], ['page_number', '1'], ['page_size', '50']],
  },
  { tool: 'unitrends_uniview_agent_latest_get', args: {}, path: '/v1/agents/latest', query: [] },
  // Spanning domain lists leave the embedded users (emails) out unless the caller opts in.
  { tool: 'unitrends_uniview_spanning_domains_list', args: {}, path: '/v2/spanning/domains', query: [['include[users]', 'false']] },
  { tool: 'unitrends_uniview_spanning_domains_list_v1', args: {}, path: '/v1/spanning/domains', query: [['include[users]', 'false']] },
  { tool: 'unitrends_uniview_spanning_domains_list', args: { include: { users: 'true' } }, path: '/v2/spanning/domains', query: [['include[users]', 'true']] },
];

beforeEach(() => {
  process.env.UNITRENDS_UNIVIEW_CLIENT_ID = FAKE_CLIENT_ID;
  process.env.UNITRENDS_UNIVIEW_CLIENT_SECRET = FAKE_CLIENT_SECRET;
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.UNITRENDS_UNIVIEW_CLIENT_ID;
  delete process.env.UNITRENDS_UNIVIEW_CLIENT_SECRET;
});

describe('every endpoint sends exactly the documented request', () => {
  it('covers all 12 tools', () => {
    expect([...new Set(ROWS.map((r) => r.tool))].sort()).toEqual(getDefaultToolset().tools.map((t) => t.name).sort());
  });

  it.each(ROWS)('$tool -> GET $path', async (row) => {
    const { apiCalls } = mockUniview([api(() => jsonResponse([]))]);
    const res = await getDefaultToolset().dispatch(row.tool, row.args);
    expect(res.isError, textOf(res)).toBeFalsy();
    expect(apiCalls()).toHaveLength(1);
    const call = apiCalls()[0];
    expect(call.method).toBe('GET');
    expect(call.url.origin).toBe('https://public-api.backup.net');
    expect(call.url.pathname).toBe(row.path);
    expect([...call.url.searchParams.entries()]).toEqual(row.query);
  });
});

describe('pagination is passed through, never auto-paged', () => {
  it('forwards page_number/page_size, makes exactly one call, and surfaces the Paging-* headers', async () => {
    const items = Array.from({ length: 10 }, (_, i) => ({ id: `c${i}`, name: `Customer ${i}` }));
    const { apiCalls } = mockUniview([api(() => pageResponse(items, { number: 2, size: 10, total: 95 }))]);
    const res = await getDefaultToolset().dispatch('unitrends_uniview_customers_list', { page_number: 2, page_size: 10 });
    expect(apiCalls()).toHaveLength(1);
    expect(apiCalls()[0].url.search).toBe('?page_number=2&page_size=10');
    expect(JSON.parse(textOf(res))).toEqual({ data: items, paging: { page_number: 2, page_size: 10, total_records: 95, total_pages: 10 } });
  });

  it('sends no paging params when the caller omits them (vendor defaults apply)', async () => {
    const { apiCalls } = mockUniview([api(() => jsonResponse([]))]);
    await getDefaultToolset().dispatch('unitrends_uniview_appliances_list', {});
    expect(apiCalls()[0].url.search).toBe('');
  });

  it('omits paging when the vendor sends no Paging-* headers', async () => {
    const latest = { version: '3.0.19', downloadLocation: 'https://download.backup.net/3.0.19/appliance-agent.tar.gz', checksumAlgorithm: 'SHA256' };
    mockUniview([api(() => jsonResponse(latest))]);
    const res = await getDefaultToolset().dispatch('unitrends_uniview_agent_latest_get', {});
    expect(JSON.parse(textOf(res))).toEqual({ data: latest });
  });

  it('caps page_size at 1000', async () => {
    const { apiCalls } = mockUniview([api(() => jsonResponse([]))]);
    await getDefaultToolset().dispatch('unitrends_uniview_backups_list', { page_size: 50_000 });
    expect(apiCalls()[0].url.searchParams.get('page_size')).toBe('1000');
  });

  it('caps page_number at the int32 maximum the spec allows', async () => {
    const { apiCalls } = mockUniview([api(() => jsonResponse([]))]);
    await getDefaultToolset().dispatch('unitrends_uniview_backups_list', { page_number: 3_000_000_000 });
    expect(apiCalls()[0].url.searchParams.get('page_number')).toBe('2147483647');
  });

  it('every page_size schema advertises the cap', () => {
    for (const tool of getDefaultToolset().tools) {
      const props = tool.inputSchema.properties as Record<string, { minimum?: number; maximum?: number }>;
      if (props.page_size) expect(props.page_size, tool.name).toMatchObject({ minimum: 1, maximum: 1000 });
      if (props.page_number) expect(props.page_number, tool.name).toMatchObject({ minimum: 1, maximum: 2147483647 });
    }
  });
});

describe('argument validation (rejected before any request)', () => {
  it.each([
    ['unitrends_uniview_customers_list', { order_by: 'created' }, /order_by.*one of: id, name/],
    ['unitrends_uniview_customers_list', { order_direction: 'up' }, /order_direction.*asc, desc/],
    ['unitrends_uniview_backups_list', { status: 'failed' }, /status.*Successful, Warning, Failed, InProgress, Unknown/],
    ['unitrends_uniview_backups_list', { replication_status: 'Warning' }, /replication_status/],
    ['unitrends_uniview_appliances_list', { helix_status: 'On' }, /helix_status/],
    ['unitrends_uniview_backupiq_alerts_list', { type: 'job', severity: 'info' }, /severity.*alarm, critical, warning/],
    ['unitrends_uniview_backupiq_alerts_list', { type: 'job', is_muted: true }, /is_muted/],
    ['unitrends_uniview_backupiq_alerts_list', {}, /"type" is required/],
    ['unitrends_uniview_backupiq_alerts_list', { type: 'other' }, /type.*alert, job, conditional, helix/],
    ['unitrends_uniview_customers_list', { id: 'not-a-uuid' }, /id.*UUID/],
    ['unitrends_uniview_backups_list', { asset_key: '3f2b8a52' }, /asset_key.*UUID/],
    ['unitrends_uniview_backups_list', { start_time_from: 'yesterday' }, /start_time_from.*ISO 8601/],
    ['unitrends_uniview_backups_list', { size_from: -1 }, /size_from.*at least 0/],
    ['unitrends_uniview_backups_list', { size_from: 1.5 }, /size_from.*integer/],
    ['unitrends_uniview_appliances_list', { total_mb_size_to: 1e21 }, /total_mb_size_to.*integer/],
    ['unitrends_uniview_backups_list', { size_to: 2 ** 53 }, /size_to.*integer/],
    ['unitrends_uniview_customers_list', { page_size: 0 }, /page_size.*at least 1/],
    ['unitrends_uniview_customers_list', { page_number: 0 }, /page_number.*at least 1/],
    ['unitrends_uniview_appliances_list', { is_online: 'yes' }, /is_online.*true or false/],
    ['unitrends_uniview_assets_list', { include: { backups: 'all' } }, /include\.backups.*last/],
    ['unitrends_uniview_assets_list', { include: { secrets: 'all' } }, /include.*backups, links/],
    ['unitrends_uniview_assets_list', { include: 'backups' }, /include.*object/],
    ['unitrends_uniview_spanning_domains_list', { include: { users: false } }, /include\.users/],
  ])('%s %j', async (tool, args, message) => {
    const { calls } = mockUniview([api(() => jsonResponse([]))]);
    const res = await getDefaultToolset().dispatch(tool, args);
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(message);
    expect(calls).toHaveLength(0);
  });

  it('drops undeclared arguments (no base URL or host can be smuggled in)', async () => {
    const { apiCalls } = mockUniview([api(() => jsonResponse([]))]);
    await getDefaultToolset().dispatch('unitrends_uniview_customers_list', { baseUrl: 'https://evil.example.net', host: 'evil', name: 'Contoso' });
    expect(apiCalls()).toHaveLength(1);
    expect(apiCalls()[0].url.href).toBe('https://public-api.backup.net/v1/customers?name=Contoso');
  });
});

describe('path parameter safety (domain_id)', () => {
  const USERS = 'unitrends_uniview_spanning_domain_users_list';

  it.each(['..', '.', '../../v1/customers', 'a/b', 'a\\b', '%2e%2e', 'a%2Fb', 'a%5cb', 'x\u0000y', 'x\ny', '', '   ', 'x'.repeat(257)])(
    'rejects %j without any request',
    async (domainId) => {
      const { calls } = mockUniview([api(() => jsonResponse({}))]);
      const res = await getDefaultToolset().dispatch(USERS, { domain_id: domainId });
      expect(res.isError).toBe(true);
      expect(textOf(res)).toMatch(/domain_id/);
      expect(calls).toHaveLength(0);
    },
  );

  it('rejects a non-string domain_id', async () => {
    const { calls } = mockUniview();
    const res = await getDefaultToolset().dispatch(USERS, { domain_id: 42 });
    expect(res.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it('percent-encodes reserved characters so the ID stays one path segment', async () => {
    const { apiCalls } = mockUniview([api(() => jsonResponse({ users: [], archivedUsers: [] }))]);
    const res = await getDefaultToolset().dispatch(USERS, { domain_id: 'a b?c#d&e' });
    expect(res.isError, textOf(res)).toBeFalsy();
    expect(apiCalls()[0].url.pathname).toBe('/v2/spanning/domains/a%20b%3Fc%23d%26e/users');
    expect(apiCalls()[0].url.search).toBe('');
  });
});
