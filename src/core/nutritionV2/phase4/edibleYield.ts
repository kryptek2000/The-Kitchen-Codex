/**
 * The Kitchen Codex — Phase 4 edible-yield choice builder.
 *
 * It converts SHISO's bounded culinary assumption (`60% of this purchased
 * bone-in mass is edible`) into the ONE selection the calculator re-verifies.
 * Every identifier, digest and gram value comes from an authenticated dry run;
 * the caller supplies only the percentage and the disclosed rationale.
 */

import { canonicalStringify, sha256Hex } from '../usda/digest';
import { parseIngredient } from '../matching/parse';
import { CALCULATION_VERSION } from '../calculation/types';
import {
  computeEdibleYieldSelectionDigest,
  edibleYieldGrams,
} from '../calculation/edibleYield';
import { selectionFromMatchChoice } from './rows';
import type { AdaptedIngredient, AdvancedNutritionSession, EdibleYieldChoice, Phase4State } from './types';

export const MAX_EDIBLE_YIELD_RATIONALE_CHARS = 240;

export interface EdibleYieldBuildInput {
  readonly lineRef: string;
  readonly fdcId: number;
  readonly yieldPercent: number;
  readonly rationale: string;
  readonly basis?: 'shiso_estimate' | 'authenticated_source';
}

export type EdibleYieldBuildResult =
  | { readonly ok: true; readonly choice: EdibleYieldChoice }
  | { readonly ok: false; readonly reason: string };

function rationaleDigest(rationale: string): string {
  return `sha256:${sha256Hex(rationale)}`;
}

export function buildEdibleYieldChoice(
  session: AdvancedNutritionSession,
  adapted: ReadonlyArray<AdaptedIngredient>,
  state: Phase4State,
  input: EdibleYieldBuildInput,
): EdibleYieldBuildResult {
  const row = state.rows.find((candidate) => candidate.line_ref === input.lineRef);
  const entry = adapted.find((candidate) => candidate.line_ref === input.lineRef);
  const match = state.matches[input.lineRef];
  if (!row || !entry) return { ok: false, reason: 'That ingredient line is no longer part of the current review.' };
  if (!match || match.fdc_id !== input.fdcId) {
    return { ok: false, reason: 'Select the USDA source for this line before stating how much of it is edible.' };
  }
  const rationale = input.rationale.trim().slice(0, MAX_EDIBLE_YIELD_RATIONALE_CHARS);
  if (rationale.length === 0) return { ok: false, reason: 'A one-line reason for the edible-yield assumption is required.' };
  const percent = input.yieldPercent;
  if (typeof percent !== 'number' || !Number.isFinite(percent) || percent <= 0 || percent >= 100) {
    return { ok: false, reason: 'The edible-yield percentage must be greater than 0 and less than 100.' };
  }
  const parsed = parseIngredient(entry.ingredient);
  if (!parsed.ok || parsed.parsed.measurement_kind !== 'mass' || parsed.parsed.grams === undefined) {
    return { ok: false, reason: 'An edible-yield assumption applies only to a line that declares its own purchased mass (g, kg, oz, lb).' };
  }
  const purchased = parsed.parsed.grams;
  const edible = edibleYieldGrams(purchased, percent);
  if (edible === undefined) return { ok: false, reason: 'That edible-yield percentage produced an invalid mass.' };

  const selection = selectionFromMatchChoice(match, input.lineRef);
  const first = session.calculate({
    servings: 1,
    nutrient_scope: ['calories'],
    ingredients: [{
      line_ref: input.lineRef,
      ingredient: entry.ingredient,
      review: row.review,
      selection,
    }],
  });
  if (!first.ok) return { ok: false, reason: 'The authenticated nutrition review rejected that source.' };
  const evidence = first.preview.ingredients[0];
  if (
    !evidence ||
    evidence.fdc_id !== input.fdcId ||
    evidence.record_digest === undefined ||
    (evidence.mass_source !== 'direct_mass' && evidence.mass_basis_issue === undefined)
  ) {
    return { ok: false, reason: 'That source does not resolve this line from its authored purchased mass.' };
  }

  const base = {
    calculation_version: CALCULATION_VERSION,
    line_ref: input.lineRef,
    ingredient_identity_digest: evidence.ingredient_identity_digest,
    bundle_release: first.preview.bundle_release,
    fdc_id: input.fdcId,
    record_digest: evidence.record_digest,
    purchased_grams: purchased,
    yield_percent: percent,
    edible_grams: edible,
    basis: input.basis ?? ('shiso_estimate' as const),
    rationale_digest: rationaleDigest(rationale),
  };
  const candidate = Object.freeze({
    ...base,
    selection_digest: computeEdibleYieldSelectionDigest(base),
  });

  // The SECOND dry run is the authority: the calculator must accept the exact
  // selection and reproduce the edible mass before it can enter working state.
  const second = session.calculate({
    servings: 1,
    nutrient_scope: ['calories'],
    ingredients: [{
      line_ref: input.lineRef,
      ingredient: entry.ingredient,
      review: row.review,
      selection,
      edible_yield_selection: candidate,
    }],
  });
  if (!second.ok) return { ok: false, reason: 'The calculator rejected that edible-yield assumption.' };
  const applied = second.preview.ingredients[0];
  if (
    !applied ||
    applied.mass_source !== 'edible_yield' ||
    applied.resolved_grams === undefined ||
    Math.abs(applied.resolved_grams - edible) > 1e-6 ||
    applied.edible_yield?.yield_percent !== percent
  ) {
    return { ok: false, reason: 'The calculator did not reproduce the edible mass, so the assumption was not applied.' };
  }

  const snapshotBinding = `sha256:${sha256Hex(canonicalStringify({
    line: parsed.parsed.original_text,
    fdc_id: input.fdcId,
    record_digest: evidence.record_digest,
    purchased_grams: purchased,
    yield_percent: percent,
    rationale_digest: base.rationale_digest,
    ingredient_identity_digest: evidence.ingredient_identity_digest,
  }))}`;

  return {
    ok: true,
    choice: Object.freeze({
      fdc_id: input.fdcId,
      record_digest: evidence.record_digest,
      review_digest: row.review_digest ?? '',
      purchased_grams: purchased,
      yield_percent: percent,
      edible_grams: edible,
      basis: base.basis,
      rationale,
      snapshot_binding: snapshotBinding,
      selection: Object.freeze(candidate),
    }),
  };
}
