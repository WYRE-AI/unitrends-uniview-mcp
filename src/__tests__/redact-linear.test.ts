import { describe, expect, it } from 'vitest';
import { REDACTED, redactText, renderSafe } from '../redact.js';
import { FAKE_ACCESS_TOKEN, FAKE_CLIENT_SECRET } from './helpers.js';

/**
 * Redaction runs on caller-influenced text (vendor notes, error bodies, log
 * lines), so it must stay linear in the input length. Each case is probed on
 * a small input first so a quadratic implementation fails in about a second
 * instead of hanging the suite, then timed at ~1M and ~4M characters.
 */

const fill = (unit: string, n: number) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n);

function bestOf3(fn: () => void): number {
  let best = Infinity;
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now();
    fn();
    best = Math.min(best, performance.now() - t0);
  }
  return best;
}

function expectLinear(run: (n: number) => void): void {
  run(10_000); // warm up the JIT
  const probe = bestOf3(() => run(64_000));
  expect(probe, 'a 64K input took too long: super-linear').toBeLessThan(100);
  const t1 = bestOf3(() => run(1_000_000));
  const t4 = bestOf3(() => run(4_000_000));
  expect(t4, `4M took ${t4.toFixed(1)}ms`).toBeLessThan(500);
  expect(t4 / Math.max(t1, 1), `time(4M)/time(1M) = ${t4.toFixed(1)}/${t1.toFixed(1)}`).toBeLessThan(8);
}

const ADVERSARIAL: Array<[string, string]> = [
  ['-eyJ near-misses', '-eyJ'],
  ['eyJ near-misses', 'eyJ'],
  ['eyJ. near-misses', 'eyJ.'],
  ['chained JWT-shaped tokens', `${FAKE_ACCESS_TOKEN}.`],
  ['glued JWT-shaped tokens', FAKE_ACCESS_TOKEN],
  ['eyJ segments without enough dots', 'eyJaaaaaaaaaa.'],
  ['Bearer near-misses', 'Bearer '],
  ['Authorization: Basic near-misses', 'authorization: Basic '],
  ['authorization label without Basic', 'authorization: '],
  ['whitespace', ' \t'],
  ['non-ASCII whitespace', ' 　'],
  ['authorization label then whitespace', 'authorization:      \t\t\t\t      '],
  ['quoted label then whitespace', '"authorization" = "      '],
  ['Bearer then whitespace', 'Bearer            '],
];

/** Shapes that make a regex engine push one backtrack entry per character. */
const HUGE = 32_000_000;
const HUGE_INPUTS: Array<[string, () => string]> = [
  ['Bearer + token chars', () => `Bearer ${'a'.repeat(HUGE)}`],
  ['Bearer + whitespace + token', () => `Bearer${' '.repeat(HUGE)}tok`],
  ['Bearer token + padding', () => `Bearer tok${'='.repeat(HUGE)}`],
  ['Basic + token chars', () => `authorization: Basic ${'a'.repeat(HUGE)}`],
  ['label + whitespace + Basic', () => `authorization:${' '.repeat(HUGE)}Basic x`],
  ['whitespace', () => ' '.repeat(HUGE)],
  ['eyJ + base64url chars', () => `eyJ${'a'.repeat(HUGE)}`],
  ['dots', () => `eyJaaaaaaaaaa${'.'.repeat(HUGE)}`],
];

describe('redaction is linear time', () => {
  it.each(ADVERSARIAL)('redactText: %s', (_name, unit) => {
    expectLinear((n) => redactText(fill(unit, n), [FAKE_CLIENT_SECRET]));
  });

  it.each(ADVERSARIAL)('renderSafe (string and list page): %s', (_name, unit) => {
    expectLinear((n) => {
      renderSafe(fill(unit, n), 10_000, [FAKE_CLIENT_SECRET]);
      renderSafe({ data: [{ id: 'a', note: fill(unit, n / 2) }, { id: 'b', note: fill(unit, n / 2) }], paging: { page_number: 1 } }, 10_000);
    });
  });

  it.each(HUGE_INPUTS)('handles 32M characters without a stack overflow: %s', (_name, make) => {
    const text = make();
    const t0 = performance.now();
    expect(() => redactText(text)).not.toThrow();
    expect(performance.now() - t0).toBeLessThan(5_000);
  });

  it('shrinks a page of many items without re-redacting per step', () => {
    expectLinear((n) => {
      const item = { id: 'x', note: fill('-eyJ', 200) };
      const count = Math.floor(n / JSON.stringify(item).length);
      renderSafe({ data: Array.from({ length: count }, () => item), paging: { page_number: 1 } }, 50_000);
    });
  });
});

