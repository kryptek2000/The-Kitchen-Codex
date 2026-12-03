/**
 * NUT-AUTH-01 PRE-FIX evidence generator — DISPOSABLE DIAGNOSTIC ONLY.
 *
 * This script demonstrates the unguarded raw rebase/serializer behavior that
 * existed before NUT-AUTH-02. It is retained as historical evidence and must
 * NOT be treated as the current App behavior. The current standing-save guard
 * withholds a mixed draft before this writer path is reached.
 *
 * Writes synthetic Markdown under /tmp/opencode/nut-auth-01-evidence.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { applyAdvancedNutrition } from '../../src/application/advancedNutritionApply';
import { rebaseRecipeOntoLatest } from '../../src/application/recipeWriteCoordination';
import { createAdvancedNutritionSession } from '../../src/core/nutritionV2/phase4/session';
import { adaptRecipe } from '../../src/core/nutritionV2/phase4/adapt';
import { buildCalculationRequest, buildReviewRows } from '../../src/core/nutritionV2/phase4/rows';
import { INITIAL_PHASE4_STATE, phase4Reducer } from '../../src/core/nutritionV2/phase4/state';
import { phase4SessionIdentity } from '../../src/core/nutritionV2/phase4/types';
import type { AdvancedNutritionSession, Phase4State } from '../../src/core/nutritionV2/phase4';
import { nutritionAuthorityVaultScope } from '../../src/core/shiso/nutritionAuthority';
import { recipeIdentityOf, verifySaveGrant } from '../../src/core/shiso/saveAuthorization';
import { applyShisoIngredientEdits } from '../../src/core/shiso/recipeEditing';
import { parseObsidianRecipeMarkdown, serializeRecipeToObsidianMarkdown } from '../../src/utils/markdownParser';
import { buildMatchingBundle } from '../fixtures/usdaMatchingFixtures';
import type { ObsidianRecipe } from '../../src/types';

const OUT = '/tmp/opencode/nut-auth-01-evidence';
const ORIGINAL = `---
title: "Butter Toast"
tags:
  - food/recipes
category: Dinner
servings: 2
---
# Butter Toast
## Ingredients
- 57 g unsalted butter
- 5 g salt
## Instructions
1. Mix and serve.
`;

const BUNDLE = buildMatchingBundle([
  { fdcId: 7001, dataType: 'foundation', description: 'Butter, unsalted', caloriesAmount: 717, proteinAmount: 0.85 },
  { fdcId: 7002, dataType: 'sr_legacy', description: 'Salt, table', caloriesAmount: 0, proteinAmount: 0 },
]);
const created = createAdvancedNutritionSession(BUNDLE.manifest, BUNDLE.records);
if (!created.ok) throw new Error('fixture USDA session failed');
const SESSION: AdvancedNutritionSession = created.session;

function reviewed(recipe: ObsidianRecipe): Phase4State {
  const adaptation = adaptRecipe(recipe);
  if (!adaptation.ok) throw new Error('adapt failed');
  const adapted = adaptation.recipe;
  let state = phase4Reducer(INITIAL_PHASE4_STATE, {
    type: 'initialize',
    recipeKey: adapted.recipe_key,
    sessionIdentity: phase4SessionIdentity(SESSION.metadata()),
    rows: buildReviewRows(SESSION, adapted.adapted),
    baseServings: adapted.base_servings,
  });
  for (const row of state.rows) {
    if (row.outcome !== 'review_required') continue;
    const candidate = (row as unknown as { candidates?: Array<{ fdc_id: number }>; review?: { candidates?: Array<{ fdc_id: number }> } }).candidates?.[0]
      ?? (row as unknown as { review?: { candidates?: Array<{ fdc_id: number }> } }).review?.candidates?.[0];
    if (!candidate) continue;
    state = phase4Reducer(state, {
      type: 'select_match',
      lineRef: row.line_ref,
      choice: { kind: 'candidate', fdc_id: candidate.fdc_id, review_digest: row.review_digest as string },
    });
  }
  const seq = state.operationSeq;
  const result = SESSION.calculate(buildCalculationRequest(adapted.adapted, state));
  if (!result.ok) throw new Error('calculation failed');
  return phase4Reducer(state, { type: 'preview_succeeded', seq, recipeKey: state.recipeKey as string, preview: result.preview });
}

async function apply(recipe: ObsidianRecipe): Promise<ObsidianRecipe> {
  let updated: ObsidianRecipe | null = null;
  const result = await applyAdvancedNutrition({
    session: SESSION,
    recipe,
    state: reviewed(recipe),
    expectedMode: 'create',
    write: async (next: ObsidianRecipe) => { updated = next; },
  });
  if (!result.ok || !updated) throw new Error('Apply failed');
  return updated;
}

function save(base: ObsidianRecipe, working: ObsidianRecipe, via: 'standing_nutrition' | 'ui'): string {
  const scope = nutritionAuthorityVaultScope({ kind: 'filesystem', locator: '/tmp/disposable-vault' });
  const grant = via === 'standing_nutrition'
    ? { authorized: true as const, via, recipe_identity: recipeIdentityOf(base), vault_scope: scope, turn: 1, nutrition_applied: true as const }
    : { authorized: true as const, via, recipe_identity: '', turn: 0 };
  const verdict = verifySaveGrant(grant, recipeIdentityOf(base), scope);
  if (!verdict.ok) throw new Error('grant rejected');
  return serializeRecipeToObsidianMarkdown(rebaseRecipeOntoLatest(base, base, working));
}

(async () => {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  const base = parseObsidianRecipeMarkdown(ORIGINAL, 'Butter Toast.md', 'Recipes/Butter Toast.md');
  const adaptation = adaptRecipe(base);
  if (!adaptation.ok) throw new Error('adapt failed');
  const lineRef = adaptation.recipe.adapted[0]!.line_ref;
  const edited = applyShisoIngredientEdits(base, [{ line_ref: lineRef, new_amount: 60 }]);
  if (!edited.ok) throw new Error('edit failed');
  const working = edited.recipe as unknown as ObsidianRecipe;
  const applied = await apply(working);
  const workingC = {
    ...base,
    title: 'Pending Renamed Toast',
    notes: 'Pending note that was never separately saved.',
    instructions: [{ stepNumber: 1, text: 'Pending instruction change.' }],
  } as ObsidianRecipe;
  const appliedC = await apply(workingC);

  writeFileSync(join(OUT, '01-original.md'), ORIGINAL, 'utf8');
  writeFileSync(join(OUT, '02-working-after-shiso-edit.md'), serializeRecipeToObsidianMarkdown(working), 'utf8');
  writeFileSync(join(OUT, '03-after-standing-save.md'), save(base, applied, 'standing_nutrition'), 'utf8');
  writeFileSync(join(OUT, '04-after-manual-save.md'), save(base, applied, 'ui'), 'utf8');
  writeFileSync(join(OUT, '05-after-nonnutrition-working-copy.md'), save(base, appliedC, 'standing_nutrition'), 'utf8');

  const standing = save(base, applied, 'standing_nutrition');
  const ingredientsOf = (md: string) => {
    const match = md.match(/##\s*[^\n]*Ingredients\s*\n([\s\S]*?)\n##\s*[^\n]*Instructions/);
    return match?.[1]?.trim() ?? '<not found>';
  };
  console.log('ORIGINAL_INGREDIENTS');
  console.log(ingredientsOf(ORIGINAL));
  console.log('AFTER_STANDING_INGREDIENTS');
  console.log(ingredientsOf(standing));
  console.log('HAS_CODEX_NUTRITION', standing.includes('codex_nutrition:'));
  const nonNutrition = save(base, appliedC, 'standing_nutrition');
  console.log('NONNUTRITION_TITLE', nonNutrition.match(/^title: (.+)$/m)?.[1]);
  console.log('NONNUTRITION_NOTES_PRESENT', nonNutrition.includes('Pending note that was never separately saved.'));
  console.log('EVIDENCE_DIR', OUT);
})();
