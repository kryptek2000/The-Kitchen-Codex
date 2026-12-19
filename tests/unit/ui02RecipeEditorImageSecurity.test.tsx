// @vitest-environment jsdom
/**
 * UI-02-F1 — Recipe Editor DOM/URL image-security regressions.
 *
 * Covers the CodeQL js/xss-through-dom remediation at the editor image trust
 * boundary: raw DOM text never enters the shared image resolver or img/src or
 * persisted recipe state without canonicalization and the accepted allowlist.
 * Legitimate Vault assets, approved bundled photos, canonical remote images,
 * authorized scope-owned previews and temporary previews continue to work.
 */

import React from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { RecipeEditorModal } from '../../src/components/RecipeEditorModal';
import { resolveSafePreviewImageReference, resolveSafePreviewImageUrl } from '../../src/components/RecipeGrabberModal';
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
import type { ObsidianRecipe } from '../../src/types';

const APPROVED_STARTER_IMAGE = '/app-images/starter/thai-green-coconut-curry.jpg';

function network(): NetworkAdapter {
  return {
    request: vi.fn(),
    get: vi.fn(),
    post: vi.fn(),
    getBytes: vi.fn(),
  } as unknown as NetworkAdapter;
}

function baseRecipe(overrides: Partial<ObsidianRecipe> = {}): ObsidianRecipe {
  return {
    id: 'r1',
    fileName: 'r1.md',
    filePath: 'Recipes/r1.md',
    rawMarkdown: '---\ntitle: Security Fixture\n---\n# Security Fixture',
    title: 'Security Fixture',
    tags: ['food/recipes'],
    category: 'Main Course',
    cuisine: 'American',
    prepTime: '',
    cookTime: '',
    servings: 4,
    difficulty: 'Easy',
    rating: 0,
    image: undefined,
    ingredients: [{ original: '1 cup stock', name: 'stock' }],
    instructions: [{ stepNumber: 1, text: 'Simmer.' }],
    callouts: [],
    wikilinks: [],
    dataviewFields: {},
    frontmatter: {},
    ...overrides,
  } as ObsidianRecipe;
}

let objectUrlCount = 0;
let scopes: VaultAssetScope[] = [];

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => undefined });
});

beforeEach(() => {
  objectUrlCount = 0;
  scopes = [];
  (URL as any).createObjectURL = vi.fn(() => `blob:http://127.0.0.1/ui02-security-${++objectUrlCount}`);
  (URL as any).revokeObjectURL = vi.fn();
});

afterEach(() => {
  for (const scope of scopes) {
    try {
      scope.deactivate();
    } catch {
      /* best effort */
    }
  }
  cleanup();
  vi.restoreAllMocks();
});

async function changeImageInput(value: string): Promise<HTMLInputElement> {
  const input = screen.getByPlaceholderText(
    /Assets\/filename\.jpg or https:\/\/\.\.\. food photo URL/i
  ) as HTMLInputElement;
  fireEvent.change(input, { target: { value } });
  return input;
}

