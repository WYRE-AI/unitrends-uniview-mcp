/**
 * Builds a read-only tool from a declarative description of one UniView
 * endpoint, so every tool validates, encodes, and sends parameters the same
 * way:
 * - each `{name}` in the path is a required ID, validated and percent-encoded;
 * - enums, UUIDs, and ISO 8601 date-times are checked before any request;
 * - integers must be safe integers, and those above `maximum` are capped;
 * - `include` (OpenAPI deepObject) goes on the wire in bracket form,
 *   `include[backups]=last`, with only the documented keys and values, and
 *   its `defaults` are sent unless the caller sets that key.
 */
import type { Tool, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { univiewGet, type QueryValue } from '../client.js';
import { ArgumentError } from '../types.js';
import { pathSegment } from '../validate.js';
import type { ToolArgs, ToolDef } from './types.js';

export const READ_ONLY: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

type Common = { description: string; required?: boolean };

export type StringParam = Common & { type: 'string'; enum?: readonly string[]; format?: 'uuid' | 'date-time' };
export type IntegerParam = Common & { type: 'integer'; minimum: number; maximum?: number };
export type BooleanParam = Common & { type: 'boolean' };
/** OpenAPI `style: deepObject`: each allowed key maps to its allowed values; `defaults` are sent when the caller leaves a key out. */
export type IncludeParam = Common & { type: 'include'; options: Readonly<Record<string, readonly string[]>>; defaults?: Readonly<Record<string, string>> };

export type Param = StringParam | IntegerParam | BooleanParam | IncludeParam;

export interface Endpoint {
  name: string;
  description: string;
  /** e.g. `/v2/spanning/domains/{domain_id}/users`. */
  path: string;
  /** Description for each `{placeholder}` in `path`. */
  pathParams?: Record<string, string>;
  query?: Record<string, Param>;
}

const MAX_STRING = 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_8601_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,7})?)?(Z|[+-]\d{2}:\d{2})?)?$/;

function schemaFor(p: Param): Record<string, unknown> {
  switch (p.type) {
    case 'string':
      return {
        type: 'string',
        description: p.description,
        ...(p.enum ? { enum: [...p.enum] } : { maxLength: MAX_STRING }),
        ...(p.format ? { format: p.format } : {}),
      };
    case 'integer':
      return { type: 'integer', description: p.description, minimum: p.minimum, ...(p.maximum !== undefined ? { maximum: p.maximum } : {}) };
    case 'boolean':
      return { type: 'boolean', description: p.description };
    case 'include':
      return {
        type: 'object',
        description: p.description,
        properties: Object.fromEntries(Object.entries(p.options).map(([key, values]) => [key, { type: 'string', enum: [...values] }])),
        additionalProperties: false,
      };
  }
}

function checkString(value: unknown, key: string, allowed?: readonly string[]): string {
  if (typeof value !== 'string' || value.trim() === '') throw new ArgumentError(`"${key}" must be a non-empty string.`);
  const s = value.trim();
  if (s.length > MAX_STRING) throw new ArgumentError(`"${key}" is too long (max ${MAX_STRING}).`);
  if (allowed && !allowed.includes(s)) throw new ArgumentError(`"${key}" must be one of: ${allowed.join(', ')}.`);
  return s;
}

function checkFormat(s: string, key: string, format: StringParam['format']): string {
  if (format === 'uuid' && !UUID_RE.test(s)) {
    throw new ArgumentError(`"${key}" must be a UUID, e.g. d28a556c-d8de-48f9-8a64-90fdf03ec4d0.`);
  }
  if (format === 'date-time' && (!ISO_8601_RE.test(s) || Number.isNaN(Date.parse(s)))) {
    throw new ArgumentError(`"${key}" must be an ISO 8601 date or date-time, e.g. 2026-11-01T00:00:00Z.`);
  }
  return s;
}

/** Appends this argument's wire pairs to `out`. */
function addQuery(out: Record<string, QueryValue>, key: string, p: Param, value: unknown): void {
  switch (p.type) {
    case 'string':
      out[key] = checkFormat(checkString(value, key, p.enum), key, p.format);
      return;
    case 'integer': {
      const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
      if (typeof n !== 'number' || !Number.isSafeInteger(n)) throw new ArgumentError(`"${key}" must be an integer (at most ${Number.MAX_SAFE_INTEGER}).`);
      if (n < p.minimum) throw new ArgumentError(`"${key}" must be at least ${p.minimum}.`);
      out[key] = p.maximum !== undefined ? Math.min(n, p.maximum) : n;
      return;
    }
    case 'boolean':
      if (typeof value !== 'boolean') throw new ArgumentError(`"${key}" must be true or false.`);
      out[key] = value;
      return;
    case 'include': {
      const allowedKeys = Object.keys(p.options);
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new ArgumentError(`"${key}" must be an object, e.g. {"${allowedKeys[0]}": "${p.options[allowedKeys[0]][0]}"}.`);
      }
      const unknown = Object.keys(value).filter((k) => !allowedKeys.includes(k));
      if (unknown.length) throw new ArgumentError(`"${key}" accepts only these keys: ${allowedKeys.join(', ')}.`);
      const given = { ...p.defaults, ...(value as Record<string, unknown>) };
      for (const k of allowedKeys) {
        if (given[k] !== undefined) out[`${key}[${k}]`] = checkString(given[k], `${key}.${k}`, p.options[k]);
      }
      return;
    }
  }
}

export function endpointTool(spec: Endpoint): ToolDef {
  const pathParams = spec.pathParams ?? {};
  const placeholders = [...spec.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
  if (placeholders.join() !== Object.keys(pathParams).join()) {
    throw new Error(`${spec.name}: pathParams must match the placeholders in ${spec.path}.`);
  }
  const query = spec.query ?? {};

  const properties: Record<string, object> = {};
  for (const [key, description] of Object.entries(pathParams)) properties[key] = { type: 'string', minLength: 1, maxLength: 256, description };
  for (const [key, p] of Object.entries(query)) properties[key] = schemaFor(p);
  const required = [...placeholders, ...Object.entries(query).filter(([, p]) => p.required).map(([key]) => key)];

  const tool: Tool = {
    name: spec.name,
    description: spec.description,
    inputSchema: { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false },
    annotations: READ_ONLY,
  };

  return {
    tier: 'read',
    tool,
    handler: (args: ToolArgs, creds) => {
      const path = spec.path.replace(/\{(\w+)\}/g, (_match, key: string) => pathSegment(args[key], key));
      const params: Record<string, QueryValue> = {};
      for (const [key, p] of Object.entries(query)) {
        // An include with defaults is always sent, so its defaults apply when the caller omits it.
        const value = args[key] ?? (p.type === 'include' && p.defaults ? {} : undefined);
        if (value === undefined || value === null) {
          if (p.required) throw new ArgumentError(`"${key}" is required.`);
          continue;
        }
        addQuery(params, key, p, value);
      }
      return univiewGet(creds, { path, query: params });
    },
  };
}