describe('JWT redaction stays complete', () => {
  const parts = FAKE_ACCESS_TOKEN.split('.');

  function expectNoTokenParts(out: string): void {
    for (const part of parts) expect(out).not.toContain(part);
  }

  it('redacts a JWT glued to preceding text, keeping the prefix', () => {
    expect(redactText(`abc${FAKE_ACCESS_TOKEN} end`)).toBe(`abc${REDACTED} end`);
  });

  it('redacts back-to-back JWTs with no separator', () => {
    const out = redactText(`t=${FAKE_ACCESS_TOKEN}${FAKE_ACCESS_TOKEN}${FAKE_ACCESS_TOKEN} end`);
    expect(out).toBe(`t=${REDACTED} end`);
  });

  it('redacts JWTs chained with dots', () => {
    const out = redactText(`${FAKE_ACCESS_TOKEN}.${FAKE_ACCESS_TOKEN}.${FAKE_ACCESS_TOKEN}.${FAKE_ACCESS_TOKEN}`);
    expectNoTokenParts(out);
    expect(out).toBe(REDACTED);
  });

  it('redacts a JWE whose encrypted-key segment is empty, glued after a JWT', () => {
    const jwe = 'eyJhbGciOiJkaXIiLCJlbmMiOiJBMjU2R0NNIn0..48V1_ALb6US04U3b.5eym8TW_c8SuK0ltJ3rpYIzOeDQz.XFBoMYUZodetZdvTiFvSkQ';
    expect(redactText(`a ${jwe} b`)).toBe(`a ${REDACTED} b`);
    expect(redactText(`a ${FAKE_ACCESS_TOKEN}${jwe} b`)).toBe(`a ${REDACTED} b`);
  });

  it('redacts JWTs inside JSON and query strings', () => {
    const out = redactText(JSON.stringify({ a: FAKE_ACCESS_TOKEN, url: `https://x.test/cb?id_token=${FAKE_ACCESS_TOKEN}&state=1` }));
    expectNoTokenParts(out);
    expect(out).toContain('&state=1');
  });

  it('leaves ordinary text untouched', () => {
    const text =
      'Basic Settings; eyJ alone; keyJar.x.y; https://download.backup.net/3.0.19/appliance-agent.tar.gz ' +
      '61c7bb1f1d41f2445061f2b3889e15d32fb3062126073104389db5a07be8a4e9 3f2b8a52-6a3c-4c1e-9d0a-6f5a0d1b2c3d';
    expect(redactText(text)).toBe(text);
  });
});

describe('a single item larger than the cap', () => {
  const PAGING = { page_number: 1, page_size: 2, total_records: 40, total_pages: 20 };

  it('returns a clearly marked text truncation of that item and keeps paging', () => {
    const big = { id: 'huge', note: `${'n'.repeat(20_000)} ${FAKE_ACCESS_TOKEN}` };
    const out = renderSafe({ data: [big, { id: 'small' }], paging: PAGING }, 2_000);
    expect(out.length).toBeLessThanOrEqual(2_000);
    const parsed = JSON.parse(out);
    expect(parsed).toMatchObject({ paging: PAGING, truncated: true, returned_items: 0, total_items_in_page: 2, data: [] });
    expect(parsed.truncated_item).toMatch(/^\{"id":"huge","note":"nnn/);
    expect(parsed.truncation_hint).toMatch(/larger than the 2000-character response cap/);
    expect(parsed.truncation_hint).not.toMatch(/at most/);
  });

  it('never leaks a secret through the truncated item', () => {
    const big = { id: 'huge', note: `${FAKE_CLIENT_SECRET} ${FAKE_ACCESS_TOKEN} ${'n'.repeat(20_000)}` };
    const out = renderSafe({ data: [big], paging: PAGING }, 2_000, [FAKE_CLIENT_SECRET]);
    expect(out).not.toContain(FAKE_CLIENT_SECRET);
    for (const part of FAKE_ACCESS_TOKEN.split('.')) expect(out).not.toContain(part);
    expect(JSON.parse(out).truncated_item).toContain(REDACTED);
  });
});