describe('UI-02-F1 — Recipe Editor preview image allowlist', () => {
  it('canonicalizes safe remote photographs before the shared resolver and final img src', async () => {
    render(<RecipeEditorModal network={network()} onSave={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText('No photograph yet')).toBeTruthy();

    const input = await changeImageInput("HTTPS://Example.COM:443/Curry Photo/chef's.jpg");
    await waitFor(() => {
      const img = screen.getByAltText('Preview') as HTMLImageElement;
      expect(img.getAttribute('src')).toBe('https://example.com/Curry%20Photo/chef%27s.jpg');
      expect(img.getAttribute('referrerpolicy')).toBe('no-referrer');
    });
    // The editable field keeps the user's text (it is never overwritten).
    expect(input.value).toBe("HTTPS://Example.COM:443/Curry Photo/chef's.jpg");
  });

  it('keeps raw editable input while withstanding partial input and rejecting unsafe schemes', async () => {
    render(<RecipeEditorModal network={network()} onSave={vi.fn()} onClose={vi.fn()} />);

    // Typing an incomplete URL is preserved for editing and never reaches img src.
    const input = await changeImageInput('https://');
    expect(input.value).toBe('https://');
    expect(screen.queryByAltText('Preview')).toBeNull();
    expect(screen.getByText('No photograph yet')).toBeTruthy();

    const unsafeValues = [
      'javascript:alert(1)',
      'data:image/svg+xml,<svg onload=alert(1)>',
      'file:///etc/passwd',
      'ftp://example.com/curry.jpg',
      'blob:https://foreign.example/not-owned',
      '/app-images/starter/not-approved.jpg',
      '//evil.example/curry.jpg',
    ];
    for (const unsafe of unsafeValues) {
      const field = await changeImageInput(unsafe);
      expect(field.value).toBe(unsafe);
      await waitFor(() => expect(screen.queryByAltText('Preview')).toBeNull());
      expect(screen.getByText('No photograph yet')).toBeTruthy();
    }
  });

  it('allows exact approved bundled Starter images', async () => {
    render(<RecipeEditorModal network={network()} onSave={vi.fn()} onClose={vi.fn()} />);
    await changeImageInput(APPROVED_STARTER_IMAGE);
    await waitFor(() => {
      const img = screen.getByAltText('Preview') as HTMLImageElement;
      expect(img.getAttribute('src')).toBe(APPROVED_STARTER_IMAGE);
    });
  });

  it('resolves an authorized active-scope local Vault asset to its owned object URL', async () => {
    const scope = createVaultAssetScope(71, { active: true });
    scopes.push(scope);
    scope.registerAsset("Assets/chef's curry.jpg", new Blob(['curry'], { type: 'image/jpeg' }));
    const ownedBlobUrl = scope.get("Assets/chef's curry.jpg")?.blobUrl;
    expect(ownedBlobUrl).toBeTruthy();

    render(
      <VaultAssetScopeProvider scope={scope}>
        <RecipeEditorModal network={network()} onSave={vi.fn()} onClose={vi.fn()} />
      </VaultAssetScopeProvider>
    );
    await changeImageInput("Assets/chef's curry.jpg");
    await waitFor(() => {
      const img = screen.getByAltText('Preview') as HTMLImageElement;
      expect(img.getAttribute('src')).toBe(ownedBlobUrl);
    });
  });

  it('accepts trusted temporary previews and rejects foreign or unknown blob URLs', async () => {
    const tempUrl = createTemporaryPreviewUrl(
      new Blob(['preview'], { type: 'image/png' }),
      'ui02-editor-security'
    );
    try {
      render(
        <RecipeEditorModal
          initialRecipe={baseRecipe({ image: tempUrl })}
          network={network()}
          onSave={vi.fn()}
          onClose={vi.fn()}
        />
      );
      await waitFor(() =>
        expect(screen.getByAltText('Preview').getAttribute('src')).toBe(tempUrl)
      );
    } finally {
      cleanup();
      releaseTemporaryPreviewUrl(tempUrl);
    }

    // The released preview is no longer displayable.
    render(
      <RecipeEditorModal
        initialRecipe={baseRecipe({ image: tempUrl })}
        network={network()}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.queryByAltText('Preview')).toBeNull();
    expect(screen.getByText('No photograph yet')).toBeTruthy();
    cleanup();

    expect(resolveSafePreviewImageUrl('blob:https://foreign.example/x', null)).toBeNull();
    render(
      <RecipeEditorModal
        initialRecipe={baseRecipe({ image: 'blob:https://foreign.example/x' })}
        network={network()}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.queryByAltText('Preview')).toBeNull();
    expect(screen.getByText('No photograph yet')).toBeTruthy();
  });

  it('withholds a retired scope-owned blob after scope deactivation', async () => {
    const scope = createVaultAssetScope(72, { active: true });
    scopes.push(scope);
    scope.registerAsset('Assets/curry.jpg', new Blob(['curry'], { type: 'image/jpeg' }));
    const ownedBlobUrl = scope.get('Assets/curry.jpg')?.blobUrl;
    expect(ownedBlobUrl).toBeTruthy();

    render(
      <VaultAssetScopeProvider scope={scope}>
        <RecipeEditorModal
          initialRecipe={baseRecipe({ image: 'Assets/curry.jpg' })}
          network={network()}
          onSave={vi.fn()}
          onClose={vi.fn()}
        />
      </VaultAssetScopeProvider>
    );
    await waitFor(() =>
      expect(screen.getByAltText('Preview').getAttribute('src')).toBe(ownedBlobUrl)
    );
    scope.deactivate();
    await waitFor(() => expect(screen.queryByAltText('Preview')).toBeNull());
    expect(screen.getByText('No photograph yet')).toBeTruthy();
  });
});

describe('UI-02-F1 — Recipe Editor persistence boundary', () => {
  it('saves canonical safe remote references and never persists unsafe DOM input', async () => {
    const onSave = vi.fn(async (_recipe: ObsidianRecipe) => {});
    render(<RecipeEditorModal network={network()} onSave={onSave} onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Recipe Title'), {
      target: { value: 'Canonical Photo Recipe' },
    });
    await changeImageInput("HTTPS://Example.COM:443/Curry Photo/chef's.jpg");
    fireEvent.click(screen.getByRole('button', { name: 'Save Note to Vault' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const saved = onSave.mock.calls[0][0] as ObsidianRecipe;
    expect(saved.image).toBe('https://example.com/Curry%20Photo/chef%27s.jpg');
    expect(saved.rawMarkdown).toContain(
      'image: https://example.com/Curry%20Photo/chef%27s.jpg'
    );

    cleanup();
    onSave.mockClear();
    render(<RecipeEditorModal network={network()} onSave={onSave} onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Recipe Title'), {
      target: { value: 'Unsafe Photo Recipe' },
    });
    await changeImageInput('javascript:alert(1)');
    fireEvent.click(screen.getByRole('button', { name: 'Save Note to Vault' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const unsafeSaved = onSave.mock.calls[0][0] as ObsidianRecipe;
    expect(unsafeSaved.image).toBeUndefined();
    expect(JSON.stringify(unsafeSaved)).not.toContain('javascript:');
  });

  it('persists canonical Vault-local paths after authorized preview resolution', async () => {
    const scope = createVaultAssetScope(73, { active: true });
    scopes.push(scope);
    scope.registerAsset('Assets/curry.jpg', new Blob(['curry'], { type: 'image/jpeg' }));
    const ownedBlobUrl = scope.get('Assets/curry.jpg')?.blobUrl;
    expect(ownedBlobUrl).toBeTruthy();

    const onSave = vi.fn(async (_recipe: ObsidianRecipe) => {});
    render(
      <VaultAssetScopeProvider scope={scope}>
        <RecipeEditorModal network={network()} onSave={onSave} onClose={vi.fn()} />
      </VaultAssetScopeProvider>
    );
    fireEvent.change(screen.getByLabelText('Recipe Title'), {
      target: { value: 'Local Asset Recipe' },
    });
    await changeImageInput('Assets/curry.jpg');
    await waitFor(() =>
      expect(screen.getByAltText('Preview').getAttribute('src')).toBe(ownedBlobUrl)
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save Note to Vault' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const saved = onSave.mock.calls[0][0] as ObsidianRecipe;
    expect(saved.image).toBe('Assets/curry.jpg');
    expect(saved.rawMarkdown).toContain('image: Assets/curry.jpg');
    expect(saved.rawMarkdown).not.toContain('blob:');
  });

  it('keeps the shared security helper re-exports compatible with UI-01', () => {
    expect(resolveSafePreviewImageReference("HTTPS://Example.COM:443/a b.jpg", null)).toBe(
      'https://example.com/a%20b.jpg'
    );
    expect(resolveSafePreviewImageReference('javascript:alert(1)', null)).toBeUndefined();
    expect(resolveSafePreviewImageUrl('blob:https://foreign.example/x', null)).toBeNull();
  });
});
