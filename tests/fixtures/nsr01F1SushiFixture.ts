/**
 * TKC-NSR-01-F1 disposable Sushi acceptance fixture.
 *
 * Repository-owned, synthetic recipe lines only; the pinned authenticated USDA
 * bundle provides the deterministic matches. The initial saved review is
 * produced through the REAL Phase 4 analyzer and Phase 5 authorization:
 * exactly five resolved ingredient lines and ten unresolved lines.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { composeAdvancedNutritionSessionFromBundle } from '../../src/core/nutritionV2/runtime';
import { USDA_BUNDLE_RELEASE_LOCK } from '../../src/core/nutritionV2/usda/releaseLock';
import { createShisoNutritionReviewController } from '../../src/application/shisoNutritionReview';
import { authorizeNutritionPersistence } from '../../src/core/nutritionV2/phase5';
import {
  parseObsidianRecipeMarkdown,
  serializeRecipeToObsidianMarkdown,
} from '../../src/utils/markdownParser';
import type { AdvancedNutritionSession } from '../../src/core/nutritionV2/phase4';
import type { AdvancedNutritionBlock } from '../../src/core/nutritionV2/schema';
import type { ObsidianRecipe } from '../../src/types';

export const NSR01_F1_SUSHI_TITLE = 'California-Style Sushi Rolls';
export const NSR01_F1_SUSHI_PATH = 'Recipes/California-Style Sushi Rolls.md';

export const NSR01_F1_SUSHI_LINES: ReadonlyArray<string> = Object.freeze([
  '1.5 cup Japanese short-grain rice, uncooked, rinsed until the water is mostly clear',
  '1.75 cup water',
  '3 tbsp unseasoned rice vinegar',
  '1 tbsp sugar',
  '0.5 tsp fine salt',
  '4 sheet nori, cut in half crosswise',
  '8 oz imitation crab, pulled into thin strips',
  '1 medium ripe avocado, cut into thin lengthwise slices',
  '0.5 medium English cucumber, seeded if needed and cut into thin sticks',
  '2 tbsp mayonnaise',
  '1 serving soy sauce, for serving',
  '1 serving pickled ginger, for serving',
  '1 serving wasabi, for serving',
  '1 tsp mirin',
  '2 tbsp tobiko',
]);

export const NSR01_F1_SUSHI_MARKDOWN = `---
title: "${NSR01_F1_SUSHI_TITLE}"
tags:
  - food/recipes
servings: 4
---
# ${NSR01_F1_SUSHI_TITLE}
## Ingredients
${NSR01_F1_SUSHI_LINES.map((line) => `- ${line}`).join('\n')}
## Instructions
1. Combine the rice and water in a saucepan, bring to a boil, cover, reduce the heat to low, and cook until the water is absorbed and the rice is tender, about 15 minutes.
2. Stir the rice vinegar, sugar, and salt into the hot rice until dissolved and cool the rice to just warm.
3. Mix the imitation crab with the mayonnaise; slice the avocado and cucumber.
4. Arrange the rice, crab mixture, avocado, and cucumber over the nori and roll tightly. Slice and serve with soy sauce, pickled ginger, wasabi, mirin, and tobiko.
`;

export interface Nsr01F1SushiFixture {
  readonly markdown: string;
  readonly recipe: ObsidianRecipe;
  readonly block: AdvancedNutritionBlock;
  readonly resolvedLineRefs: ReadonlyArray<string>;
  readonly unresolvedLineRefs: ReadonlyArray<string>;
}

function defaultBundleDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, '../../data/advanced-nutrition/usda/usda_fdc_1f3e3068a7ae0702f360d1caae40a628');
}

export function loadPinnedNutritionSession(bundleDir = defaultBundleDir()): Promise<AdvancedNutritionSession> {
  return composeAdvancedNutritionSessionFromBundle({
    files: USDA_BUNDLE_RELEASE_LOCK.artifact_filenames.map((name) => ({
      name,
      bytes: new Uint8Array(readFileSync(join(bundleDir, name))),
    })),
  }).then((result) => {
    if (!result.ok) throw new Error('NSR-01-F1 pinned USDA fixture bundle failed to compose');
    return result.session;
  });
}

export async function buildNsr01F1SushiFixture(
  session?: AdvancedNutritionSession,
  bundleDir?: string,
): Promise<Nsr01F1SushiFixture> {
  const activeSession = session ?? await loadPinnedNutritionSession(bundleDir);
  const recipe = parseObsidianRecipeMarkdown(
    NSR01_F1_SUSHI_MARKDOWN,
    'California-Style Sushi Rolls.md',
    NSR01_F1_SUSHI_PATH,
  );
  const controller = createShisoNutritionReviewController(recipe, activeSession);
  if (controller === null) throw new Error('NSR-01-F1 Sushi fixture could not be adapted');
  const analysis = controller.analyze();
  if (!analysis.ok) throw new Error('NSR-01-F1 Sushi fixture analysis failed');
  const state = controller.getState();
  const resolvedLineRefs = state.preview?.ingredients
    .filter((entry) => entry.outcome === 'calculated' && typeof entry.resolved_grams === 'number')
    .map((entry) => entry.line_ref) ?? [];
  const unresolvedLineRefs = state.rows
    .map((row) => row.line_ref)
    .filter((lineRef) => !resolvedLineRefs.includes(lineRef));
  if (resolvedLineRefs.length !== 5 || unresolvedLineRefs.length !== 10) {
    throw new Error(`NSR-01-F1 Sushi fixture expected 5 resolved / 10 unresolved, got ${resolvedLineRefs.length}/${unresolvedLineRefs.length}`);
  }
  const authorized = authorizeNutritionPersistence({
    session: activeSession,
    recipe,
    state,
    computedAt: '2026-12-31T00:00:00.000Z',
  });
  if (authorized.ok === false) {
    throw new Error(`NSR-01-F1 initial saved review was not authorized: ${authorized.failure.code}`);
  }
  const block = authorized.candidate.block;
  const markdown = serializeRecipeToObsidianMarkdown({ ...recipe, codexNutrition: block });
  const parsed = parseObsidianRecipeMarkdown(
    markdown,
    'California-Style Sushi Rolls.md',
    NSR01_F1_SUSHI_PATH,
  );
  if (!parsed.codexNutrition) throw new Error('NSR-01-F1 initial saved review did not round-trip through Markdown');
  return Object.freeze({
    markdown,
    recipe,
    block,
    resolvedLineRefs: Object.freeze(resolvedLineRefs),
    unresolvedLineRefs: Object.freeze(unresolvedLineRefs),
  });
}
