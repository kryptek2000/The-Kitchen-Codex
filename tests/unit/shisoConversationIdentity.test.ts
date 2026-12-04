/**
 * SHISO conversation identity — one canonical mapping for the shell, the
 * compact chat and the full-page workspace.
 *
 * Pure and hermetic: no adapter, provider, Vault or personal data.
 */
import { describe, expect, it } from 'vitest';

import {
  resolveShisoConversationKey,
  shisoConversationContextKeyFor,
  shisoConversationContextKeyOf,
  shisoConversationKeyBelongsToContext,
} from '../../src/application/shisoConversationIdentity';

describe('SHISO conversation identity', () => {
  it('maps every surface to one canonical context', () => {
    expect(shisoConversationContextKeyFor('global', 'Recipe A')).toBe('global');
    expect(shisoConversationContextKeyFor('create', 'Recipe A')).toBe('create');
    expect(shisoConversationContextKeyFor('recipe', 'Recipe A')).toBe('recipe:Recipe A');
    expect(shisoConversationContextKeyFor('nutrition', 'Recipe A')).toBe('recipe:Recipe A');
    // A recipe surface without a resolvable recipe is the global surface.
    expect(shisoConversationContextKeyFor('recipe', '')).toBe('global');
    expect(shisoConversationContextKeyFor('nutrition', '')).toBe('global');
  });

  it('accepts only keys that belong to the current context', () => {
    expect(shisoConversationKeyBelongsToContext('global', 'global')).toBe(true);
    expect(shisoConversationKeyBelongsToContext('global:sunday', 'global')).toBe(true);
    expect(shisoConversationKeyBelongsToContext('recipe:Recipe A', 'global')).toBe(false);
    expect(shisoConversationKeyBelongsToContext('create', 'global')).toBe(false);
    expect(shisoConversationKeyBelongsToContext('create:abc', 'global')).toBe(false);

    expect(shisoConversationKeyBelongsToContext('create', 'create')).toBe(true);
    expect(shisoConversationKeyBelongsToContext('create:abc', 'create')).toBe(true);
    expect(shisoConversationKeyBelongsToContext('global', 'create')).toBe(false);

    expect(shisoConversationKeyBelongsToContext('recipe:Recipe A', 'recipe:Recipe A')).toBe(true);
    expect(shisoConversationKeyBelongsToContext('recipe:Recipe A::fresh', 'recipe:Recipe A')).toBe(true);
    expect(shisoConversationKeyBelongsToContext('recipe:Recipe B', 'recipe:Recipe A')).toBe(false);
    expect(shisoConversationKeyBelongsToContext('recipe:Recipe A::fresh', 'recipe:Recipe B')).toBe(false);
  });

  it('strips instance suffixes to recover the owning context', () => {
    expect(shisoConversationContextKeyOf('global')).toBe('global');
    expect(shisoConversationContextKeyOf('global:sunday')).toBe('global');
    expect(shisoConversationContextKeyOf('create')).toBe('create');
    expect(shisoConversationContextKeyOf('create:abc')).toBe('create');
    expect(shisoConversationContextKeyOf('recipe:Recipe A')).toBe('recipe:Recipe A');
    expect(shisoConversationContextKeyOf('recipe:Recipe A::fresh')).toBe('recipe:Recipe A');
  });

  it('adopts an owner override only in its own context', () => {
    expect(resolveShisoConversationKey({
      source: 'global',
      stableRecipeIdentity: '',
      overrideKey: 'global:sunday',
    })).toMatchObject({ contextKey: 'global', activeKey: 'global:sunday', usesOverride: true });

    expect(resolveShisoConversationKey({
      source: 'global',
      stableRecipeIdentity: '',
      overrideKey: 'recipe:Recipe A',
    })).toMatchObject({ contextKey: 'global', activeKey: 'global', usesOverride: false });

    expect(resolveShisoConversationKey({
      source: 'recipe',
      stableRecipeIdentity: 'Recipe A',
      overrideKey: 'recipe:Recipe A::fresh',
    })).toMatchObject({ contextKey: 'recipe:Recipe A', activeKey: 'recipe:Recipe A::fresh', usesOverride: true });

    expect(resolveShisoConversationKey({
      source: 'recipe',
      stableRecipeIdentity: 'Recipe A',
      overrideKey: null,
    })).toMatchObject({ contextKey: 'recipe:Recipe A', activeKey: 'recipe:Recipe A', usesOverride: false });
  });
});
