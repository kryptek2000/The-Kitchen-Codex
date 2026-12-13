/**
 * The Kitchen Codex — edible-yield assumption over an AUTHORED purchased mass.
 *
 * A purchased quantity (`2 lb bone-in chicken wings`, `1 lb shell-on shrimp`,
 * `3 lb pineapple`) and the edible/consumed quantity are DIFFERENT culinary
 * facts. The authored quantity is preserved; a justified yield records how much
 * of it the eater actually consumes. It is not a competing estimate of the same
 * mass and it never replaces the authored line.
 *
 * PURE and shared: Phase 4 builds the selection from authenticated dry-run
 * evidence, and the calculator independently re-derives every binding. The
 * assumption is application-recorded SHISO judgment, never USDA nutrient
 * evidence.
 */

import { canonicalStringify, sha256Hex } from '../usda/digest';
import { CALCULATION_VERSION, type EdibleYieldSelection } from './types';

export const EDIBLE_YIELD_VERSION = 'tkc_edible_yield_v1' as const;

export function edibleYieldGrams(purchasedGrams: number, yieldPercent: number): number | undefined {
  if (!Number.isFinite(purchasedGrams) || purchasedGrams <= 0) return undefined;
  if (!Number.isFinite(yieldPercent) || yieldPercent <= 0 || yieldPercent >= 100) return undefined;
  const grams = purchasedGrams * (yieldPercent / 100);
  return Number.isFinite(grams) && grams > 0 ? grams : undefined;
}

/** The digest-bound selection payload, without the digest itself. */
export function edibleYieldSelectionPayload(
  selection: Omit<EdibleYieldSelection, 'selection_digest'>
): Record<string, unknown> {
  return {
    calculation_version: selection.calculation_version,
    line_ref: selection.line_ref,
    ingredient_identity_digest: selection.ingredient_identity_digest,
    bundle_release: selection.bundle_release,
    fdc_id: selection.fdc_id,
    record_digest: selection.record_digest,
    purchased_grams: selection.purchased_grams,
    yield_percent: selection.yield_percent,
    edible_grams: selection.edible_grams,
    basis: selection.basis,
    rationale_digest: selection.rationale_digest,
  };
}

export function computeEdibleYieldSelectionDigest(
  selection: Omit<EdibleYieldSelection, 'selection_digest'>
): string {
  return `sha256:${sha256Hex(canonicalStringify({
    version: EDIBLE_YIELD_VERSION,
    ...edibleYieldSelectionPayload(selection),
  }))}`;
}

const SELECTION_KEYS: ReadonlySet<string> = new Set([
  'calculation_version',
  'line_ref',
  'ingredient_identity_digest',
  'bundle_release',
  'fdc_id',
  'record_digest',
  'purchased_grams',
  'yield_percent',
  'edible_grams',
  'basis',
  'rationale_digest',
  'selection_digest',
]);

export type EdibleYieldSanitizeResult =
  | { readonly ok: true; readonly selection: EdibleYieldSelection }
  | { readonly ok: false };

/**
 * Shape/number validation only. The calculator additionally proves line,
 * identity, record, release and authored purchased mass against live evidence.
 */
export function sanitizeEdibleYieldSelection(raw: unknown): EdibleYieldSanitizeResult {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false };
  const row = raw as Record<string, unknown>;
  for (const key of Object.keys(row)) {
    if (!SELECTION_KEYS.has(key)) return { ok: false };
  }
  if (row.calculation_version !== CALCULATION_VERSION) return { ok: false };
  if (typeof row.line_ref !== 'string' || row.line_ref.length === 0 || row.line_ref.length > 500) return { ok: false };
  if (typeof row.ingredient_identity_digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(row.ingredient_identity_digest)) return { ok: false };
  if (typeof row.bundle_release !== 'string' || row.bundle_release.length === 0) return { ok: false };
  if (!Number.isSafeInteger(row.fdc_id) || (row.fdc_id as number) <= 0) return { ok: false };
  if (typeof row.record_digest !== 'string' || row.record_digest.length === 0) return { ok: false };
  if (typeof row.rationale_digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(row.rationale_digest)) return { ok: false };
  if (row.basis !== 'shiso_estimate' && row.basis !== 'authenticated_source') return { ok: false };
  const purchased = row.purchased_grams;
  const percent = row.yield_percent;
  const edible = row.edible_grams;
  if (typeof purchased !== 'number' || !Number.isFinite(purchased) || purchased <= 0) return { ok: false };
  if (typeof percent !== 'number' || !Number.isFinite(percent) || percent <= 0 || percent >= 100) return { ok: false };
  if (typeof edible !== 'number' || !Number.isFinite(edible) || edible <= 0) return { ok: false };
  const expected = edibleYieldGrams(purchased, percent);
  if (expected === undefined || Math.abs(expected - edible) > 1e-6) return { ok: false };
  const selection = {
    calculation_version: CALCULATION_VERSION,
    line_ref: row.line_ref,
    ingredient_identity_digest: row.ingredient_identity_digest,
    bundle_release: row.bundle_release,
    fdc_id: row.fdc_id as number,
    record_digest: row.record_digest,
    purchased_grams: purchased,
    yield_percent: percent,
    edible_grams: edible,
    basis: row.basis,
    rationale_digest: row.rationale_digest,
  } as const;
  if (row.selection_digest !== computeEdibleYieldSelectionDigest(selection)) return { ok: false };
  return { ok: true, selection: Object.freeze({ ...selection, selection_digest: row.selection_digest as string }) };
}
