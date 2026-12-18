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

async function startApp() {
  const app = createApp({ isProduction: false });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

async function post(baseUrl: string, body: unknown) {
  const res = await fetch(`${baseUrl}/api/grab-recipe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json: any = await res.json().catch(() => undefined);
  return { status: res.status, json };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('RGI-01 — /api/grab-recipe result contract', () => {
  it('returns complete structured extraction without touching AI providers', async () => {
    const { server, baseUrl } = await startApp();
    try {
      const result = await post(baseUrl, {
        html: `<html><head><script type="application/ld+json">
          {"@context":"https://schema.org","@type":"Recipe","name":"Simple Toast",
           "recipeYield":"2 servings","recipeIngredient":["2 slices bread"],
           "recipeInstructions":["Toast the bread."]}
        </script><title>Simple Toast</title></head><body></body></html>`,
      });
      expect(result.status).toBe(200);
      expect(result.json.success).toBe(true);
      expect(result.json.status).toBe('complete');
      expect(result.json.recipe.title).toBe('Simple Toast');
      expect(result.json.recipe.servings).toBe(2);
      expect(result.json.recipe.extractionStatus).toBe('complete');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('does not report an incomplete recovered recipe as a success; preserves it for review', async () => {
    const { server, baseUrl } = await startApp();
    try {
      const result = await post(baseUrl, {
        html: `<html><head><script type="application/ld+json">
          {"@context":"https://schema.org","@type":"Recipe","name":"Partial Sauce",
           "recipeIngredient":["2 tomatoes"],"recipeInstructions":[]}
        </script></head><body><p>Simmer the tomatoes.</p></body></html>`,
      });
      expect(result.status).toBe(200);
      expect(result.json.success).toBe(false);
      expect(result.json.status).toBe('incomplete');
      expect(result.json.code).toBe('INCOMPLETE_EXTRACTION');
      expect(result.json.recipe.title).toBe('Partial Sauce');
      expect(result.json.recipe.ingredients).toHaveLength(1);
      expect(result.json.recipe.instructions).toHaveLength(0);
      expect(result.json.recipe.extractionStatus).toBe('incomplete');
      expect(result.json.recipe.extractionIssues).toContain('No cooking instructions were extracted.');
      expect(result.json.issues).toContain('No cooking instructions were extracted.');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('returns a distinct extraction-failed error when no usable recipe content exists', async () => {
    const { server, baseUrl } = await startApp();
    try {
      const result = await post(baseUrl, {
        html: `<html><head><title>Nothing Here</title></head><body><p>Just a page of prose without a recipe.</p></body></html>`,
      });
      expect(result.status).toBe(422);
      expect(result.json.success).toBe(false);
      expect(result.json.code).toBe('EXTRACTION_FAILED');
      expect(result.json.error).toMatch(/could not extract a usable recipe/i);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
