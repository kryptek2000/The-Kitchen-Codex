/**
 * The Kitchen Codex — ASA-06 cooking-aware contribution adjustment.
 *
 * PURE, offline, deterministic. This module owns ONE post-mass culinary
 * adjustment over an already-resolved source/edible mass:
 *
 *   source mass (effective mass / edible-yield resolved)
 *     × retention_percent / 100
 *     = consumed grams used for nutrient contribution
 *
 * It does NOT select a mass source, does not rewrite authored text, and does
 * not alter `resolved_grams`' historical source/edible-mass meaning. A known
 * discarded component legitimately contributes zero; an unknown retained
 * quantity is represented separately as an unresolved issue and never coerced
 * to zero or full purchase.
 *
 * The calculator independently re-verifies every binding (line, identity,
 * bundle, authenticated record, source grams, bounds and digest) before any
 * contribution arithmetic occurs.
 */

import { canonicalStringify, sha256Hex } from '../usda/digest';
import {
  CALCULATION_VERSION,
  MAX_CALCULATION_GRAMS,
  type CookingAdjustmentBasis,
  type CookingAdjustmentIssueSelection,
  type CookingAdjustmentSelection,
} from './types';

export const COOKING_ADJUSTMENT_SELECTION_VERSION = 'tkc_cooking_adjustment_v1' as const;
export const COOKING_ADJUSTMENT_ISSUE_VERSION = 'tkc_cooking_adjustment_issue_v1' as const;
export const MAX_COOKING_ADJUSTMENT_TEXT_CHARS = 240;
export const COOKING_ADJUSTMENT_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;

export function cookingAdjustedGrams(
  sourceGrams: number,
  retentionPercent: number
): number | undefined {
  if (typeof sourceGrams !== 'number' || !Number.isFinite(sourceGrams) || sourceGrams <= 0 || Object.is(sourceGrams, -0)) {
    return undefined;
  }
  if (sourceGrams > MAX_CALCULATION_GRAMS) return undefined;
  if (
    typeof retentionPercent !== 'number' ||
    !Number.isFinite(retentionPercent) ||
    retentionPercent < 0 ||
    retentionPercent > 100 ||
    Object.is(retentionPercent, -0)
  ) {
    return undefined;
  }
  const consumed = sourceGrams * (retentionPercent / 100);
  if (!Number.isFinite(consumed) || consumed < 0 || consumed > MAX_CALCULATION_GRAMS || Object.is(consumed, -0)) {
    return undefined;
  }
  return consumed;
}

export function cookingAdjustmentRationaleDigest(text: string): string {
  return `sha256:${sha256Hex(text)}`;
}

export type CookingAdjustmentSelectionBase = Omit<
  CookingAdjustmentSelection,
  'adjustment_version' | 'selection_digest'
>;
export type CookingAdjustmentIssueSelectionBase = Omit<
  CookingAdjustmentIssueSelection,
  'issue_version' | 'selection_digest'
>;

export function cookingAdjustmentSelectionPayload(
  selection: CookingAdjustmentSelectionBase
): Record<string, unknown> {
  return {
    calculation_version: selection.calculation_version,
    line_ref: selection.line_ref,
    ingredient_identity_digest: selection.ingredient_identity_digest,
    bundle_release: selection.bundle_release,
    fdc_id: selection.fdc_id,
    record_digest: selection.record_digest,
    source_grams: selection.source_grams,
    retention_percent: selection.retention_percent,
    consumed_grams: selection.consumed_grams,
    basis: selection.basis,
    rationale_digest: selection.rationale_digest,
    ...(selection.limitations_digest !== undefined
      ? { limitations_digest: selection.limitations_digest }
      : {}),
  };
}

export function computeCookingAdjustmentSelectionDigest(
  selection: CookingAdjustmentSelectionBase
): string {
  return `sha256:${sha256Hex(canonicalStringify({
    version: COOKING_ADJUSTMENT_SELECTION_VERSION,
    ...cookingAdjustmentSelectionPayload(selection),
  }))}`;
}

export function cookingAdjustmentIssuePayload(
  selection: CookingAdjustmentIssueSelectionBase
): Record<string, unknown> {
  return {
    calculation_version: selection.calculation_version,
    line_ref: selection.line_ref,
    ingredient_identity_digest: selection.ingredient_identity_digest,
    bundle_release: selection.bundle_release,
    fdc_id: selection.fdc_id,
    record_digest: selection.record_digest,
    source_grams: selection.source_grams,
    reason: selection.reason,
    rationale_digest: selection.rationale_digest,
  };
}

