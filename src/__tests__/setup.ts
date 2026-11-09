import { beforeEach } from 'vitest';
import { resetTokenCache } from '../token.js';

// Never let a developer's real credentials or mode leak into the suite.
for (const key of [
  'UNITRENDS_UNIVIEW_CLIENT_ID',
  'UNITRENDS_UNIVIEW_CLIENT_SECRET',
  'AUTH_MODE',
  'UNITRENDS_UNIVIEW_TOOL_TIERS',
  'CONDUIT_S2S_SECRET',
]) {
  delete process.env[key];
}

// Every test starts with an empty bearer-token cache.
beforeEach(() => resetTokenCache());
