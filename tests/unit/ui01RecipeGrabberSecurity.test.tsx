// @vitest-environment jsdom
/**
 * UI-01-F1 — Recipe Grabber URL/image-reference security regressions.
 *
 * Covers the CodeQL js/xss-through-dom remediation: outbound links receive only
 * validated canonical http(s) URLs, and preview imagery is limited to canonical
 * remote URLs, exact approved bundled images, and active-scope/application
 * trusted blob URLs. Raw local/data/foreign references never reach an img src.
 */

import React from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import {
  RecipeGrabberWorkspace,
  canonicalHttpUrl,
  resolveSafePreviewImageReference,
  resolveSafePreviewImageUrl,
} from '../../src/components/RecipeGrabberModal';
import { VaultAssetScopeProvider } from '../../src/hooks/VaultAssetScopeContext';
import {
  createVaultAssetScope,
  type VaultAssetScope,
} from '../../src/utils/vaultAssets';
import {
  createTemporaryPreviewUrl,
  releaseTemporaryPreviewUrl,
} from '../../src/utils/assetProvenance';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';

const APPROVED_STARTER_IMAGE = '/app-images/starter/thai-green-coconut-curry.jpg';

function fixtureRecipe(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Coconut Curry Noodles',
    description: 'Silky coconut broth with lemongrass, lime and herbs.',
    cuisine: 'Thai',
    category: 'Main Course',
    difficulty: 'Medium',
    prepTime: '15 mins',
    cookTime: '25 mins',
    totalTime: '40 mins',
    servings: 4,
    calories: '420',
    rating: 4,
    ratingSource: 'imported',
    source: 'Saffron & Lime Test Kitchen',
    sourceUrl: 'https://example.com/coconut-curry',
    image: 'https://example.com/curry.jpg',
    tags: ['food/recipes', 'thai'],
    ingredients: [{ original: '8 oz rice noodles', name: 'rice noodles' }],
    instructions: [{ stepNumber: 1, text: 'Simmer gently.' }],
    callouts: [],
    notes: '',
    rawMarkdown: '',
    ...overrides,
  };
}

function makeNetwork(recipeOverrides: Record<string, unknown> = {}, status = 200): NetworkAdapter {
  return {
    request: vi.fn(),
    get: vi.fn(),
    post: vi.fn(async () => ({
      ok: status >= 200 && status < 300,
      status,
      data:
        status >= 200 && status < 300
          ? { success: true, recipe: fixtureRecipe(recipeOverrides) }
          : {
              success: false,
              code: 'WAF_PROTECTION_BLOCKED',
              error: 'WAF_PROTECTION_BLOCKED',
              message: 'Blocked by bot protection.',
            },
    })),
    postBytes: vi.fn(),
    getBytes: vi.fn(),
  } as unknown as NetworkAdapter;
}

function baseProps(overrides: Record<string, unknown> = {}) {
  return {
    onClose: vi.fn(),
    onSaveRecipe: vi.fn(async () => {}),
    onOpenInEditor: vi.fn(),
    network: makeNetwork(),
    ...overrides,
  };
}

async function importWithProps(
  props: ReturnType<typeof baseProps>,
  url = 'https://example.com/coconut-curry',
  wrap?: (children: React.ReactNode) => React.ReactNode,
) {
  const element = <RecipeGrabberWorkspace {...props} />;
  render(wrap ? wrap(element) : element);
  fireEvent.change(screen.getByLabelText(/Recipe Webpage Link/i), { target: { value: url } });
  fireEvent.click(screen.getByRole('button', { name: /Grab & Import Recipe/i }));
  await waitFor(() => expect(document.getElementById('save-grabbed-recipe-btn')).toBeTruthy());
  return props;
}

let blobCounter = 0;
let activeScopes: VaultAssetScope[] = [];

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => undefined });
});

beforeEach(() => {
  blobCounter = 0;
  activeScopes = [];
  (URL as any).createObjectURL = vi.fn(() => `blob:http://127.0.0.1/ui01-${++blobCounter}`);
  (URL as any).revokeObjectURL = vi.fn();
});

afterEach(() => {
  for (const scope of activeScopes) {
    try {
      scope.deactivate();
    } catch {
      /* best effort */
    }
  }
  cleanup();
  vi.restoreAllMocks();
});