export function computeCookingAdjustmentIssueDigest(
  selection: CookingAdjustmentIssueSelectionBase
): string {
  return `sha256:${sha256Hex(canonicalStringify({
    version: COOKING_ADJUSTMENT_ISSUE_VERSION,
    ...cookingAdjustmentIssuePayload(selection),
  }))}`;
}

const SELECTION_KEYS: ReadonlySet<string> = new Set([
  'adjustment_version',
  'calculation_version',
  'line_ref',
  'ingredient_identity_digest',
  'bundle_release',
  'fdc_id',
  'record_digest',
  'source_grams',
  'retention_percent',
  'consumed_grams',
  'basis',
  'rationale_digest',
  'limitations_digest',
  'selection_digest',
]);

const ISSUE_KEYS: ReadonlySet<string> = new Set([
  'issue_version',
  'calculation_version',
  'line_ref',
  'ingredient_identity_digest',
  'bundle_release',
  'fdc_id',
  'record_digest',
  'source_grams',
  'reason',
  'rationale_digest',
  'selection_digest',
]);

const BASIS_SET: ReadonlySet<string> = new Set([
  'owner_measurement',
  'authenticated_reference',
  'sourced_reference',
  'shiso_estimate',
]);

function isPositiveBoundedGrams(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= MAX_CALCULATION_GRAMS &&
    !Object.is(value, -0)
  );
}

function isNonNegativeBoundedGrams(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= MAX_CALCULATION_GRAMS &&
    !Object.is(value, -0)
  );
}

function boundedLineRef(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 500;
}

function boundedText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_COOKING_ADJUSTMENT_TEXT_CHARS &&
    !/[\u0000-\u001f\u007f-\u009f]/.test(value)
  );
}

export type CookingAdjustmentSanitizeResult =
  | { readonly ok: true; readonly selection: CookingAdjustmentSelection }
  | { readonly ok: false };

/**
 * Shape/number/digest validation only. The calculator additionally proves
 * line/identity/record/source-mass/current-recipe binding.
 */
export function sanitizeCookingAdjustmentSelection(raw: unknown): CookingAdjustmentSanitizeResult {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false };
  const row = raw as Record<string, unknown>;
  for (const key of Object.keys(row)) {
    if (!SELECTION_KEYS.has(key)) return { ok: false };
  }
  if (row.adjustment_version !== COOKING_ADJUSTMENT_SELECTION_VERSION) return { ok: false };
  if (row.calculation_version !== CALCULATION_VERSION) return { ok: false };
  if (!boundedLineRef(row.line_ref)) return { ok: false };
  if (typeof row.ingredient_identity_digest !== 'string' || !COOKING_ADJUSTMENT_DIGEST_PATTERN.test(row.ingredient_identity_digest)) return { ok: false };
  if (typeof row.bundle_release !== 'string' || row.bundle_release.length === 0 || row.bundle_release.length > 128) return { ok: false };
  if (!Number.isSafeInteger(row.fdc_id) || (row.fdc_id as number) <= 0) return { ok: false };
  if (typeof row.record_digest !== 'string' || row.record_digest.length === 0 || row.record_digest.length > 128) return { ok: false };
  if (!isPositiveBoundedGrams(row.source_grams)) return { ok: false };
  if (
    typeof row.retention_percent !== 'number' ||
    !Number.isFinite(row.retention_percent) ||
    row.retention_percent < 0 ||
    row.retention_percent > 100 ||
    Object.is(row.retention_percent, -0)
  ) {
    return { ok: false };
  }
  if (!isNonNegativeBoundedGrams(row.consumed_grams)) return { ok: false };
  if (typeof row.basis !== 'string' || !BASIS_SET.has(row.basis)) return { ok: false };
  if (typeof row.rationale_digest !== 'string' || !COOKING_ADJUSTMENT_DIGEST_PATTERN.test(row.rationale_digest)) return { ok: false };
  if (
    row.limitations_digest !== undefined &&
    (typeof row.limitations_digest !== 'string' || !COOKING_ADJUSTMENT_DIGEST_PATTERN.test(row.limitations_digest))
  ) {
    return { ok: false };
  }
  const expectedConsumed = cookingAdjustedGrams(row.source_grams, row.retention_percent);
  if (
    expectedConsumed === undefined ||
    Math.abs(expectedConsumed - (row.consumed_grams as number)) > 1e-6
  ) {
    return { ok: false };
  }
  const base = {
    calculation_version: CALCULATION_VERSION,
    line_ref: row.line_ref,
    ingredient_identity_digest: row.ingredient_identity_digest,
    bundle_release: row.bundle_release,
    fdc_id: row.fdc_id as number,
    record_digest: row.record_digest,
    source_grams: row.source_grams,
    retention_percent: row.retention_percent,
    consumed_grams: row.consumed_grams,
    basis: row.basis as CookingAdjustmentBasis,
    rationale_digest: row.rationale_digest,
    ...(row.limitations_digest !== undefined
      ? { limitations_digest: row.limitations_digest as string }
      : {}),
  };
  const expectedDigest = computeCookingAdjustmentSelectionDigest(base);
  if (row.selection_digest !== expectedDigest) return { ok: false };
  return {
    ok: true,
    selection: Object.freeze({
      adjustment_version: COOKING_ADJUSTMENT_SELECTION_VERSION,
      calculation_version: base.calculation_version,
      line_ref: base.line_ref,
      ingredient_identity_digest: base.ingredient_identity_digest,
      bundle_release: base.bundle_release,
      fdc_id: base.fdc_id,
      record_digest: base.record_digest,
      source_grams: base.source_grams,
      retention_percent: base.retention_percent,
      consumed_grams: base.consumed_grams,
      basis: base.basis,
      rationale_digest: base.rationale_digest,
      ...(base.limitations_digest !== undefined ? { limitations_digest: base.limitations_digest } : {}),
      selection_digest: expectedDigest,
    }),
  };
}

