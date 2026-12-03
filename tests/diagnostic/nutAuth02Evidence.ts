/**
 * NUT-AUTH-02 evidence generator — DISPOSABLE DIAGNOSTIC ONLY.
 * Uses the production authority validators and serializer to record the
 * corrected Phase A/B behavior. No personal Vault or provider calls.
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
import {
  createNutritionWriteAuthority,
  validateNutritionWriteAuthority,
} from '../../src/core/shiso/nutritionWriteAuthority';
import { applyShisoIngredientEdits } from '../../src/core/shiso/recipeEditing';
import { parseObsidianRecipeMarkdown, serializeRecipeToObsidianMarkdown } from '../../src/utils/markdownParser';
import { buildMatchingBundle } from '../fixtures/usdaMatchingFixtures';
import type { ObsidianRecipe } from '../../src/types';

const OUT = '/tmp/opencode/nut-auth-02-evidence';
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
const SCOPE = nutritionAuthorityVaultScope({ kind: 'filesystem', locator: '/tmp/nut-auth-02-evidence-vault' });

function reviewed(recipe: ObsidianRecipe): Phase4State {
  const adaptation = adaptRecipe(recipe);
  if (!adaptation.ok) throw new Error('adapt failed');
  const adapted = adaptation.recipe;
  let state = phase4Reducer(INITIAL_PHASE4_STATE, {
    type: 'initialize', recipeKey: adapted.recipe_key,
    sessionIdentity: phase4SessionIdentity(SESSION.metadata()),
    rows: buildReviewRows(SESSION, adapted.adapted), baseServings: adapted.base_servings,
  });
  for (const row of state.rows) {
    if (row.outcome !== 'review_required') continue;
    const candidate = (row as unknown as { candidates?: Array<{ fdc_id: number }>; review?: { candidates?: Array<{ fdc_id: number }> } }).candidates?.[0]
      ?? (row as unknown as { review?: { candidates?: Array<{ fdc_id: number }> } }).review?.candidates?.[0];
    if (!candidate) continue;
    state = phase4Reducer(state, {
      type: 'select_match', lineRef: row.line_ref,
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
    session: SESSION, recipe, state: reviewed(recipe), expectedMode: 'create',
    write: async (next: ObsidianRecipe) => { updated = next; },
  });
  if (!result.ok || !updated) throw new Error('Apply failed');
  return updated;
}

function authority(base: ObsidianRecipe, working: ObsidianRecipe, applied: ObsidianRecipe, refs: readonly string[] = []) {
  const result = createNutritionWriteAuthority({
    base, reviewed: working, applied, vaultScope: SCOPE, operationId: 'evidence-op', authorizedIngredientLineRefs: refs,
  });
  if (!result.ok) throw new Error('authority failed');
  return result.authority;
}

function write(name: string, markdown: string): void {
  writeFileSync(join(OUT, name), markdown, 'utf8');
}

(async () => {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  const base = parseObsidianRecipeMarkdown(ORIGINAL, 'Butter Toast.md', 'Recipes/Butter Toast.md');
  const adaptation = adaptRecipe(base);
  if (!adaptation.ok) throw new Error('adapt failed');
  const edited = applyShisoIngredientEdits(base, [{ line_ref: adaptation.recipe.adapted[0]!.line_ref, new_amount: 60 }]);
  if (!edited.ok) throw new Error('edit failed');
  const working = edited.recipe as unknown as ObsidianRecipe;
  const applied = await apply(working);

  write('01-original.md', ORIGINAL);
  write('02-working-after-shiso-edit.md', serializeRecipeToObsidianMarkdown(working));
  const withheld = validateNutritionWriteAuthority({
    authority: authority(base, working, applied), base, working: applied, vaultScope: SCOPE,
  });
  write('03-standing-withheld-original.md', ORIGINAL);
  write('04-after-manual-save.md', serializeRecipeToObsidianMarkdown(rebaseRecipeOntoLatest(base, base, applied)));

  const reviewedAdaptation = adaptRecipe(working);
  if (!reviewedAdaptation.ok) throw new Error('working adapt failed');
  const authorized = validateNutritionWriteAuthority({
    authority: authority(base, working, applied, [reviewedAdaptation.recipe.adapted[0]!.line_ref]),
    base, working: applied, vaultScope: SCOPE,
  });
  write('05-authorized-correction.md', serializeRecipeToObsidianMarkdown(rebaseRecipeOntoLatest(base, base, applied)));

  console.log('WITHHELD', JSON.stringify(withheld));
  console.log('AUTHORIZED', JSON.stringify(authorized));
  console.log('EVIDENCE_DIR', OUT);
})();
