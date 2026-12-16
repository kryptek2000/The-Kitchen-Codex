/**
 * The Kitchen Codex — ASA-06 cooking-adjustment AI contract.
 *
 * PURE, platform-neutral, offline. This contract is deliberately SEPARATE from
 * the inert AI-4 recipe-context contract: a cooking judgment needs a bounded
 * numeric retention proposal, but it carries NO mass, nutrient, FDC id,
 * record digest, Apply token or persistence authority.
 *
 * The model receives the server-derived whole-recipe context plus the locally
 * resolved source description and source mass for each target, and returns one
 * bounded decision per target:
 *
 *   no_adjustment     This line is consumed as authored (no factor needed).
 *   retained_percent  A disclosed retained fraction (0 < pct <= 100) of the
 *                     resolved source mass contributes nutrients.
 *   discarded         None of the source quantity is consumed (0 g).
 *   unresolved        The retained quantity cannot be defensibly estimated.
 *
 * The application converts a proposal into the digest-bound calculator
 * selection through the genuine Phase 4 dry run and re-verifies it before the
 * working review can change. A quantity supplied by the user, a food record
 * from USDA, or an AI estimate are never conflated.
 */

import { isPlainObject, toInertValue } from './schema';

export const AI_COOKING_ADJUSTMENT_REQUEST_VERSION =
  'nutrition_ai_cooking_adjustment_request_v1' as const;
export const AI_COOKING_ADJUSTMENT_CONTRACT_VERSION =
  'nutrition_ai_cooking_adjustment_v1' as const;

export const AI_COOKING_DECISION_VALUES = Object.freeze([
  'no_adjustment',
  'retained_percent',
  'discarded',
  'unresolved',
] as const);
export type AiCookingDecision = (typeof AI_COOKING_DECISION_VALUES)[number];

export const MAX_AI_COOKING_TARGETS = 25;
export const MAX_AI_COOKING_LINE_REF_LENGTH = 200;
export const MAX_AI_COOKING_DESCRIPTION_LENGTH = 240;
export const MAX_AI_COOKING_RATIONALE_LENGTH = 240;
export const MAX_AI_COOKING_LIMITATIONS_LENGTH = 240;
export const MAX_AI_COOKING_RESPONSE_BYTES = 32 * 1024;
export const MAX_AI_COOKING_REQUEST_BYTES = 128 * 1024;

export interface AiCookingAdjustmentProposal {
  readonly line_ref: string;
  readonly decision: AiCookingDecision;
  /** Present only for `retained_percent`; `discarded` normalizes to 0. */
  readonly retention_percent: number | null;
  readonly rationale: string;
  readonly limitations?: string;
}

export type AiCookingAdjustmentSanitizeResult =
  | { readonly ok: true; readonly adjustments: ReadonlyArray<AiCookingAdjustmentProposal> }
  | { readonly ok: false; readonly code: string };

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;
const RESPONSE_KEYS = new Set(['contract_version', 'adjustments']);
const PROPOSAL_KEYS = new Set([
  'line_ref',
  'decision',
  'retention_percent',
  'rationale',
  'limitations',
]);

function boundedText(value: unknown, max: number, allowEmpty: boolean): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!allowEmpty && trimmed.length === 0) return undefined;
  if (trimmed.length > max) return undefined;
  if (CONTROL_CHARACTERS.test(trimmed)) return undefined;
  return trimmed;
}

/**
 * Sanitizes an untrusted cooking-adjustment response against the EXACT target
 * line refs sent to the model. Any authority-shaped key, unknown target,
 * duplicate, omission or out-of-bounds percentage fails the WHOLE response.
 */
export function sanitizeAiCookingAdjustmentResponse(
  raw: unknown,
  allowedLineRefs: ReadonlyArray<string>,
): AiCookingAdjustmentSanitizeResult {
  const materialized = toInertValue(raw);
  if (!materialized.ok || !isPlainObject(materialized.value)) {
    return { ok: false, code: 'invalid_response' };
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(materialized.value);
  } catch {
    return { ok: false, code: 'invalid_response' };
  }
  if (serialized.length > MAX_AI_COOKING_RESPONSE_BYTES) {
    return { ok: false, code: 'invalid_response' };
  }
  const envelope = materialized.value;
  for (const key of Object.keys(envelope)) {
    if (!RESPONSE_KEYS.has(key)) return { ok: false, code: 'invalid_response' };
  }
  if (envelope['contract_version'] !== AI_COOKING_ADJUSTMENT_CONTRACT_VERSION) {
    return { ok: false, code: 'invalid_response' };
  }
  const rows = envelope['adjustments'];
  if (!Array.isArray(rows) || rows.length !== allowedLineRefs.length) {
    return { ok: false, code: 'invalid_response' };
  }
  const allowed = new Set(allowedLineRefs);
  const seen = new Set<string>();
  const adjustments: AiCookingAdjustmentProposal[] = [];
  for (const row of rows) {
    if (!isPlainObject(row)) return { ok: false, code: 'invalid_response' };
    for (const key of Object.keys(row)) {
      if (!PROPOSAL_KEYS.has(key)) return { ok: false, code: 'authority_field' };
    }
    const lineRef = boundedText(row['line_ref'], MAX_AI_COOKING_LINE_REF_LENGTH, false);
    if (lineRef === undefined || !allowed.has(lineRef) || seen.has(lineRef)) {
      return { ok: false, code: 'invalid_target' };
    }
    seen.add(lineRef);
    const decision = row['decision'];
    if (typeof decision !== 'string' || !(AI_COOKING_DECISION_VALUES as ReadonlyArray<string>).includes(decision)) {
      return { ok: false, code: 'invalid_decision' };
    }
    const rationale = boundedText(row['rationale'], MAX_AI_COOKING_RATIONALE_LENGTH, decision === 'no_adjustment');
    if (rationale === undefined) return { ok: false, code: 'invalid_rationale' };
    const rawLimitations = row['limitations'];
    let limitations: string | undefined;
    if (rawLimitations !== undefined && rawLimitations !== null) {
      limitations = boundedText(rawLimitations, MAX_AI_COOKING_LIMITATIONS_LENGTH, true);
      if (limitations === undefined) return { ok: false, code: 'invalid_limitations' };
      if (limitations.length === 0) limitations = undefined;
    }
    const rawPercent = row['retention_percent'];
    let retentionPercent: number | null = null;
    if (decision === 'retained_percent') {
      if (
        typeof rawPercent !== 'number' ||
        !Number.isFinite(rawPercent) ||
        rawPercent <= 0 ||
        rawPercent > 100 ||
        Object.is(rawPercent, -0)
      ) {
        return { ok: false, code: 'invalid_retention' };
      }
      retentionPercent = rawPercent;
    } else if (decision === 'discarded') {
      if (rawPercent !== null && rawPercent !== undefined && rawPercent !== 0) {
        return { ok: false, code: 'invalid_retention' };
      }
      retentionPercent = 0;
    } else if (rawPercent !== null && rawPercent !== undefined) {
      return { ok: false, code: 'invalid_retention' };
    }
    adjustments.push(Object.freeze({
      line_ref: lineRef,
      decision: decision as AiCookingDecision,
      retention_percent: retentionPercent,
      rationale,
      ...(limitations !== undefined ? { limitations } : {}),
    }));
  }
  if (seen.size !== allowed.size) return { ok: false, code: 'missing_target' };
  return { ok: true, adjustments: Object.freeze(adjustments) };
}
