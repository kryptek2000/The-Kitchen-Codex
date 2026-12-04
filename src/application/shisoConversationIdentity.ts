/**
 * SHISO conversation identity — ONE resolver for every conversation surface.
 *
 * The compact modal, the full-page workspace and the application shell must
 * agree on which transcript a turn belongs to. They previously derived the key
 * independently (the shell from the selected recipe, the surface from its
 * recipe prop), which made an override/context transition the only place where
 * the two could disagree.
 *
 * This module is deliberately pure: it owns no state, performs no I/O, and
 * never decides whether a recipe is accessible. It maps a trusted entry surface
 * plus an already-resolved stable recipe identity to the canonical conversation
 * context, and resolves an explicitly selected transcript only when it belongs
 * to that context. Unknown/foreign keys fall back to the context's default key,
 * which fails closed to the surface the user is actually in.
 */

export type ShisoConversationSurface = 'global' | 'recipe' | 'nutrition' | 'create';

/** `'global'`, `'create'`, or `'recipe:<stable identity>'`. */
export type ShisoConversationContextKey = string;

/**
 * Canonical context key for an entry surface. A recipe/nutrition surface with
 * no resolvable recipe is the global surface, matching the application shell.
 */
export function shisoConversationContextKeyFor(
  source: ShisoConversationSurface,
  stableRecipeIdentity: string,
): ShisoConversationContextKey {
  if (source === 'create') return 'create';
  if (source === 'global') return 'global';
  return stableRecipeIdentity.length > 0 ? `recipe:${stableRecipeIdentity}` : 'global';
}

/**
 * Whether a stored/instance key belongs to a context.
 *
 * - Global preserves legacy named records (`global:*`) but never accepts a
 *   recipe or creation instance.
 * - Create accepts only the create surface and its instances.
 * - Recipe accepts the bare context key and `::`-suffixed instances of it.
 */
export function shisoConversationKeyBelongsToContext(
  conversationKey: string,
  contextKey: ShisoConversationContextKey,
): boolean {
  if (contextKey === 'global') {
    return conversationKey === 'global'
      || conversationKey.startsWith('global:')
      // The exact legacy Create key is a Create transcript, not an unnamed
      // global conversation. It must only restore in the Create surface.
      || (conversationKey !== 'create'
        && !conversationKey.startsWith('recipe:')
        && !conversationKey.startsWith('create:'));
  }
  if (contextKey === 'create') {
    return conversationKey === 'create' || conversationKey.startsWith('create:');
  }
  return conversationKey === contextKey || conversationKey.startsWith(`${contextKey}::`);
}

/** The context a stored/instance key belongs to, independent of the live surface. */
export function shisoConversationContextKeyOf(conversationKey: string): ShisoConversationContextKey {
  if (conversationKey === 'global' || conversationKey.startsWith('global:')) return 'global';
  if (conversationKey === 'create' || conversationKey.startsWith('create:')) return 'create';
  if (conversationKey.startsWith('recipe:')) {
    return `recipe:${conversationKey.slice('recipe:'.length).split('::', 1)[0]}`;
  }
  return conversationKey;
}

export interface ResolvedShisoConversationKey {
  /** The context of the surface that is open RIGHT NOW. */
  readonly contextKey: ShisoConversationContextKey;
  /** The transcript the surface must display for that context. */
  readonly activeKey: string;
  /** True when an explicit instance override was accepted for this context. */
  readonly usesOverride: boolean;
}

/**
 * Resolves the transcript for a surface. An override from another context is
 * never adopted; the caller may separately decide to clear the stale pointer.
 */
export function resolveShisoConversationKey(input: {
  readonly source: ShisoConversationSurface;
  readonly stableRecipeIdentity: string;
  readonly overrideKey: string | null;
}): ResolvedShisoConversationKey {
  const contextKey = shisoConversationContextKeyFor(input.source, input.stableRecipeIdentity);
  const overrideKey = input.overrideKey;
  const usesOverride = overrideKey !== null
    && shisoConversationKeyBelongsToContext(overrideKey, contextKey);
  return Object.freeze({
    contextKey,
    activeKey: usesOverride && overrideKey !== null ? overrideKey : contextKey,
    usesOverride,
  });
}
