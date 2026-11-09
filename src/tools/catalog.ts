/**
 * The 12 operations in the published UniView public API OpenAPI spec
 * (https://apidoc-public-api.backup.net/swagger/public_api-v1/swagger.json),
 * one tool each, all GET and all read tier. Parameter names, enums, and
 * required flags follow that spec; review changes against it line by line.
 */
import { endpointTool, type Endpoint, type Param, type StringParam } from './endpoint.js';
import type { ToolDef } from './types.js';

// ---- shared parameters ----------------------------------------------------

/**
 * The spec allows page_size up to int32 and documents no lower limit, so the
 * sidecar caps it at 1000 to keep a single response bounded.
 */
export const MAX_PAGE_SIZE = 1000;

/** The spec types page_number as int32. */
const MAX_INT32 = 2_147_483_647;

const paging: Record<string, Param> = {
  page_number: { type: 'integer', minimum: 1, maximum: MAX_INT32, description: 'Page number (1-based). Default 1. Read paging.total_pages in the response to know how many pages exist.' },
  page_size: { type: 'integer', minimum: 1, maximum: MAX_PAGE_SIZE, description: `Results per page (1-${MAX_PAGE_SIZE}; larger values are capped). Default 50.` },
};

const direction = (what = 'Sort direction'): StringParam => ({ type: 'string', enum: ['asc', 'desc'], description: `${what}.` });

function sorting(columns: readonly string[]): Record<string, Param> {
  return {
    order_by: { type: 'string', enum: columns, description: 'Field to sort by.' },
    order_direction: direction(),
  };
}

const uuid = (description: string): StringParam => ({ type: 'string', format: 'uuid', description });
const text = (description: string): StringParam => ({ type: 'string', description });
const dateTime = (description: string): StringParam => ({ type: 'string', format: 'date-time', description: `${description} (ISO 8601, e.g. 2026-11-01T00:00:00Z).` });
const megabytes = (description: string): Param => ({ type: 'integer', minimum: 0, description: `${description} in MB.` });

const customerId = uuid('Only this customer (UUID, from unitrends_uniview_customers_list).');
const applianceTag = text('Appliance ID (asset_tag), from unitrends_uniview_appliances_list.');
const assetKey = uuid('Unique identifier (UUID) of the protected asset.');

const PERSONAL_DATA = 'Returns personal data: Microsoft 365 / Google Workspace user email addresses and identifiers.';

/**
 * UniView embeds every user of every domain unless include[users]=false is
 * sent, which is personal data and can exceed the response caps for a large
 * MSP. So the sidecar sends include[users]=false unless the caller opts in.
 */
const SPANNING_INCLUDE: Param = {
  type: 'include',
  options: { users: ['true', 'false'] },
  defaults: { users: 'false' },
  description:
    'Per-domain user list. Left out by default (sent as include[users]=false). {"users": "true"} embeds every user of every domain, which is personal data and can be too large to return; prefer the domain users tool for one domain.',
};

const SPANNING_USERS_OPT_IN =
  'Users are left out by default; include {"users": "true"} embeds them, and the response then contains personal data: Microsoft 365 / Google Workspace user email addresses and identifiers.';

// ---- endpoints ------------------------------------------------------------

