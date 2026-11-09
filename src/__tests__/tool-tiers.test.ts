import { describe, expect, it } from 'vitest';
import { DEFAULT_TIERS, narrowTiers, parseToolTiers } from '../config.js';
import { ALL_TOOL_DEFS, buildToolset, pickDeclaredArgs } from '../tools/index.js';
import { textOf } from './helpers.js';

describe('tool tiers', () => {
  it('exposes exactly 12 tools, all read tier, all read-only annotated', () => {
    expect(ALL_TOOL_DEFS).toHaveLength(12);
    for (const d of ALL_TOOL_DEFS) {
      expect(d.tier, d.tool.name).toBe('read');
      expect(d.tool.annotations, d.tool.name).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
    }
  });

  it('names are unique and unitrends_uniview_<area>_<action>', () => {
    const names = ALL_TOOL_DEFS.map((d) => d.tool.name);
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n).toMatch(/^unitrends_uniview_[a-z0-9]+(_[a-z0-9]+)+$/);
  });

  it('no tool input accepts a base URL or host', () => {
    for (const d of ALL_TOOL_DEFS) {
      const keys = Object.keys(d.tool.inputSchema.properties ?? {});
      expect(keys.filter((k) => /url|host|base/i.test(k)), d.tool.name).toEqual([]);
      expect(d.tool.inputSchema.additionalProperties, d.tool.name).toBe(false);
    }
  });

  it('defaults to read', () => {
    expect([...DEFAULT_TIERS]).toEqual(['read']);
    expect([...parseToolTiers(undefined)]).toEqual(['read']);
    expect([...parseToolTiers('  ')]).toEqual(['read']);
    expect(buildToolset(parseToolTiers(undefined)).tools).toHaveLength(12);
  });

  it('rejects unknown tier names loudly', () => {
    expect(() => parseToolTiers('read,write')).toThrow(/Invalid UNITRENDS_UNIVIEW_TOOL_TIERS/);
  });

  it('the tier header can only narrow; empty narrows to nothing', () => {
    const configured = parseToolTiers('read');
    expect([...narrowTiers(configured, undefined)]).toEqual(['read']);
    expect([...narrowTiers(configured, 'read,admin')]).toEqual(['read']);
    expect([...narrowTiers(configured, '')]).toEqual([]);
    expect([...narrowTiers(configured, 'write')]).toEqual([]);
    expect(buildToolset(narrowTiers(configured, '')).tools).toEqual([]);
  });

  it('a tool outside the enabled tiers is indistinguishable from an unknown one', async () => {
    const res = await buildToolset(new Set()).dispatch('unitrends_uniview_customers_list', {});
    expect(res.isError).toBe(true);
    expect(textOf(res)).toBe('Error: Unknown tool: unitrends_uniview_customers_list');
  });

  it('every Spanning tool warns that it can return personal data (emails)', () => {
    const spanning = ALL_TOOL_DEFS.filter((d) => d.tool.name.includes('_spanning_'));
    expect(spanning.map((d) => d.tool.name).sort()).toEqual([
      'unitrends_uniview_spanning_domain_users_list',
      'unitrends_uniview_spanning_domain_users_list_v1',
      'unitrends_uniview_spanning_domains_list',
      'unitrends_uniview_spanning_domains_list_v1',
    ]);
    for (const { tool } of spanning) {
      expect(tool.description, tool.name).toMatch(/personal data/i);
      expect(tool.description, tool.name).toMatch(/email/i);
    }
  });

  it('agent tool does not suggest comparing against appliance versions', () => {
    const tool = ALL_TOOL_DEFS.find((d) => d.tool.name === 'unitrends_uniview_agent_latest_get')!.tool;
    expect(tool.description).not.toMatch(/appliance/i);
  });

  it('BackupIQ alerts require type, as the vendor spec does', () => {
    const tool = ALL_TOOL_DEFS.find((d) => d.tool.name === 'unitrends_uniview_backupiq_alerts_list')!.tool;
    expect(tool.inputSchema.required).toEqual(['type']);
  });
});

describe('argument forwarding', () => {
  it('drops undeclared arguments before the handler runs', () => {
    const tool = ALL_TOOL_DEFS.find((d) => d.tool.name === 'unitrends_uniview_spanning_domain_users_list')!.tool;
    expect(pickDeclaredArgs(tool, { domain_id: 'd1', baseUrl: 'https://evil.example.net', extra: 2 })).toEqual({ domain_id: 'd1' });
    expect(pickDeclaredArgs(tool, ['nope'])).toEqual({});
  });
});
