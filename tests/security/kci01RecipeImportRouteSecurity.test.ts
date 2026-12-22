import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'http';
import type { AddressInfo } from 'net';
import { createApp } from '../../server/app.js';

const ENV_KEYS = [
  'GEMINI_API_KEY',
  'OPENROUTER_API_KEY',
  'DEEPSEEK_API_KEY',
  'AI_ENDPOINT_TOKEN',
  'KITCHEN_CODEX_TEXT_PROVIDER',
  'KITCHEN_CODEX_TEXT_MODEL',
] as const;

beforeEach(() => {
  for (const key of ENV_KEYS) vi.stubEnv(key, '');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

async function startApp() {
  const app = createApp({ isProduction: false });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

async function post(baseUrl: string, path: string, body: unknown) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json: any = await res.json().catch(() => undefined);
  return { status: res.status, json };
}

describe('KCI-01 — discovery/import routes preserve network boundaries', () => {
  it('never retrieves private-network, metadata or credential recipe URLs through the existing import route', async () => {
    const { server, baseUrl } = await startApp();
    try {
      for (const url of [
        'http://127.0.0.1/secret-recipe',
        'http://localhost/secret-recipe',
        'http://10.0.0.5/secret-recipe',
        'http://192.168.1.20/secret-recipe',
        'http://169.254.169.254/latest/meta-data/',
        'http://[::1]/secret-recipe',
        'https://user:pass@example.com/recipe',
      ]) {
        const result = await post(baseUrl, '/api/grab-recipe', { url });
        expect(result.status, url).toBe(400);
        expect(result.json, url).toMatchObject({ success: false, code: 'INVALID_URL' });
        expect(result.json.recipe, url).toBeUndefined();
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('validates the discovery request closed and returns unavailable when no research provider is configured', async () => {
    const { server, baseUrl } = await startApp();
    try {
      const invalid = await post(baseUrl, '/api/shiso/recipe-discovery', { request_version: 'wrong', query: 'lasagna' });
      expect(invalid.status).toBe(400);
      expect(invalid.json).toMatchObject({ ok: false, code: 'INVALID_RECIPE_DISCOVERY_REQUEST', aiAttempted: false });

      const unknownField = await post(baseUrl, '/api/shiso/recipe-discovery', {
        request_version: 'shiso_recipe_discovery_v1',
        query: 'lasagna',
        save: true,
      });
      expect(unknownField.status).toBe(400);
      expect(unknownField.json.code).toBe('INVALID_RECIPE_DISCOVERY_REQUEST');

      for (const badAuthor of [
        { requested_author: '' },
        { requested_author: 'x'.repeat(121) },
        { requested_author: 42 },
        { requested_author: 'Bobby\u0000Flay' },
      ]) {
        const invalidAuthor = await post(baseUrl, '/api/shiso/recipe-discovery', {
          request_version: 'shiso_recipe_discovery_v1',
          query: 'Find an authentic Italian lasagna recipe online',
          ...badAuthor,
        });
        expect(invalidAuthor.status).toBe(400);
        expect(invalidAuthor.json.code).toBe('INVALID_RECIPE_DISCOVERY_REQUEST');
      }

      const unavailable = await post(baseUrl, '/api/shiso/recipe-discovery', {
        request_version: 'shiso_recipe_discovery_v1',
        query: 'Find an authentic Italian lasagna recipe online',
        requested_author: 'Bobby Flay',
      });
      expect(unavailable.status).toBe(200);
      expect(unavailable.json).toMatchObject({
        ok: false,
        code: 'WEB_RESEARCH_UNAVAILABLE',
        aiAttempted: false,
      });
      expect(unavailable.json).not.toHaveProperty('candidates');
      expect(unavailable.json).not.toHaveProperty('recipe');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
