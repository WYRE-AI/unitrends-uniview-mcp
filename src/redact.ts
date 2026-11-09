/**
 * Output hygiene for anything returned to the model or written to logs.
 * Order matters: redact first, then truncate, so a secret straddling the
 * truncation boundary can never survive as a partial prefix.
 *
 * The client secret in use is removed by exact match; bearer tokens are
 * caught by exact match where known (client.ts) and by shape (Bearer/Basic
 * credentials, JWT and JWE compact serializations).
 */

export const REDACTED = '[REDACTED]';

/** Normalized (lower-case, no `_`/`-`) key names whose string values are credentials. */
const SENSITIVE_KEYS = new Set([
  'authorization',
  'clientsecret',
  'secret',
  'password',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'xunitrendsuniviewclientsecret',
]);

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEYS.has(key.toLowerCase().replace(/[_-]/g, ''));
}

/** Recursively replaces string values under credential-named keys. Returns a new value; the input is not mutated. */
export function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 64) return REDACTED;
  if (Array.isArray(value)) return value.map((v) => redactValue(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      out[key] = isSensitiveKey(key) && typeof v === 'string' && v.length > 0 ? REDACTED : redactValue(v, depth + 1);
    }
    return out;
  }
  return value;
}

const DOT = 0x2e;

/** Base64url characters plus ".": [A-Za-z0-9_.-]. */
function isTokenChar(c: number): boolean {
  return (c >= 0x61 && c <= 0x7a) || (c >= 0x41 && c <= 0x5a) || (c >= 0x30 && c <= 0x39) || c === 0x5f || c === 0x2d || c === DOT;
}

/** Index of the first "eyJ" inside text[from, to), or -1. Never looks past `to`. */
function findEyJ(text: string, from: number, to: number): number {
  for (let i = from; i + 3 <= to; i++) {
    if (text.charCodeAt(i) === 0x65 && text.charCodeAt(i + 1) === 0x79 && text.charCodeAt(i + 2) === 0x4a) return i;
  }
  return -1;
}

/**
 * Redacts JWT (3 segments) and JWE (5 segments; the encrypted-key segment may
 * be empty) compact serializations: an "eyJ" followed by at least 8
 * base64url characters, then 2 to 4 more dot-separated segments. No word
 * boundary is needed, so a token glued to other text, or to another token,
 * still matches; the text before its "eyJ" is kept.
 *
 * One forward pass, O(n): each maximal run of [A-Za-z0-9_.-] is scanned once
 * to record its segment bounds, then its segments are walked once by index
 * (each searched for "eyJ" at most once, only within itself). Every segment
 * that starts a token extends the redacted range, so tokens glued back to
 * back are covered in full. The regex this replaces,
 * \beyJ[...]{8,}(?:\.[...]*){2,4}, retried from every "eyJ" of a long run and
 * was quadratic on text such as "-eyJ-eyJ-eyJ...".
 */
function redactJwts(text: string): string {
  const out: string[] = [];
  let copied = 0; // text[0, copied) is already in `out`
  let i = 0;
  while (i < text.length) {
    if (!isTokenChar(text.charCodeAt(i))) {
      i++;
      continue;
    }
    const starts: number[] = [];
    const ends: number[] = [];
    let start = i;
    for (; i < text.length && isTokenChar(text.charCodeAt(i)); i++) {
      if (text.charCodeAt(i) === DOT) {
        starts.push(start);
        ends.push(i);
        start = i + 1;
      }
    }
    starts.push(start);
    ends.push(i);
    const last = starts.length - 1;
    let from = -1; // pending redaction is text[from, to)
    let to = -1;
    for (let k = 0; k + 2 <= last; k++) {
      const at = findEyJ(text, starts[k], ends[k]);
      if (at < 0 || ends[k] - at < 11) continue;
      if (at > to) {
        // Not inside the pending range: flush it and start a new one.
        if (from >= 0) {
          out.push(text.slice(copied, from), REDACTED);
          copied = to;
        }
        from = at;
      }
      to = ends[Math.min(k + 4, last)];
    }
    if (from >= 0) {
      out.push(text.slice(copied, from), REDACTED);
      copied = to;
    }
  }
  out.push(text.slice(copied));
  return out.join('');
}

/**
 * Linear by construction: each pattern starts at a literal, and its
 * quantified parts cover disjoint character classes, so a match attempt
 * consumes text no other attempt revisits.
 */
