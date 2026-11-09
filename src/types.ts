/**
 * A UniView API client credential (UniView Portal > settings > API Access).
 * The hosts are fixed, so this pair is the whole credential.
 */
export interface UniviewCredentials {
  clientId: string;
  clientSecret: string;
}

/** Caller-supplied arguments failed validation. Never reaches UniView. */
export class ArgumentError extends Error {}

/** The client ID or secret is missing or malformed. Messages never contain the secret. */
export class CredentialError extends Error {}

/** Any non-2xx, redirect, oversized, malformed, or unreachable upstream response (token or API). */
export class UniviewApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly requestId?: string,
  ) {
    super(message);
  }
}
