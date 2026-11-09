/**
 * The one way this server talks to UniView (both the token endpoint and the
 * public API): redirect: "manual" with every 3xx treated as an error, a
 * timeout combined with the MCP caller's cancellation signal, and response
 * bodies bounded while streaming.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { requestTimeoutMs } from './config.js';
import { UniviewApiError } from './types.js';
import { VERSION } from './version.js';

export const USER_AGENT = `unitrends-uniview-mcp/${VERSION}`;

const callerSignal = new AsyncLocalStorage<AbortSignal>();

/** Runs fn with the MCP request's cancellation signal, so upstream calls abort when the client cancels or disconnects. */
export function runWithAbortSignal<T>(signal: AbortSignal | undefined, fn: () => T): T {
  return signal ? callerSignal.run(signal, fn) : fn();
}

/** Runs fn without any caller's cancellation signal: for work shared by several callers, which only its own timeout may end. */
export function runWithoutAbortSignal<T>(fn: () => T): T {
  return callerSignal.exit(fn);
}

function requestSignal(): AbortSignal {
  const timeout = AbortSignal.timeout(requestTimeoutMs());
  const caller = callerSignal.getStore();
  return caller ? AbortSignal.any([timeout, caller]) : timeout;
}

/**
 * fetch with redirect: "manual". Network failures, timeouts, and any 3xx
 * become UniviewApiError; `label` (e.g. "GET /v1/customers") names the call
 * in messages and never contains a credential.
 */
export async function fetchNoRedirect(url: URL, init: Omit<RequestInit, 'redirect' | 'signal'>, label: string): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, redirect: 'manual', signal: requestSignal() });
  } catch (err) {
    const aborted = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    throw new UniviewApiError(aborted ? `UniView ${label} timed out or was cancelled.` : `Could not reach UniView for ${label} (network error).`);
  }
  if ((res.status >= 300 && res.status < 400) || res.type === 'opaqueredirect') {
    await res.body?.cancel().catch(() => undefined);
    throw new UniviewApiError(`UniView answered ${label} with a redirect (HTTP ${res.status}); refusing to follow it.`, res.status);
  }
  return res;
}

/** Reads a response body as text, cancelling the stream as soon as it exceeds maxBytes. */
export async function readBoundedText(res: Response, maxBytes: number): Promise<string> {
  const tooLarge = () => new UniviewApiError(`UniView response exceeded ${maxBytes} bytes; narrow the query with filters or a smaller page_size.`);
  const declared = Number.parseInt(res.headers.get('content-length') ?? '', 10);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Parses JSON, or returns undefined for an empty or non-JSON body. */
export function parseJson(text: string): unknown {
  if (!text.trim()) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