const TEXT_PATTERNS: RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi,
  // Basic only after an authorization label, so ordinary text ("Basic Settings") survives.
  /(?<=authorization["']?\s*[:=]\s*["']?)Basic\s+[A-Za-z0-9+/]+=*/gi,
];

/** Exact removal of any secrets known for this request, then pattern-based redaction. */
export function redactText(text: string, knownSecrets: readonly (string | undefined)[] = []): string {
  let out = text;
  for (const secret of knownSecrets) {
    if (secret && secret.length >= 4) out = out.split(secret).join(REDACTED);
  }
  for (const pattern of TEXT_PATTERNS) out = out.replace(pattern, REDACTED);
  return redactJwts(out);
}

export function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const omitted = text.length - maxChars;
  return `${text.slice(0, maxChars)}\n\n[truncated: ${omitted} more characters omitted. Narrow the query with filters or a smaller page_size.]`;
}

type Page = Record<string, unknown> & { data: unknown[] };

function isPage(value: unknown): value is Page {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Array.isArray((value as Page).data);
}

/** Largest n in [0, max] with fits(n), given fits(0) and that fits only turns false as n grows. */
function largestFitting(max: number, fits: (n: number) => boolean): number {
  let lo = 0;
  let hi = max;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * Fits a list page under the cap by dropping `data` items from the end while
 * keeping every other top-level field (`paging`), so the model can still
 * page. When not even the first item fits, that item is returned cut as text
 * in `truncated_item` instead of an empty page. Returns undefined when even
 * an empty `data` does not fit.
 *
 * The other fields and each item are serialized and redacted once, up front;
 * the binary search then only joins already-redacted slices. Redacting the
 * pieces separately matches redacting the whole text: they are joined by
 * JSON punctuation outside any string, which no redaction pattern (and no
 * token-shaped secret) crosses. `data` is written last.
 */
function shrinkPage(page: Page, maxChars: number, redact: (s: string) => string): string | undefined {
  const total = page.data.length;
  const fields = redact(JSON.stringify({ ...page, data: undefined })).slice(1, -1);
  const items = page.data.map((v) => redact(JSON.stringify(v) ?? 'null'));
  const wrap = (meta: Record<string, unknown>, n: number) =>
    `{${fields ? `${fields},` : ''}${JSON.stringify({ truncated: true, returned_items: n, total_items_in_page: total, ...meta }).slice(1, -1)},"data":[${items.slice(0, n).join(',')}]}`;
  const build = (n: number) =>
    wrap(
      {
        truncation_hint:
          `Only the first ${n} of ${total} items in this page fit in the response. Moving to the next page_number skips the rest: ` +
          `to see them, repeat this request with a smaller page_size (at most ${Math.max(n, 1)}).`,
      },
      n,
    );
  if (build(0).length > maxChars) return undefined;
  // Output length only grows with n, so binary-search the largest n that fits.
  const n = largestFitting(total - 1, (k) => build(k).length <= maxChars);
  if (n > 0 || total === 0) return build(n);

  // Not even one item fits: return the first one cut as text rather than an empty page.
  const first = items[0];
  const partial = (len: number) =>
    wrap(
      {
        truncation_hint:
          `The first of the ${total} items in this page is larger than the ${maxChars}-character response cap on its own, so ` +
          `truncated_item holds only the start of its JSON text (cut, not parseable). Narrow the query with filters to avoid it; ` +
          `moving to the next page_number skips the rest of this page.`,
        truncated_item: first.slice(0, len),
      },
      0,
    );
  if (partial(0).length > maxChars) return build(0);
  // Escaping never shortens text, so no prefix longer than maxChars can fit.
  return partial(largestFitting(Math.min(first.length, maxChars), (len) => partial(len).length <= maxChars));
}

/**
 * Serializes, redacts, then fits the cap. The single exit path for tool
 * output. Length is measured on the redacted text. An oversized list page is
 * shrunk structurally (paging kept); anything else is cut as text.
 */
export function renderSafe(value: unknown, maxChars: number, knownSecrets: readonly (string | undefined)[] = []): string {
  const redact = (text: string) => redactText(text, knownSecrets);
  if (typeof value === 'string') return truncate(redact(value), maxChars);
  const redacted = redactValue(value);
  const text = redact(JSON.stringify(redacted) ?? 'null');
  if (text.length <= maxChars) return text;
  return (isPage(redacted) && shrinkPage(redacted, maxChars, redact)) || truncate(text, maxChars);
}
