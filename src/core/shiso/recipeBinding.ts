/**
 * SHISO R2 stabilization — recipe binding policy.
 *
 * A global or creation conversation must never inherit the recipe that happens
 * to be selected in the Vault UI. Only an explicit in-conversation selection
 * (or a saved creation draft) may bind a recipe. Recipe/nutrition entry points
 * legitimately use their explicit recipe context.
 */
export type ShisoBindingSource = 'global' | 'recipe' | 'nutrition' | 'create';

export function shisoAllowsAmbientRecipe(source: ShisoBindingSource): boolean {
  return source !== 'global' && source !== 'create';
}

export function resolveShisoBoundRecipe<T>(
  source: ShisoBindingSource,
  explicit: T | null,
  ambient: T | null,
): T | null {
  if (explicit !== null) return explicit;
  return shisoAllowsAmbientRecipe(source) ? ambient : null;
}
