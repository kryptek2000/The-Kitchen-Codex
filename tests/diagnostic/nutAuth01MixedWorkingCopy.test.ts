/**
 * NUT-AUTH-02 regression + reproduction — DISPOSABLE ONLY.
 *
 * Uncommitted diagnostic instrumentation. Uses synthetic USDA fixtures,
 * disposable temporary directories, real Apply, real authority validation,
 * real rebase and real Markdown serialization. No personal Vault or provider.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { applyAdvancedNutrition } from '../../src/application/advancedNutritionApply';
import { enqueueRecipeWrite, rebaseRecipeOntoLatest } from '../../src/application/recipeWriteCoordination';
import { createAdvancedNutritionSession } from '../../src/core/nutritionV2/phase4/session';
import { adaptRecipe } from '../../src/core/nutritionV2/phase4/adapt';
import { buildCalculationRequest, buildReviewRows } from '../../src/core/nutritionV2/phase4/rows';
import { INITIAL_PHASE4_STATE, phase4Reducer } from '../../src/core/nutritionV2/phase4/state';
import { phase4SessionIdentity } from '../../src/core/nutritionV2/phase4/types';
import type { AdvancedNutritionSession, Phase4State } from '../../src/core/nutritionV2/phase4';
import { grantNutritionAuthority, nutritionAuthorityEnabled, nutritionAuthorityVaultScope } from '../../src/core/shiso/nutritionAuthority';
import { recipeIdentityOf, verifySaveGrant } from '../../src/core/shiso/saveAuthorization';
import { applyShisoIngredientEdits } from '../../src/core/shiso/recipeEditing';
import { extendWorkingRecipe } from '../../src/core/shiso/workingRecipe';
import {
  createNutritionWriteAuthority,
  validateNutritionWriteAuthority,
  type NutritionWriteAuthority,
} from '../../src/core/shiso/nutritionWriteAuthority';
import {
  parseObsidianRecipeMarkdown,
  serializeRecipeToObsidianMarkdown,
} from '../../src/utils/markdownParser';
import { buildMatchingBundle } from '../fixtures/usdaMatchingFixtures';
import type { ObsidianRecipe } from '../../src/types';

const BUNDLE = buildMatchingBundle([
  { fdcId: 7001, dataType: 'foundation', description: 'Butter, unsalted', caloriesAmount: 717, proteinAmount: 0.85 },
  { fdcId: 7002, dataType: 'sr_legacy', description: 'Salt, table', caloriesAmount: 0, proteinAmount: 0 },
]);
const SESSION_RESULT = createAdvancedNutritionSession(BUNDLE.manifest, BUNDLE.records);
if (!SESSION_RESULT.ok) throw new Error('fixture USDA session failed');
const SESSION: AdvancedNutritionSession = SESSION_RESULT.session;

const ORIGINAL_MARKDOWN = `---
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

const roots: string[] = [];
afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function fixture(): { base: ObsidianRecipe; root: string; path: string } {
  const root = mkdtempSync(join(tmpdir(), 'tkc-nut-auth-02-'));
  roots.push(root);
  const path = join(root, 'Recipes', 'Butter Toast.md');
  mkdirSync(join(root, 'Recipes'), { recursive: true });
  writeFileSync(path, ORIGINAL_MARKDOWN, 'utf8');
  return {
    base: parseObsidianRecipeMarkdown(ORIGINAL_MARKDOWN, 'Butter Toast.md', 'Recipes/Butter Toast.md'),
    root,
    path,
  };
}

function reviewedState(recipe: ObsidianRecipe): Phase4State {
  const adaptation = adaptRecipe(recipe);
  if (!adaptation.ok) throw new Error('fixture adaptation failed');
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
  if (!result.ok) throw new Error(`fixture calculation failed: ${(result as { ok: false; failure: { code: string } }).failure.code}`);
  return phase4Reducer(state, {
    type: 'preview_succeeded',
    seq,
    recipeKey: state.recipeKey as string,
    preview: result.preview,
  });
}

async function applyNutrition(working: ObsidianRecipe): Promise<ObsidianRecipe> {
  let updated: ObsidianRecipe | null = null;
  const result = await applyAdvancedNutrition({
    session: SESSION,
    recipe: working,
    state: reviewedState(working),
    expectedMode: 'create',
    write: async (next: ObsidianRecipe) => { updated = next; },
  });
  expect(result.ok).toBe(true);
  if (!updated) throw new Error('Apply did not produce a working recipe');
  return updated;
}

function authority(input: {
  base: ObsidianRecipe;
  reviewed: ObsidianRecipe;
  applied: ObsidianRecipe;
  scope: string;
  refs?: readonly string[];
}): NutritionWriteAuthority {
  const created = createNutritionWriteAuthority({
    base: input.base,
    reviewed: input.reviewed,
    applied: input.applied,
    vaultScope: input.scope,
    operationId: 'diagnostic-op',
    authorizedIngredientLineRefs: input.refs,
  });
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error(`authority creation failed: ${(created as { readonly ok: false; readonly reason: string }).reason}`);
  return created.authority;
}

function writeRebased(base: ObsidianRecipe, working: ObsidianRecipe): { markdown: string; persisted: ObsidianRecipe } {
  const toWrite = rebaseRecipeOntoLatest(base, base, working);
  const markdown = serializeRecipeToObsidianMarkdown(toWrite);
  const persisted = parseObsidianRecipeMarkdown(markdown, base.fileName, base.filePath);
  return { markdown, persisted };
}

function scopeFor(root: string): string {
  return nutritionAuthorityVaultScope({ kind: 'filesystem', locator: root });
}

function grantStanding(base: ObsidianRecipe, scope: string) {
  return {
    authorized: true as const,
    via: 'standing_nutrition' as const,
    recipe_identity: recipeIdentityOf(base),
    vault_scope: scope,
    turn: 1,
    nutrition_applied: true as const,
  };
}

function grantUi() {
  return {
    authorized: true as const,
    via: 'ui' as const,
    recipe_identity: '',
    turn: 0,
  };
}

function editedWorking(base: ObsidianRecipe): ObsidianRecipe {
  const adaptation = adaptRecipe(base);
  if (!adaptation.ok) throw new Error('fixture adaptation failed');
  const edited = applyShisoIngredientEdits(base, [{
    line_ref: adaptation.recipe.adapted[0]!.line_ref,
    new_amount: 60,
  }]);
  expect(edited.ok).toBe(true);
  if (!edited.ok) throw new Error('fixture edit failed');
  const working = extendWorkingRecipe<ObsidianRecipe, Record<string, unknown>>({
    current: null,
    base,
    working: edited.recipe as unknown as ObsidianRecipe,
    ledger: edited.ledger as never,
    changeLines: edited.applied.map((entry) => `${entry.before} → ${entry.after}`),
    maxChanges: 24,
  });
  return working.working;
}

describe('NUT-AUTH-02 — mixed working-copy authority', () => {
  it('A. clean standing nutrition persists nutrition without changing unrelated fields', async () => {
    const { base, root } = fixture();
    const working = await applyNutrition(base);
    const scope = scopeFor(root);
    const auth = authority({ base, reviewed: base, applied: working, scope });
    expect(validateNutritionWriteAuthority({ authority: auth, base, working, vaultScope: scope })).toMatchObject({
      ok: true,
      kind: 'nutrition_only',
    });
    expect(verifySaveGrant(grantStanding(base, scope), recipeIdentityOf(base), scope)).toEqual({ ok: true });
    const { persisted } = writeRebased(base, working);
    expect(persisted.ingredients[0]?.original).toBe('57 g unsalted butter');
    expect(persisted.codexNutrition).toMatchObject({ status: 'complete', sources: ['usda_fdc'] });
  });

  it('B. unauthorized pending ingredient edit is withheld and survives in the working copy', async () => {
    const { base, root, path } = fixture();
    const reviewed = editedWorking(base);
    const working = await applyNutrition(reviewed);
    const scope = scopeFor(root);
    const auth = authority({ base, reviewed, applied: working, scope });
    const validation = validateNutritionWriteAuthority({ authority: auth, base, working, vaultScope: scope });
    expect(validation).toMatchObject({ ok: false, reason: 'mixed_working_copy' });
    expect(validation.ok === false && validation.changedFields).toContain('ingredients');

    // No canonical write occurred: the original 57 g Markdown is untouched.
    expect(readFileSync(path, 'utf8')).toBe(ORIGINAL_MARKDOWN);
    // The pending 60 g edit and the applied review remain in the working copy.
    expect(working.ingredients[0]?.original).toBe('60 g unsalted butter');
    expect(working.codexNutrition).toMatchObject({ status: 'complete' });
  });

  it('C. unrelated title, instruction and note changes are withheld', async () => {
    const { base, root, path } = fixture();
    const reviewed = {
      ...base,
      title: 'Pending Renamed Toast',
      notes: 'Pending note that was never separately saved.',
      instructions: [{ stepNumber: 1, text: 'Pending instruction change.' }],
    } as ObsidianRecipe;
    const working = await applyNutrition(reviewed);
    const scope = scopeFor(root);
    const auth = authority({ base, reviewed, applied: working, scope });
    expect(validateNutritionWriteAuthority({ authority: auth, base, working, vaultScope: scope })).toMatchObject({
      ok: false,
      reason: 'mixed_working_copy',
    });
    expect(readFileSync(path, 'utf8')).toBe(ORIGINAL_MARKDOWN);
    expect(working.title).toBe('Pending Renamed Toast');
    expect(working.notes).toBe('Pending note that was never separately saved.');
  });

  it('D. an explicitly authorized ingredient correction persists with consistent nutrition', async () => {
    const { base, root } = fixture();
    const reviewed = editedWorking(base);
    const working = await applyNutrition(reviewed);
    const scope = scopeFor(root);
    const adapted = adaptRecipe(reviewed);
    if (!adapted.ok) throw new Error('adaptation failed');
    const auth = authority({
      base,
      reviewed,
      applied: working,
      scope,
      refs: [adapted.recipe.adapted[0]!.line_ref],
    });
    expect(validateNutritionWriteAuthority({ authority: auth, base, working, vaultScope: scope })).toMatchObject({
      ok: true,
      kind: 'authorized_mixed',
    });
    const { persisted } = writeRebased(base, working);
    expect(persisted.ingredients[0]?.original).toBe('60 g unsalted butter');
    expect(persisted.codexNutrition).toMatchObject({ status: 'complete', sources: ['usda_fdc'] });
  });

  it('E. explicit manual Save writes the complete reviewed working recipe', async () => {
    const { base, root } = fixture();
    const reviewed = editedWorking(base);
    const working = await applyNutrition(reviewed);
    const scope = scopeFor(root);
    // No standing authority is consulted for a genuine UI Save; the explicit
    // user event authorizes the complete recipe.
    expect(verifySaveGrant(grantUi(), recipeIdentityOf(base), scope)).toEqual({ ok: true });
    const { persisted } = writeRebased(base, working);
    expect(persisted.ingredients[0]?.original).toBe('60 g unsalted butter');
    expect(persisted.codexNutrition).toMatchObject({ status: 'complete', sources: ['usda_fdc'] });
  });

  it('G. a queued concurrent change invalidates the reviewed snapshot before write', async () => {
    const { base, root } = fixture();
    const working = await applyNutrition(base);
    const scope = scopeFor(root);
    const auth = authority({ base, reviewed: base, applied: working, scope });

    const chains = new Map<string, Promise<void>>();
    let committed = base;
    const concurrent = { ...base, isFavorite: true } as ObsidianRecipe;
    await enqueueRecipeWrite(chains, concurrent, async () => {
      committed = rebaseRecipeOntoLatest(committed, base, concurrent);
    });

    const toWrite = rebaseRecipeOntoLatest(committed, base, working);
    expect(validateNutritionWriteAuthority({
      authority: auth,
      base: committed,
      working: toWrite,
      vaultScope: scope,
    })).toMatchObject({ ok: false, reason: 'stale_recipe' });
  });

  it('F. stale, substituted and missing authority fail closed', async () => {
    const { base, root } = fixture();
    const reviewed = editedWorking(base);
    const working = await applyNutrition(reviewed);
    const scope = scopeFor(root);
    const auth = authority({ base, reviewed, applied: working, scope });

    expect(validateNutritionWriteAuthority({
      authority: auth,
      base: { ...base, title: 'Changed Base' },
      working,
      vaultScope: scope,
    })).toMatchObject({ ok: false, reason: 'stale_recipe' });

    expect(validateNutritionWriteAuthority({
      authority: auth,
      base,
      working: { ...working, notes: 'Changed after review' },
      vaultScope: scope,
    })).toMatchObject({ ok: false, reason: 'stale_snapshot' });

    expect(validateNutritionWriteAuthority({
      authority: { ...auth, nutrition_fingerprint: 'substituted' },
      base,
      working,
      vaultScope: scope,
    })).toMatchObject({ ok: false, reason: 'nutrition_mismatch' });

    expect(validateNutritionWriteAuthority({
      authority: auth,
      base,
      working,
      vaultScope: 'vault:' + 'b'.repeat(64),
    })).toMatchObject({ ok: false, reason: 'stale_vault' });

    expect(validateNutritionWriteAuthority({
      authority: null,
      base,
      working,
      vaultScope: scope,
    })).toMatchObject({ ok: false, reason: 'missing_authority' });

    expect(verifySaveGrant(grantStanding(base, scope), recipeIdentityOf(base), 'vault:' + 'c'.repeat(64)))
      .toMatchObject({ ok: false, reason: 'stale_vault' });
    const grant = grantNutritionAuthority(scope);
    expect(nutritionAuthorityEnabled(grant, scope)).toBe(true);
    expect(nutritionAuthorityEnabled(null, scope)).toBe(false);
  });
});
