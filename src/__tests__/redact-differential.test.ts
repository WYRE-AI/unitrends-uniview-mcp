import { describe, expect, it } from 'vitest';
import { REDACTED, redactText } from '../redact.js';
import { FAKE_ACCESS_TOKEN } from './helpers.js';

/**
 * The scanners in redact.ts replaced regexes that were quadratic on some V8
 * versions. These regexes are the original (pre-scanner) behaviour, kept
 * here as an oracle on small inputs only: the scanners must never redact
 * less than they did.
 */
const ORIGINAL_BEARER_BASIC = [
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi,
  /(?<=authorization["']?\s*[:=]\s*["']?)Basic\s+[A-Za-z0-9+/]+=*/gi,
];
const ORIGINAL_JWT = /\beyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*){2,4}/g;

/** The original redactText, plus every substring its patterns removed. */
function original(text: string): { out: string; removed: string[] } {
  const removed: string[] = [];
  let out = text;
  for (const pattern of [...ORIGINAL_BEARER_BASIC, ORIGINAL_JWT]) {
    for (const m of out.matchAll(pattern)) removed.push(m[0]);
    out = out.replace(pattern, REDACTED);
  }
  return { out, removed };
}

const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;

/** Deterministic PRNG (mulberry32) so a failure is reproducible. */
function rng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PIECES = [
  'Bearer', 'bearer', 'BEARER', 'xBearer', 'Basic', 'basic', 'BASIC', 'authorization', 'Authorization', 'AUTHORIZATION',
  'x-authorization', ' ', '  ', '\t', '\n', '\r\n', ' ', ' ', '　', '﻿', '"', "'", ':', '=', '==', '===',
  'abc', 'x/y+z', 'dXNlcjpwYXNz', '.', '-', '_', '~', ',', ';', '{', '}', '%', 'é', 'ſ', 'K', 'İ', '0', 'Z9',
  // Compound fragments, so full label + scheme + credential shapes come up often.
  'authorization: Basic ', 'Authorization="Basic ', "authorization ='basic\t", 'Authorization: Bearer ', 'Bearer ', 'Basic ',
  'a/b', '+/', 'q~r.s', 'u_v-w',
];
const JWT_PIECES = [FAKE_ACCESS_TOKEN, 'eyJ', 'eyJhbGciOiJIUzI1', '..', `${FAKE_ACCESS_TOKEN.split('.')[0]}.`];

function randomText(next: () => number, pieces: string[]): string {
  const n = 1 + Math.floor(next() * 14);
  let s = '';
  for (let i = 0; i < n; i++) s += pieces[Math.floor(next() * pieces.length)];
  return s;
}

const CORPUS = [
  'Authorization: Bearer abc.def-ghi',
  'Authorization: Basic dXNlcjpwYXNz==',
  'Authorization: Basic ab/cd+ef== next',
  'authorization="Basic dXNlcjpwYXNz"',
  "{'Authorization': 'Basic dXNlcjpwYXNz'}",
  '{"authorization" : "Basic dXNlcjpwYXNz"}',
  'AUTHORIZATION:\t\tBASIC dXNlcjpwYXNz=',
  'header authorization:\n Basic \n dXNlcjpwYXNz',
  'Basic Settings',
  'authorization: Basic',
  'authorization: Basic ===',
  'authorization:Basic x authorization:Basic y',
  'authorization: Basic authorization=Basic z',
  'Bearer',
  'Bearer ',
  'Bearer  \t\n token~+/=== tail',
  'xBearer token',
  '-Bearer token',
  'Bearer a.Bearer b',
  'Bearer Bearer Bearer',
  `curl -H "Authorization: Bearer ${FAKE_ACCESS_TOKEN}" https://x.test`,
  `id_token=${FAKE_ACCESS_TOKEN}&state=1`,
  ` \t`.repeat(200),
  `authorization:${' '.repeat(500)}Basic dXNlcjpwYXNz`,
  `Bearer${'　'.repeat(500)}tok`,
];

describe('redaction never covers less than the original regexes', () => {
  function expectAtLeastOriginal(text: string): void {
    const { out: before, removed } = original(text);
    const after = redactText(text);
    // Without a JWT anchor only the Bearer/Basic stage acts, and it must match exactly.
    if (!/eyJ/.test(text)) expect(after, JSON.stringify(text)).toBe(before);
    // The same text can also occur where the original left it (no label, say), so compare counts.
    for (const secret of removed) {
      expect(count(after, secret), `${JSON.stringify(text)} kept ${JSON.stringify(secret)}`).toBeLessThanOrEqual(count(before, secret));
    }
  }

  it.each(CORPUS.map((t) => [t]))('corpus: %j', (text) => {
    expectAtLeastOriginal(text);
  });

  it('fuzz: Bearer/Basic shapes match the original exactly', () => {
    const next = rng(0x5eed);
    for (let i = 0; i < 20_000; i++) expectAtLeastOriginal(randomText(next, PIECES));
  });

  it('fuzz: JWT shapes mixed in are still removed', () => {
    const next = rng(0xbeef);
    for (let i = 0; i < 20_000; i++) expectAtLeastOriginal(randomText(next, [...PIECES, ...JWT_PIECES]));
  });

  it('matches the JavaScript definition of \\s on every code unit', () => {
    for (let c = 0; c < 0x10000; c++) {
      const ch = String.fromCharCode(c);
      expect(redactText(`Bearer${ch}tok`) === REDACTED, `U+${c.toString(16)}`).toBe(/\s/.test(ch));
    }
  });
});
