import { CredentialError, type UniviewCredentials } from './types.js';

const MAX_CREDENTIAL_LENGTH = 512;

function checkPart(raw: unknown, label: string): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) throw new CredentialError(`No UniView ${label} was provided.`);
  if (value.length > MAX_CREDENTIAL_LENGTH) throw new CredentialError(`The UniView ${label} is too long.`);
  // Visible ASCII only: nothing that could inject header lines or hide in logs.
  if (!/^[\x21-\x7e]+$/.test(value)) throw new CredentialError(`The UniView ${label} contains invalid characters.`);
  return value;
}

/** Trims and checks both parts. No error message here ever includes either value. */
export function validateCredentials(creds: UniviewCredentials): UniviewCredentials {
  return { clientId: checkPart(creds.clientId, 'client ID'), clientSecret: checkPart(creds.clientSecret, 'client secret') };
}

/** application/x-www-form-urlencoded encoding of one value. */
function formEncode(value: string): string {
  return new URLSearchParams({ v: value }).toString().slice(2);
}

/**
 * HTTP Basic client authentication for the token endpoint. Each part is
 * form-encoded first (RFC 6749 section 2.3.1); for the usual alphanumeric IDs
 * and secrets that is a no-op, so this matches the UniView help page's
 * base64(client_id:client_secret).
 */
export function basicAuthorization(creds: UniviewCredentials): string {
  return `Basic ${Buffer.from(`${formEncode(creds.clientId)}:${formEncode(creds.clientSecret)}`).toString('base64')}`;
}
