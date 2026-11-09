#!/usr/bin/env node
// Spawns the built stdio server (dist/index.js) and checks the tool surface
// plus argument and credential handling. Makes no network call: the hosts are
// fixed, so the only tool calls made here are ones the server must refuse
// before any request (a path-traversal ID and a malformed client secret).
// Upstream round-trips are covered by the mocked tests in src/__tests__.
// Usage: npm run build && npm run smoke
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const CLIENT_ID = 'uniview-smoke-client-id';
const BAD_SECRET = 'smoke secret with spaces';

const EXPECTED = [
  'unitrends_uniview_agent_latest_get',
  'unitrends_uniview_appliances_list',
  'unitrends_uniview_assets_list',
  'unitrends_uniview_backupiq_alerts_list',
  'unitrends_uniview_backups_list',
  'unitrends_uniview_customers_list',
  'unitrends_uniview_entra_domains_list',
  'unitrends_uniview_epb_assets_list',
  'unitrends_uniview_spanning_domain_users_list',
  'unitrends_uniview_spanning_domain_users_list_v1',
  'unitrends_uniview_spanning_domains_list',
  'unitrends_uniview_spanning_domains_list_v1',
];

function fail(message) {
  console.error(`smoke-stdio: FAIL - ${message}`);
  process.exitCode = 1;
}

const textOf = (result) => result.content?.[0]?.text ?? '';

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ['dist/index.js'],
  env: { PATH: process.env.PATH ?? '', LOG_LEVEL: 'error', UNITRENDS_UNIVIEW_CLIENT_ID: CLIENT_ID, UNITRENDS_UNIVIEW_CLIENT_SECRET: BAD_SECRET },
});
const client = new Client({ name: 'smoke', version: '0.0.0' });

try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  if (tools.length !== EXPECTED.length) fail(`expected ${EXPECTED.length} tools, got ${tools.length}`);
  if (JSON.stringify(names) !== JSON.stringify(EXPECTED)) fail(`tool names differ: ${names.join(', ')}`);
  if (!tools.every((t) => t.annotations?.readOnlyHint === true && t.annotations?.destructiveHint === false)) fail('a tool is not annotated read-only');

  const traversal = await client.callTool({ name: 'unitrends_uniview_spanning_domain_users_list', arguments: { domain_id: '../../v1/customers' } });
  if (!traversal.isError || !/domain_id/.test(textOf(traversal))) fail(`path traversal was not refused: ${textOf(traversal).slice(0, 200)}`);

  const badSecret = await client.callTool({ name: 'unitrends_uniview_customers_list', arguments: {} });
  if (!badSecret.isError || !/client secret contains invalid characters/.test(textOf(badSecret))) fail(`malformed secret was not refused: ${textOf(badSecret).slice(0, 200)}`);
  if (textOf(badSecret).includes(BAD_SECRET)) fail('secret leaked into tool output');

  const unknown = await client.callTool({ name: 'unitrends_uniview_restore_queue', arguments: {} });
  if (!unknown.isError) fail('unknown tool did not error');

  if (!process.exitCode) console.log(`smoke-stdio: OK (${tools.length} read-only tools; traversal and malformed secret refused without a network call)`);
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
} finally {
  await client.close().catch(() => {});
}
