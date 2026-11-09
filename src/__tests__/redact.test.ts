import { describe, expect, it } from 'vitest';
import { maxUpstreamBytes } from '../config.js';
import { redactText, redactValue, REDACTED, renderSafe } from '../redact.js';
import { FAKE_ACCESS_TOKEN, FAKE_CLIENT_SECRET } from './helpers.js';

const JWE = 'eyJhbGciOiJSU0EtT0FFUCJ9.OKOawDo13gRp2ojaHV7LFpZcgV7T6DVZKTyKOMTYUmKoTCVJRgckCL9kiMT03JGe.48V1_ALb6US04U3b.5eym8TW_c8SuK0ltJ3rpYIzOeDQz7TALvtu6UG9oMo4vpzs9tX_EFShS8iB7j6jiSdiwkIr3ajwQzaBtQD_A.XFBoMYUZodetZdvTiFvSkQ';

describe('redaction', () => {
  it('removes known secrets exactly', () => {
    expect(redactText(`a ${FAKE_CLIENT_SECRET} b`, [FAKE_CLIENT_SECRET])).toBe(`a ${REDACTED} b`);
  });

  it('removes bearer and basic credentials and anything shaped like a JWT or JWE', () => {
    expect(redactText('Authorization: Bearer abc.def-ghi')).toBe(`Authorization: ${REDACTED}`);
    expect(redactText('Authorization: Basic dXNlcjpwYXNz==')).toBe(`Authorization: ${REDACTED}`);
    expect(redactText(`token=${FAKE_ACCESS_TOKEN};`)).toBe(`token=${REDACTED};`);
    expect(redactText(`t ${JWE} end`)).toBe(`t ${REDACTED} end`);
  });

  it('redacts string values under credential-named keys', () => {
    expect(
      redactValue({ client_secret: 's', access_token: 't', Authorization: 'Bearer y', nested: [{ password: 'p', refresh_token: 'r' }] }),
    ).toEqual({ client_secret: REDACTED, access_token: REDACTED, Authorization: REDACTED, nested: [{ password: REDACTED, refresh_token: REDACTED }] });
  });

  it('keeps ordinary inventory fields (IDs, checksums, download links)', () => {
    const body = {
      data: {
        version: '3.0.19',
        downloadLocation: 'https://download.backup.net/3.0.19/appliance-agent.tar.gz',
        checksum: '61c7bb1f1d41f2445061f2b3889e15d32fb3062126073104389db5a07be8a4e9',
        checksumAlgorithm: 'SHA256',
        asset_key: '3f2b8a52-6a3c-4c1e-9d0a-6f5a0d1b2c3d',
      },
    };
    expect(JSON.parse(renderSafe(body, 10_000))).toEqual(body);
  });

  it('serializes tool output compactly', () => {
    expect(renderSafe({ data: [{ id: 'a' }] }, 10_000)).toBe('{"data":[{"id":"a"}]}');
  });

  it('caps upstream bodies at 4 MiB by default', () => {
    delete process.env.UNITRENDS_UNIVIEW_MAX_UPSTREAM_BYTES;
    expect(maxUpstreamBytes()).toBe(4 * 1024 * 1024);
  });

  it('redacts before truncating so a secret cannot survive as a prefix', () => {
    const out = renderSafe(`${'x'.repeat(10)}${FAKE_CLIENT_SECRET}`, 30, [FAKE_CLIENT_SECRET]);
    expect(out).not.toContain(FAKE_CLIENT_SECRET.slice(0, 12));
  });
});
