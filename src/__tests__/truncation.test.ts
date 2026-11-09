import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderSafe } from '../redact.js';
import { getDefaultToolset } from '../tools/index.js';
import { api, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, mockUniview, pageResponse, textOf } from './helpers.js';

const CAP = 2_000;
const PAGING = { page_number: 1, page_size: 200, total_records: 1234, total_pages: 7 };

function backups(n: number) {
  return Array.from({ length: n }, (_, i) => ({ asset_tag: 'APPL-1', asset_key: `key-${i}`, status: 'Failed', start_time: '2026-11-01T00:00:00Z' }));
}

describe('truncation keeps pagination intact', () => {
  it('shrinks data and keeps the paging object', () => {
    const body = { data: backups(200), paging: PAGING };
    const out = renderSafe(body, CAP);
    expect(out.length).toBeLessThanOrEqual(CAP);
    const parsed = JSON.parse(out);
    expect(parsed).toMatchObject({ paging: PAGING, truncated: true, total_items_in_page: 200 });
    expect(parsed.returned_items).toBeGreaterThan(0);
    expect(parsed.returned_items).toBeLessThan(200);
    expect(parsed.data).toEqual(body.data.slice(0, parsed.returned_items));
    expect(parsed.truncation_hint).toMatch(/page_size/);
  });

  it('fits as many items as the cap allows (one more would not fit)', () => {
    const body = { data: backups(200), paging: PAGING };
    const parsed = JSON.parse(renderSafe(body, CAP));
    const oneMore = { ...parsed, data: body.data.slice(0, parsed.returned_items + 1), returned_items: parsed.returned_items + 1 };
    expect(JSON.stringify(oneMore).length).toBeGreaterThan(CAP);
  });

  it('leaves pages under the cap unchanged', () => {
    const body = { data: backups(3), paging: PAGING };
    expect(renderSafe(body, CAP)).toBe(JSON.stringify(body));
  });

  it('redacts before measuring, so secrets in items never reach the output', () => {
    const body = { data: Array.from({ length: 100 }, (_, i) => ({ id: `k${i}`, note: `leaked ${FAKE_CLIENT_SECRET}` })), paging: PAGING };
    const out = renderSafe(body, CAP, [FAKE_CLIENT_SECRET]);
    expect(out).not.toContain(FAKE_CLIENT_SECRET);
    expect(JSON.parse(out)).toMatchObject({ paging: PAGING, truncated: true });
  });

  it('string-truncates responses whose data is not an array', () => {
    const out = renderSafe({ data: { users: [{ email: 'x'.repeat(CAP * 2) }] } }, CAP);
    expect(out).toMatch(/\[truncated: \d+ more characters omitted/);
  });
});

describe('truncation through a tool call', () => {
  beforeEach(() => {
    process.env.UNITRENDS_UNIVIEW_CLIENT_ID = FAKE_CLIENT_ID;
    process.env.UNITRENDS_UNIVIEW_CLIENT_SECRET = FAKE_CLIENT_SECRET;
    process.env.UNITRENDS_UNIVIEW_MAX_RESPONSE_CHARS = String(CAP);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.UNITRENDS_UNIVIEW_CLIENT_ID;
    delete process.env.UNITRENDS_UNIVIEW_CLIENT_SECRET;
    delete process.env.UNITRENDS_UNIVIEW_MAX_RESPONSE_CHARS;
  });

  it('a large backups page still returns the vendor paging totals', async () => {
    mockUniview([api(() => pageResponse(backups(500), { number: 1, size: 500, total: 1234 }))]);
    const res = await getDefaultToolset().dispatch('unitrends_uniview_backups_list', { page_size: 500 });
    expect(res.isError).toBeFalsy();
    const parsed = JSON.parse(textOf(res));
    expect(parsed).toMatchObject({ paging: { page_number: 1, page_size: 500, total_records: 1234, total_pages: 3 }, truncated: true, total_items_in_page: 500 });
  });
});