describe('UI-01-F1 — canonical outbound URL validation', () => {
  it('canonicalizes validated http(s) URLs and rejects unsafe or relative values', () => {
    expect(canonicalHttpUrl('  HTTPS://Example.COM:443/a path/chef\'s?q="x"  ')).toBe(
      'https://example.com/a%20path/chef%27s?q=%22x%22',
    );
    expect(canonicalHttpUrl('http://Example.com:80/a<b>c\'d"e')).toBe(
      'http://example.com/a%3Cb%3Ec%27d%22e',
    );
    expect(canonicalHttpUrl('https://example.com/coconut-curry')).toBe(
      'https://example.com/coconut-curry',
    );
    for (const rejected of [
      '',
      '   ',
      null,
      undefined,
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'ftp://example.com/recipe',
      '//example.com/recipe',
      '/relative/recipe',
      'not a url',
    ]) {
      expect(canonicalHttpUrl(rejected as any)).toBeNull();
    }
  });

  it('renders the blocked-site fallback link from the canonical validated URL', async () => {
    const props = baseProps({ network: makeNetwork({}, 403) });
    render(<RecipeGrabberWorkspace {...props} />);
    fireEvent.change(screen.getByLabelText(/Recipe Webpage Link/i), {
      target: { value: "HTTPS://Blocked.Example:443/chef's-recipe" },
    });
    fireEvent.submit(screen.getByLabelText(/Recipe Webpage Link/i).closest('form')!);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('WAF / Bot Protection Blocked Fetch');
    const link = screen.getByRole('link', { name: /Open Site in New Tab/i });
    expect(link.getAttribute('href')).toBe('https://blocked.example/chef%27s-recipe');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('renders source attribution from a canonical validated URL, not the raw source string', async () => {
    const props = baseProps({
      network: makeNetwork({
        sourceUrl: '  HTTPS://Example.COM:443/source path/chef\'s?note="x"  ',
      }),
    });
    await importWithProps(props);
    const sourceLink = screen.getByRole('link', { name: /View original source/i });
    expect(sourceLink.getAttribute('href')).toBe(
      'https://example.com/source%20path/chef%27s?note=%22x%22',
    );
    expect(sourceLink.getAttribute('rel')).toBe('noopener noreferrer');
    expect(sourceLink.getAttribute('target')).toBe('_blank');
  });

  it('omits unsafe source links while preserving attribution text', async () => {
    const props = baseProps({
      network: makeNetwork({
        source: 'Pasted Kitchen Notes',
        sourceUrl: 'javascript:alert(1)',
      }),
    });
    render(<RecipeGrabberWorkspace {...props} />);
    fireEvent.click(screen.getByRole('tab', { name: /Paste Recipe Text \/ HTML/i }));
    fireEvent.change(screen.getByLabelText(/Paste Raw Recipe Text or HTML/i), {
      target: { value: 'Coconut Curry Noodles\n8 oz noodles\nInstructions:\n1. Simmer.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Parse & Import Recipe/i }));
    await waitFor(() => expect(document.getElementById('save-grabbed-recipe-btn')).toBeTruthy());
    expect(screen.getByText('Pasted Kitchen Notes')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /View original source/i })).toBeNull();
  });
});

describe('UI-01-F1 — preview image reference allowlist', () => {
  it('canonicalizes remote image previews and rejects unsafe schemes and raw local paths', async () => {
    const props = baseProps({
      network: makeNetwork({
        image: "HTTPS://Example.COM:443/Curry Photo/chef's.jpg",
      }),
    });
    await importWithProps(props);
    const photo = screen.getByRole('img', { name: /Coconut Curry Noodles recipe photograph/i });
    expect(photo.getAttribute('src')).toBe('https://example.com/Curry%20Photo/chef%27s.jpg');
    expect(photo.getAttribute('referrerpolicy')).toBe('no-referrer');

    const imageInput = screen.getByLabelText(/Image URL or Vault asset reference/i);
    for (const unsafe of [
      'javascript:alert(1)',
      'data:image/svg+xml,<svg onload=alert(1)>',
      'file:///etc/passwd',
      'ftp://example.com/curry.jpg',
      'blob:https://foreign.example/not-owned',
      '/app-images/starter/not-approved.jpg',
      'Assets/curry.jpg',
      '//evil.example/curry.jpg',
    ]) {
      fireEvent.change(imageInput, { target: { value: unsafe } });
      await waitFor(() => expect(screen.queryByRole('img')).toBeNull());
      expect(screen.getByText('Photograph unavailable')).toBeTruthy();
    }
  });

  it('sanitizes preview inputs before the shared resolver without breaking authorized local resolution', async () => {
    expect(resolveSafePreviewImageReference("HTTPS://Example.COM:443/Curry Photo/chef's.jpg", null)).toBe(
      'https://example.com/Curry%20Photo/chef%27s.jpg',
    );
    expect(resolveSafePreviewImageReference(APPROVED_STARTER_IMAGE, null)).toBe(APPROVED_STARTER_IMAGE);
    expect(resolveSafePreviewImageReference('javascript:alert(1)', null)).toBeUndefined();
    expect(resolveSafePreviewImageReference('data:image/png;base64,AAAA', null)).toBeUndefined();
    expect(resolveSafePreviewImageReference('blob:https://foreign.example/x', null)).toBeUndefined();
    expect(resolveSafePreviewImageReference('Assets/chef\'s curry.jpg', null)).toBe(
      'Assets/chef%27s curry.jpg',
    );

    const scope = createVaultAssetScope(31, { active: true });
    activeScopes.push(scope);
    scope.registerAsset("Assets/chef's curry.jpg", new Blob(['curry'], { type: 'image/jpeg' }));
    const ownedBlobUrl = scope.get("Assets/chef's curry.jpg")?.blobUrl;
    expect(ownedBlobUrl).toBeTruthy();
    expect(resolveSafePreviewImageReference("Assets/chef's curry.jpg", scope)).toBe(
      'Assets/chef%27s curry.jpg',
    );

    const props = baseProps({
      network: makeNetwork({ image: "Assets/chef's curry.jpg" }),
    });
    await importWithProps(props, 'https://example.com/coconut-curry', (children) => (
      <VaultAssetScopeProvider scope={scope}>{children}</VaultAssetScopeProvider>
    ));
    const photo = screen.getByRole('img', { name: /Coconut Curry Noodles recipe photograph/i });
    expect(photo.getAttribute('src')).toBe(ownedBlobUrl);
  });

  it('allows exact approved bundled Starter images and rejects unapproved app-image paths', async () => {
    expect(resolveSafePreviewImageUrl(APPROVED_STARTER_IMAGE, null)).toBe(APPROVED_STARTER_IMAGE);
    expect(resolveSafePreviewImageUrl('/app-images/starter/not-approved.jpg', null)).toBeNull();

    const props = baseProps({
      network: makeNetwork({ image: APPROVED_STARTER_IMAGE }),
    });
    await importWithProps(props);
    const photo = screen.getByRole('img', { name: /Coconut Curry Noodles recipe photograph/i });
    expect(photo.getAttribute('src')).toBe(APPROVED_STARTER_IMAGE);
  });

  it('allows an authorized active-scope local Vault image resolved to the owned object URL', async () => {
    const scope = createVaultAssetScope(11, { active: true });
    activeScopes.push(scope);
    scope.registerAsset('Assets/curry.jpg', new Blob(['curry'], { type: 'image/jpeg' }));
    const ownedBlobUrl = scope.get('Assets/curry.jpg')?.blobUrl;
    expect(ownedBlobUrl).toBeTruthy();
    expect(resolveSafePreviewImageUrl(ownedBlobUrl, scope)).toBe(ownedBlobUrl);

    const props = baseProps({
      network: makeNetwork({ image: 'Assets/curry.jpg' }),
    });
    await importWithProps(props, 'https://example.com/coconut-curry', (children) => (
      <VaultAssetScopeProvider scope={scope}>{children}</VaultAssetScopeProvider>
    ));
    const photo = screen.getByRole('img', { name: /Coconut Curry Noodles recipe photograph/i });
    expect(photo.getAttribute('src')).toBe(ownedBlobUrl);

    // Markdown parity keeps the editable local Vault reference.
    fireEvent.click(screen.getByRole('tab', { name: /Obsidian Markdown \(\.md\)/i }));
    expect(screen.getByTestId('rg-markdown-preview').textContent).toContain('image: Assets/curry.jpg');
    fireEvent.click(screen.getByRole('tab', { name: /Visual Recipe Note/i }));
    expect(screen.getByRole('img').getAttribute('src')).toBe(ownedBlobUrl);

    // A deactivated scope or foreign scope can never present the retired URL.
    act(() => scope.deactivate());
    await waitFor(() => expect(screen.queryByRole('img')).toBeNull());
    expect(screen.getByText('Photograph unavailable')).toBeTruthy();

    const foreign = createVaultAssetScope(12, { active: true });
    activeScopes.push(foreign);
    expect(resolveSafePreviewImageUrl(ownedBlobUrl, foreign)).toBeNull();
  });

  it('allows trusted application-generated temporary preview object URLs and rejects foreign blobs', async () => {
    const tempUrl = createTemporaryPreviewUrl(new Blob(['preview'], { type: 'image/png' }), 'test');
    try {
      expect(resolveSafePreviewImageUrl(tempUrl, null)).toBe(tempUrl);
      expect(resolveSafePreviewImageUrl('blob:https://foreign.example/x', null)).toBeNull();

      const props = baseProps({
        network: makeNetwork({ image: tempUrl }),
      });
      await importWithProps(props);
      const photo = screen.getByRole('img', { name: /Coconut Curry Noodles recipe photograph/i });
      expect(photo.getAttribute('src')).toBe(tempUrl);
    } finally {
      releaseTemporaryPreviewUrl(tempUrl);
    }
  });

  it('rejects a foreign-scope blob URL when the current Vault scope does not own it', async () => {
    const owner = createVaultAssetScope(21, { active: true });
    const other = createVaultAssetScope(22, { active: true });
    activeScopes.push(owner, other);
    owner.registerAsset('Assets/secret.jpg', new Blob(['secret'], { type: 'image/jpeg' }));
    const foreignBlobUrl = owner.get('Assets/secret.jpg')?.blobUrl;
    expect(foreignBlobUrl).toBeTruthy();
    expect(resolveSafePreviewImageUrl(foreignBlobUrl, other)).toBeNull();

    const props = baseProps({
      network: makeNetwork({ image: foreignBlobUrl }),
    });
    await importWithProps(props, 'https://example.com/coconut-curry', (children) => (
      <VaultAssetScopeProvider scope={other}>{children}</VaultAssetScopeProvider>
    ));
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.getByText('Photograph unavailable')).toBeTruthy();
  });
});
