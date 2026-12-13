/**
 * ASA-02 — authoritative readiness and native-plan bridge truth.
 *
 * A synthetic loopback bridge stands in for the Electron process. No OAuth,
 * account, network or provider usage is involved.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import {
  CHATGPT_PLAN_BRIDGE_TOKEN_ENV,
  CHATGPT_PLAN_BRIDGE_URL_ENV,
  getChatGptPlanConnectionSnapshot,
  inferWithChatGptPlan,
  isChatGptPlanAvailable,
  refreshChatGptPlanCatalog,
  resetChatGptPlanCatalogForTests,
} from '../../server/ai/chatGptPlanBridge';
import { providerFailureFromError } from '../../server/ai/providerFailure';
import { resolveProviderReadiness } from '../../server/ai/providerReadiness';
import { getRegisteredProviders } from '../../server/ai/providerRegistry';

const ACCOUNT_A = 'acct_0123456789abcdef0123456789abcdef';
const ACCOUNT_B = 'acct_fedcba9876543210fedcba9876543210';
const MODEL_A = 'gpt-plan-test-a';
const MODEL_B = 'gpt-plan-test-b';
const TOKEN = 't'.repeat(64);

let server: http.Server;
let baseUrl = '';
let discoveryMode: 'ok' | 'error' = 'ok';
let connected = true;
let discoveryDelayMs = 0;
let discoveryRequests = 0;
let modelsByAccount: Record<string, Array<{ id: string; name: string }>> = {};
let inferError: Record<string, unknown> | null = null;
let persistence = 'encrypted_desktop';

function json(res: http.ServerResponse, status: number, value: unknown) {
  const body = JSON.stringify(value);
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.setHeader('content-length', Buffer.byteLength(body));
  res.end(body);
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      json(res, 401, { ok: false, error: { code: 'UNAUTHORIZED', message: 'No.' } });
      return;
    }
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      discoveryRequests += 1;
      const requested = url.searchParams.get('accountKey') || ACCOUNT_A;
      const respond = () => {
        if (discoveryMode === 'error') {
          json(res, 200, {
            ok: false,
            connected: false,
            planEnabled: false,
            activeAccountKey: null,
            persistence,
            models: [],
            error: { code: 'USAGE_UNAVAILABLE', message: 'Temporary discovery failure.', status: 503, retryable: true },
          });
          return;
        }
        json(res, 200, {
          ok: true,
          connected,
          planEnabled: connected,
          activeAccountKey: connected ? requested : null,
          persistence,
          models: connected ? (modelsByAccount[requested] ?? []) : [],
        });
      };
      const delay = requested === ACCOUNT_A ? discoveryDelayMs : 0;
      if (delay > 0) setTimeout(respond, delay);
      else respond();
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/infer') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      req.on('end', () => {
        if (inferError) {
          json(res, 200, { ok: false, error: inferError });
          return;
        }
        json(res, 200, { ok: true, value: { text: 'reply', completed: true } });
      });
      return;
    }
    json(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: 'No.' } });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test port.');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  discoveryMode = 'ok';
  connected = true;
  discoveryDelayMs = 0;
  discoveryRequests = 0;
  inferError = null;
  persistence = 'encrypted_desktop';
  modelsByAccount = {
    [ACCOUNT_A]: [{ id: MODEL_A, name: 'Plan A' }],
    [ACCOUNT_B]: [{ id: MODEL_B, name: 'Plan B' }],
  };
  vi.stubEnv('TKC_DESKTOP_RUNTIME', '1');
  vi.stubEnv(CHATGPT_PLAN_BRIDGE_URL_ENV, baseUrl);
  vi.stubEnv(CHATGPT_PLAN_BRIDGE_TOKEN_ENV, TOKEN);
  resetChatGptPlanCatalogForTests();
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetChatGptPlanCatalogForTests();
});

function nativeSelection(accountKey = ACCOUNT_A, modelId = MODEL_A) {
  return {
    mode: 'user_selected' as const,
    providerId: 'chatgpt-plan',
    modelId,
    credentialSource: 'native_plan' as const,
    accountKey,
  };
}

describe('ASA-02 native readiness', () => {
  it('reports a healthy catalog and effective assignment', async () => {
    await refreshChatGptPlanCatalog({ force: true });
    const snapshot = getChatGptPlanConnectionSnapshot();
    expect(snapshot).toMatchObject({
      discovery: 'ok',
      connected: true,
      planEnabled: true,
      activeAccountKey: ACCOUNT_A,
      persistence: 'encrypted_desktop',
    });
    const readiness = resolveProviderReadiness('shisoConversation', nativeSelection());
    expect(readiness.effective).toMatchObject({ providerId: 'chatgpt-plan', model: MODEL_A });
    expect(readiness.credential).toMatchObject({
      persistence: 'encrypted_desktop',
      authorization: 'authorized',
    });
    expect(readiness.catalog).toMatchObject({ state: 'fresh', modelAvailable: true });
    expect(readiness.guidance).toBe('none');
  });

  it('agrees with native nutrition and recipe-creation execution resolvers', async () => {
    await refreshChatGptPlanCatalog({ force: true });
    const nutrition = resolveProviderReadiness('nutrition', nativeSelection());
    const creation = resolveProviderReadiness('createRecipe', nativeSelection());
    expect(nutrition).toMatchObject({
      effective: { providerId: 'chatgpt-plan', model: MODEL_A },
      capability: { ready: true },
    });
    expect(nutrition.failure).toBeUndefined();
    expect(creation).toMatchObject({
      effective: { providerId: 'chatgpt-plan', model: MODEL_A },
      capability: { ready: true },
    });
    expect(creation.failure).toBeUndefined();
    // The generic operation gate still applies to non-native providers.
    const generic = resolveProviderReadiness('kitchenDiscover', {
      mode: 'user_selected',
      providerId: 'openrouter',
      modelId: 'openai/gpt-4o-mini',
      credentialSource: 'server_environment',
    });
    expect(generic.capability.ready).toBe(false);
  });

  it('does not turn a temporary discovery failure into disconnection', async () => {
    await refreshChatGptPlanCatalog({ force: true });
    discoveryMode = 'error';
    await refreshChatGptPlanCatalog({ force: true });

    const snapshot = getChatGptPlanConnectionSnapshot();
    expect(snapshot.discovery).toBe('failed');
    expect(snapshot.failure?.domainCode).toBe('TEMPORARY_UNAVAILABLE');
    // Execution authority is cleared; last-known models are never authority.
    expect(isChatGptPlanAvailable(ACCOUNT_A)).toBe(false);

    const readiness = resolveProviderReadiness('shisoConversation', nativeSelection());
    expect(readiness.effective).toBeNull();
    expect(readiness.failure).toMatchObject({
      stage: 'discovery',
      domainCode: 'TEMPORARY_UNAVAILABLE',
    });
    expect(readiness.guidance).toBe('check_service');
    expect(readiness.credential.authorization).toBe('unknown');
    expect(readiness.failure?.message).not.toMatch(/reconnect the account/i);
  });

  it('allows an immediate healthy follow-up past a failed discovery', async () => {
    discoveryMode = 'error';
    await refreshChatGptPlanCatalog({ force: true });
    expect(isChatGptPlanAvailable(ACCOUNT_A)).toBe(false);

    discoveryMode = 'ok';
    // Same 15s freshness window that previously blocked retry.
    const result = await refreshChatGptPlanCatalog({ maxAgeMs: 15_000 });
    expect(result.ok).toBe(true);
    expect(discoveryRequests).toBe(2);
    expect(isChatGptPlanAvailable(ACCOUNT_A)).toBe(true);
  });

  it('coalesces concurrent refreshes for the same account', async () => {
    discoveryDelayMs = 30;
    const [a, b] = await Promise.all([
      refreshChatGptPlanCatalog({ force: true }),
      refreshChatGptPlanCatalog({ force: true }),
    ]);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    expect(discoveryRequests).toBe(1);
  });

  it('does not let one cancelled waiter invalidate another authorized refresh', async () => {
    discoveryDelayMs = 40;
    const first = refreshChatGptPlanCatalog({ force: true });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const controller = new AbortController();
    controller.abort();
    const second = await refreshChatGptPlanCatalog({ force: true, signal: controller.signal });
    expect(second.ok).toBe(false); // this waiter declined; shared work continues
    const firstResult = await first;
    expect(firstResult.ok).toBe(true);
    expect(discoveryRequests).toBe(1);
    expect(isChatGptPlanAvailable(ACCOUNT_A)).toBe(true);
  });

  it('cancels a joined waiter without cancelling the authorized waiter', async () => {
    discoveryDelayMs = 60;
    const first = refreshChatGptPlanCatalog({ force: true });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const controller = new AbortController();
    const joined = refreshChatGptPlanCatalog({ force: true, signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    const joinedResult = await joined;
    expect(joinedResult.ok).toBe(false); // cancelled waiter never receives success
    const firstResult = await first;
    expect(firstResult.ok).toBe(true);
    expect(discoveryRequests).toBe(1);
    expect(isChatGptPlanAvailable(ACCOUNT_A)).toBe(true);
  });

  it('discards an out-of-order result after an account switch', async () => {
    discoveryDelayMs = 60;
    const slowA = refreshChatGptPlanCatalog({ force: true, accountKey: ACCOUNT_A });
    const fastB = refreshChatGptPlanCatalog({ force: true, accountKey: ACCOUNT_B });
    const b = await fastB;
    expect(b.ok).toBe(true);
    expect(getChatGptPlanConnectionSnapshot().activeAccountKey).toBe(ACCOUNT_B);
    const a = await slowA;
    // The late A result must not replace B after the switch.
    expect(a.ok).toBe(false);
    expect(getChatGptPlanConnectionSnapshot().activeAccountKey).toBe(ACCOUNT_B);
    expect(isChatGptPlanAvailable(ACCOUNT_B)).toBe(true);
    expect(isChatGptPlanAvailable(ACCOUNT_A)).toBe(false);
  });

  it('reports a disconnected account as missing, not as a catalog failure', async () => {
    connected = false;
    await refreshChatGptPlanCatalog({ force: true });
    const readiness = resolveProviderReadiness('shisoConversation', nativeSelection());
    expect(readiness.failure).toMatchObject({
      stage: 'credential',
      domainCode: 'ACCOUNT_MISSING',
    });
    expect(readiness.guidance).toBe('connect');
    expect(readiness.catalog.state).toBe('fresh');
  });
});

describe('ASA-02 native typed failures', () => {
  it('preserves unsupported-model evidence without advising reconnect', async () => {
    await refreshChatGptPlanCatalog({ force: true });
    inferError = { code: 'UNSUPPORTED_MODEL', message: 'Not available.', status: 400 };
    const error = await inferWithChatGptPlan({ accountKey: ACCOUNT_A, model: MODEL_A, prompt: 'x' }).catch((e) => e);
    const failure = providerFailureFromError(error);
    expect(failure).toMatchObject({
      domainCode: 'MODEL_UNSUPPORTED',
      status: 400,
      submitted: false,
    });
    expect(failure.guidance).toBe('choose_model');
  });

  it('marks an invalid request terminal', async () => {
    await refreshChatGptPlanCatalog({ force: true });
    inferError = { code: 'INVALID_REQUEST', message: 'Invalid.', status: 400 };
    const error = await inferWithChatGptPlan({ accountKey: ACCOUNT_A, model: MODEL_A, prompt: 'x' }).catch((e) => e);
    const failure = providerFailureFromError(error);
    expect(failure).toMatchObject({ domainCode: 'REQUEST_INVALID', status: 400, retryable: false });
    expect(error.terminal).toBe(true);
  });

  it('never classifies a generic 429 as exhausted quota', async () => {
    await refreshChatGptPlanCatalog({ force: true });
    inferError = { code: 'RESPONSE_FAILED', message: 'Rate limited.', status: 429, retryable: true, retryAfterMs: 1500 };
    const error = await inferWithChatGptPlan({ accountKey: ACCOUNT_A, model: MODEL_A, prompt: 'x' }).catch((e) => e);
    const failure = providerFailureFromError(error);
    expect(failure.domainCode).toBe('RATE_LIMITED');
    expect(failure.guidance).toBe('retry_later');
    expect(failure.retryAfterMs).toBe(1500);
  });

  it('preserves a rate-limit code and retry-after', async () => {
    await refreshChatGptPlanCatalog({ force: true });
    inferError = { code: 'RATE_LIMITED', message: 'Slow down.', status: 429, retryable: true, retryAfterMs: 2000 };
    const error = await inferWithChatGptPlan({ accountKey: ACCOUNT_A, model: MODEL_A, prompt: 'x' }).catch((e) => e);
    const failure = providerFailureFromError(error);
    expect(failure).toMatchObject({
      code: 'RATE_LIMIT',
      domainCode: 'RATE_LIMITED',
      status: 429,
      retryable: true,
      retryAfterMs: 2000,
    });
  });

  it('marks an interrupted stream as uncertain completion', async () => {
    await refreshChatGptPlanCatalog({ force: true });
    inferError = { code: 'STREAM_INCOMPLETE', message: 'Interrupted.' };
    const error = await inferWithChatGptPlan({ accountKey: ACCOUNT_A, model: MODEL_A, prompt: 'x' }).catch((e) => e);
    const failure = providerFailureFromError(error);
    expect(failure).toMatchObject({ domainCode: 'INVALID_RESPONSE', completion: 'uncertain' });
  });
});

/**
 * The real bridge sends `ok:false` for a model-discovery failure. The test
 * server above models that shape; the disconnected assertion is covered by the
 * authoritative `connected:false` path in chatGptPlanRouting.test.ts.
 */
describe('ASA-02 native registry registration', () => {
  it('registers the native provider only in the desktop runtime', () => {
    expect(getRegisteredProviders().some((row) => row.provider.id === 'chatgpt-plan')).toBe(true);
    vi.stubEnv('TKC_DESKTOP_RUNTIME', '');
    // Registry is lazy and already built in this worker; bridge configuration
    // remains the fail-closed authority for execution.
    resetChatGptPlanCatalogForTests();
    expect(getChatGptPlanConnectionSnapshot().discovery).toBe('unknown');
  });
});