const ENDPOINTS: Endpoint[] = [
  {
    name: 'unitrends_uniview_customers_list',
    description:
      "List the MSP's customers visible to this UniView API credential (ID and name). Use the customer ID to filter the other tools. Visibility covers the whole UniView tenant that issued the credential.",
    path: '/v1/customers',
    query: {
      id: uuid('Only the customer with this ID (UUID).'),
      name: text('Customer name filter.'),
      ...sorting(['id', 'name']),
      ...paging,
    },
  },
  {
    name: 'unitrends_uniview_appliances_list',
    description:
      'List Unitrends backup appliances across customers: online state, version, attached storage size and free space (MB), and Helix status. Use is_online=false to find offline appliances, total_mb_free_to to find low storage.',
    path: '/v1/appliances',
    query: {
      customer_id: customerId,
      asset_tag: text('Appliance ID.'),
      name: text('Appliance name contains this text.'),
      is_online: { type: 'boolean', description: 'true = only online appliances, false = only offline appliances.' },
      total_mb_size_from: megabytes('Minimum attached storage size'),
      total_mb_size_to: megabytes('Maximum attached storage size'),
      total_mb_free_from: megabytes('Minimum free space on attached storage'),
      total_mb_free_to: megabytes('Maximum free space on attached storage'),
      version: text('Appliance version contains this text.'),
      helix_status: { type: 'string', enum: ['None', 'Agent', 'AutoUpdate', 'Unknown'], description: 'Helix status of the appliance.' },
      ...sorting(['asset_tag', 'customer_id', 'is_online', 'name', 'total_mb_free', 'total_mb_size', 'version']),
      ...paging,
    },
  },
  {
    name: 'unitrends_uniview_backups_list',
    description:
      'List backup jobs with their result and replication status across appliances. Use status=Failed (or Warning) to find failed backups, replication_status=Failed for failed replication, and the time filters to bound the window. Sizes are in MB.',
    path: '/v1/backups',
    query: {
      customer_id: customerId,
      asset_tag: applianceTag,
      asset_key: assetKey,
      start_time_from: dateTime('Earliest backup start time'),
      start_time_to: dateTime('Latest backup start time'),
      complete_time_from: dateTime('Earliest backup completion time'),
      complete_time_to: dateTime('Latest backup completion time'),
      size_from: megabytes('Minimum backup size'),
      size_to: megabytes('Maximum backup size'),
      type: text('Backup type, e.g. Full or Incremental.'),
      status: { type: 'string', enum: ['Successful', 'Warning', 'Failed', 'InProgress', 'Unknown'], description: 'Backup result.' },
      replication_status: { type: 'string', enum: ['Successful', 'Failed', 'Unknown'], description: 'Replication result for the backup.' },
      ...sorting(['asset_tag', 'customer_id', 'start_time', 'complete_time', 'size', 'type', 'status', 'replication_status', 'asset_key']),
      ...paging,
    },
  },
  {
    name: 'unitrends_uniview_backupiq_alerts_list',
    description:
      'List BackupIQ alerts (unresolved backup issues) across customers. type is required by UniView: alert, job, conditional, or helix. Muted alerts are excluded unless is_muted is true or all; dismissed and not-dismissed alerts are both returned unless is_dismissed is set.',
    path: '/v1/backupiq/alerts',
    query: {
      type: { type: 'string', required: true, enum: ['alert', 'job', 'conditional', 'helix'], description: 'Alert type (required).' },
      severity: { type: 'string', enum: ['alarm', 'critical', 'warning'], description: 'Alert severity.' },
      is_muted: { type: 'string', enum: ['false', 'true', 'all'], description: 'Muted alerts filter. Default false (muted alerts are hidden).' },
      is_dismissed: { type: 'boolean', description: 'true = only alerts dismissed in BackupIQ, false = only not dismissed. Omit for both.' },
      customer_id: customerId,
      customer_name: text('Customer name contains this text.'),
      asset_tag: applianceTag,
      appliance_name: text('Appliance name contains this text.'),
      asset_name: text('Asset name contains this text.'),
      asset_key: assetKey,
      job_name: text('Job name contains this text.'),
      job_type: text('Job type contains this text.'),
      ...sorting(['type', 'severity', 'customer_id', 'customer_name', 'asset_tag', 'appliance_name', 'asset_name', 'asset_key', 'job_name', 'job_type', 'is_dismissed']),
      created_time_direction: direction('Direction of the secondary sort on created_time'),
      ...paging,
    },
  },
  {
    name: 'unitrends_uniview_assets_list',
    description:
      'List protected assets (servers, VMs, databases) on Unitrends appliances: backup coverage per asset. Set include to {"backups": "last"} to add each asset\'s last backup, and {"links": "all"} for portal links.',
    path: '/v1/assets',
    query: {
      customer_id: customerId,
      asset_tag: applianceTag,
      name: text('Asset name contains this text.'),
      type: text('Asset type.'),
      ip: text('Asset IP address.'),
      mac: text('Asset MAC address.'),
      key: uuid('Unique identifier (UUID) of the asset.'),
      include: {
        type: 'include',
        options: { backups: ['last'], links: ['all'] },
        description: 'Extra data to include: {"backups": "last"} adds the last backup per asset, {"links": "all"} adds portal links. Sent as include[backups]=last&include[links]=all.',
      },
      ...sorting(['customer_id', 'asset_tag', 'name', 'type', 'ip', 'mac', 'key']),
      ...paging,
    },
  },
  {
    name: 'unitrends_uniview_epb_assets_list',
    description: 'List Endpoint Backup (EPB) protected devices: license type, storage used, status, OS, and customer.',
    path: '/api/epb/v1/assets',
    query: {
      id: text('Only the EPB asset with this ID.'),
      name: text('Asset name.'),
      customer_id: customerId,
      ...sorting(['name', 'licenseType', 'storageUsedBytes', 'status', 'customerName', 'oS', 'id']),
      ...paging,
    },
  },
  {
    name: 'unitrends_uniview_spanning_domains_list',
    description:
      'List Spanning SaaS backup tenants (Microsoft 365 and Google Workspace domains) with origin, mapped customer, user and license counts, and expiration. ' +
      `${SPANNING_USERS_OPT_IN} Preferred over the _v1 tool.`,
    path: '/v2/spanning/domains',
    query: { include: SPANNING_INCLUDE, ...sorting(['number_of_users', 'name']), ...paging },
  },
  {
    name: 'unitrends_uniview_spanning_domain_users_list',
    description: `List users in one Spanning domain with their last backup status and time, as active users and archived users. ${PERSONAL_DATA} Preferred over the _v1 tool.`,
    path: '/v2/spanning/domains/{domain_id}/users',
    pathParams: { domain_id: 'Spanning domain/tenant ID, from unitrends_uniview_spanning_domains_list.' },
    query: { ...paging },
  },
  {
    name: 'unitrends_uniview_spanning_domains_list_v1',
    description: `List Spanning SaaS backup domains in the older v1 shape. ${SPANNING_USERS_OPT_IN} Prefer unitrends_uniview_spanning_domains_list.`,
    path: '/v1/spanning/domains',
    query: { include: SPANNING_INCLUDE, ...sorting(['number_of_users', 'name']), ...paging },
  },
  {
    name: 'unitrends_uniview_spanning_domain_users_list_v1',
    description: `List users in one Spanning domain in the older v1 shape. ${PERSONAL_DATA} Prefer unitrends_uniview_spanning_domain_users_list.`,
    path: '/v1/spanning/domains/{domain_id}/users',
    pathParams: { domain_id: 'Spanning domain/tenant ID, from unitrends_uniview_spanning_domains_list.' },
    query: { ...paging },
  },
  {
    name: 'unitrends_uniview_entra_domains_list',
    description: 'List Microsoft Entra ID tenants protected through UniView, with the customer each is mapped to.',
    path: '/v1/entra/domains',
    query: { ...sorting(['name', 'mapped_customer_name']), ...paging },
  },
  {
    name: 'unitrends_uniview_agent_latest_get',
    description: 'Get the latest Unitrends backup agent package: version, download link, and checksum.',
    path: '/v1/agents/latest',
  },
];

export const CATALOG_TOOLS: readonly ToolDef[] = ENDPOINTS.map(endpointTool);