export type CookingAdjustmentIssueSanitizeResult =
  | { readonly ok: true; readonly selection: CookingAdjustmentIssueSelection }
  | { readonly ok: false };

export function sanitizeCookingAdjustmentIssueSelection(raw: unknown): CookingAdjustmentIssueSanitizeResult {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false };
  const row = raw as Record<string, unknown>;
  for (const key of Object.keys(row)) {
    if (!ISSUE_KEYS.has(key)) return { ok: false };
  }
  if (row.issue_version !== COOKING_ADJUSTMENT_ISSUE_VERSION) return { ok: false };
  if (row.calculation_version !== CALCULATION_VERSION) return { ok: false };
  if (!boundedLineRef(row.line_ref)) return { ok: false };
  if (typeof row.ingredient_identity_digest !== 'string' || !COOKING_ADJUSTMENT_DIGEST_PATTERN.test(row.ingredient_identity_digest)) return { ok: false };
  if (typeof row.bundle_release !== 'string' || row.bundle_release.length === 0 || row.bundle_release.length > 128) return { ok: false };
  if (!Number.isSafeInteger(row.fdc_id) || (row.fdc_id as number) <= 0) return { ok: false };
  if (typeof row.record_digest !== 'string' || row.record_digest.length === 0 || row.record_digest.length > 128) return { ok: false };
  if (!isPositiveBoundedGrams(row.source_grams)) return { ok: false };
  if (!boundedText(row.reason)) return { ok: false };
  if (typeof row.rationale_digest !== 'string' || !COOKING_ADJUSTMENT_DIGEST_PATTERN.test(row.rationale_digest)) return { ok: false };
  if (row.rationale_digest !== cookingAdjustmentRationaleDigest(row.reason)) return { ok: false };
  const base = {
    calculation_version: CALCULATION_VERSION,
    line_ref: row.line_ref,
    ingredient_identity_digest: row.ingredient_identity_digest,
    bundle_release: row.bundle_release,
    fdc_id: row.fdc_id as number,
    record_digest: row.record_digest,
    source_grams: row.source_grams,
    reason: row.reason,
    rationale_digest: row.rationale_digest,
  };
  const expectedDigest = computeCookingAdjustmentIssueDigest(base);
  if (row.selection_digest !== expectedDigest) return { ok: false };
  return {
    ok: true,
    selection: Object.freeze({
      issue_version: COOKING_ADJUSTMENT_ISSUE_VERSION,
      calculation_version: base.calculation_version,
      line_ref: base.line_ref,
      ingredient_identity_digest: base.ingredient_identity_digest,
      bundle_release: base.bundle_release,
      fdc_id: base.fdc_id,
      record_digest: base.record_digest,
      source_grams: base.source_grams,
      reason: base.reason,
      rationale_digest: base.rationale_digest,
      selection_digest: expectedDigest,
    }),
  };
}
