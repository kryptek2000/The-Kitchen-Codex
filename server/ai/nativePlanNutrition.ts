/**
 * The Kitchen Codex — operation-specific native ChatGPT plan nutrition adapter.
 *
 * NUT-INTEL-01-LA1 defect A:
 *   The native subscription provider honestly advertises `structuredOutput:
 *   false`; the nutrition stages require schema-constrained output, so a
 *   connected native account previously resolved ZERO executable candidates.
 *
 * This module adds the narrow adaptation the native architecture already uses
 * for Create for Me:
 *
 *   trusted operation prompt + closed JSON schema
 *     -> ONE plain-text provider request
 *     -> exact object boundary + bounded parse
 *     -> the operation's EXISTING inert-data/schema validator
 *
 * It is deliberately NOT a generic structured-output claim:
 *   - `structuredOutput` stays false;
 *   - `generateStructured` still refuses for this provider;
 *   - only the supported nutrition operations call this adapter;
 *   - the operation-specific validators remain the authority, and the native
 *     text response is untrusted proposal data, never authenticated nutrition
 *     or a USDA identity;
 *   - there is exactly one selected account/model, one attempt, and no
 *     cross-provider fallback or retry.
 */

import type { AiCandidate, RegisteredProvider } from "./providerRegistry.js";
import { getRegisteredProviders } from "./providerRegistry.js";
import {
  coerceSelectionInput,
  validateUserTextSelection,
  type SelectionInput,
} from "./effectiveSelection.js";
import { getTextSelection } from "./providerSelection.js";
import { refreshChatGptPlanCatalog } from "./chatGptPlanBridge.js";
import { createChatGptPlanProvider } from "./chatGptPlanProvider.js";
import { ProviderOperationError, throwIfCallerCancelled } from "./providerErrors.js";
import { extractPlainTextJsonObject } from "../../src/core/ai/plainTextJson.js";
import type { AiJsonSchema } from "./types.js";

/** Bounds the adapter response independently of the 512 KiB bridge ceiling. */
export const MAX_NATIVE_PLAN_NUTRITION_RESPONSE_CHARS = 256 * 1024;

/**
 * True when the request explicitly selects the native ChatGPT plan for a
 * supported nutrition stage. A server-managed pin wins, so this remains false in
 * that case; a disconnected account remains "selected" so the caller can return
 * a clear unavailable failure without any provider call.
 */
export function isNativePlanNutritionSelection(userSelection?: SelectionInput): boolean {
  // Keep this predicate dependency-light: existing nutrition tests mock the
  // candidate resolver in effectiveSelection, and a nutrition request without a
  // native selection must not touch that mock at all. The full account/model
  // validation still runs in resolveNativePlanNutritionCandidate below.
  if (userSelection === undefined || userSelection === null) return false;
  if (typeof userSelection !== "object") return false;
  if (getTextSelection().selectionMode !== "server_default") return false;
  const row = userSelection as Record<string, unknown>;
  if (row["kind"] !== undefined) {
    if (row["kind"] !== "EXPLICIT_SELECTED") return false;
  } else {
    const mode = row["mode"];
    if (mode !== undefined && mode !== "user_selected") return false;
    if (typeof row["providerId"] !== "string") return false;
  }
  return (
    row["providerId"] === "chatgpt-plan" &&
    row["credentialSource"] === "native_plan" &&
    typeof row["modelId"] === "string" &&
    row["modelId"].length > 0
  );
}

/**
 * Resolves the exact request-scoped native candidate. Refreshes the bridge-owned
 * account/model truth immediately before validation so a cold or stale catalog
 * cannot make a connected account look unavailable (or authorize a disconnected
 * one). Returns null on any invalid/unavailable selection. Never falls back.
 */
export async function resolveNativePlanNutritionCandidate(
  userSelection?: SelectionInput,
  regs: RegisteredProvider[] = getRegisteredProviders(),
): Promise<AiCandidate | null> {
  if (!isNativePlanNutritionSelection(userSelection)) return null;
  await refreshChatGptPlanCatalog({ maxAgeMs: 15_000 });
  const meta = coerceSelectionInput(userSelection).metadata;
  if (!meta) return null;
  const validated = validateUserTextSelection(meta, regs, "native_plan");
  if (!validated?.modelId) return null;
  const provider = createChatGptPlanProvider(meta.accountKey);
  if (!provider) return null;
  return {
    provider,
    model: validated.modelId,
    credentialSource: "native_plan",
    singleAttempt: true,
    terminalOnFailure: true,
  };
}

/**
 * Appends the strict JSON response contract to the operation's trusted prompt.
 * The model receives the complete schema because the native transport has no
 * schema parameter. The response is still revalidated by the operation.
 */
export function buildNativePlanNutritionPrompt(prompt: string, schema: AiJsonSchema): string {
  return `${prompt}

STRICT RESPONSE FORMAT:
Return exactly ONE JSON object and no Markdown, code fence, prose, or commentary.
The object MUST match this JSON schema exactly. Unknown fields are rejected.
${JSON.stringify(schema)}`;
}

function invalidResponse(candidate: AiCandidate, message: string): ProviderOperationError {
  return new ProviderOperationError("INVALID_RESPONSE", message, {
    providerId: candidate.provider.id,
    model: candidate.model,
  });
}

/**
 * Runs ONE native plain-text nutrition request and parses exactly one bounded
 * JSON object. It does not sanitize or authorize the payload: the caller's
 * existing operation-specific validator owns that boundary.
 */
export async function generateNativePlanNutritionJson(args: {
  readonly prompt: string;
  readonly schema: AiJsonSchema;
  readonly candidate: AiCandidate;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  readonly temperature?: number;
}): Promise<{ readonly value: unknown; readonly providerId: string; readonly modelId: string }> {
  throwIfCallerCancelled(args.signal, {
    providerId: args.candidate.provider.id,
    model: args.candidate.model,
  });
  const text = await args.candidate.provider.generate(
    buildNativePlanNutritionPrompt(args.prompt, args.schema),
    {
      model: args.candidate.model,
      temperature: args.temperature ?? 0,
      timeoutMs: args.timeoutMs,
      ...(args.signal ? { signal: args.signal } : {}),
    },
  );
  throwIfCallerCancelled(args.signal, {
    providerId: args.candidate.provider.id,
    model: args.candidate.model,
  });
  if (typeof text !== "string") {
    throw invalidResponse(args.candidate, "The selected model returned no nutrition data.");
  }
  const extracted = extractPlainTextJsonObject(text, {
    maxChars: MAX_NATIVE_PLAN_NUTRITION_RESPONSE_CHARS,
  });
  if ('reason' in extracted) {
    const reason = extracted.reason;
    const message = reason === "too_large"
      ? "The selected model returned oversized nutrition data."
      : reason === "empty"
        ? "The selected model returned no nutrition data."
        : reason === "not_object"
          ? "The selected model returned a non-object nutrition response."
          : reason === "ambiguous"
            ? "The selected model returned multiple ambiguous nutrition payloads."
            : reason === "truncated"
              ? "The selected model returned truncated nutrition JSON."
              : reason === "surrounding_text"
                ? "The selected model returned nutrition data outside the required standalone JSON object contract."
                : "The selected model returned unreadable nutrition JSON.";
    throw invalidResponse(args.candidate, message);
  }
  const value = extracted.value;
  return {
    value,
    providerId: args.candidate.provider.id,
    modelId: args.candidate.model,
  };
}

/**
 * ACI-01 — normalize information-free optional strings in a native semantic
 * response before the unchanged canonical sanitizer runs.
 *
 * The native plan has no schema-constrained transport, so a model may emit
 * empty optional token arrays, empty ambiguity reasons/notes, or an empty
 * `unit_semantics.raw` for a line with no authored unit. Those values carry no
 * information and are equivalent to omitting the field. This helper removes
 * ONLY empty/whitespace optional strings and explicitly bounded overlong
 * optional string tokens. Non-string array entries and non-object alternatives
 * are left in place, so the canonical sanitizer still rejects structurally
 * malformed responses whole.
 */
export function normalizeNativeSemanticOptionalStrings(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return raw;
  const envelope = raw as Record<string, unknown>;
  if (!Array.isArray(envelope.interpretations)) return raw;
  // Only information-free empty/whitespace strings and explicitly bounded
  // overlong optional tokens are dropped. Non-string entries are left in place
  // so the UNCHANGED canonical sanitizer rejects them; this helper never turns a
  // structurally invalid provider payload into a success.
  const cleanStrings = (value: unknown, maxLength: number): unknown => {
    if (!Array.isArray(value)) return value;
    return value.filter((entry) => {
      if (typeof entry !== "string") return true;
      const trimmed = entry.trim();
      if (trimmed.length === 0) return false;
      return trimmed.length <= maxLength;
    });
  };
  const interpretations = envelope.interpretations.map((entry) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return entry;
    const row = entry as Record<string, unknown>;
    const next: Record<string, unknown> = { ...row };
    const semantic = row.semantic_food;
    if (typeof semantic === "object" && semantic !== null && !Array.isArray(semantic)) {
      const semanticRecord = semantic as Record<string, unknown>;
      const cleaned: Record<string, unknown> = { ...semanticRecord };
      for (const key of ["modifiers", "preparation", "state", "qualifiers"] as const) {
        if (Array.isArray(cleaned[key])) cleaned[key] = cleanStrings(cleaned[key], 60);
      }
      next.semantic_food = cleaned;
    }
    if (Array.isArray(row.search_phrases)) next.search_phrases = cleanStrings(row.search_phrases, 120);
    const ambiguity = row.ambiguity;
    if (typeof ambiguity === "object" && ambiguity !== null && !Array.isArray(ambiguity)) {
      const ambiguityRecord = ambiguity as Record<string, unknown>;
      const cleaned: Record<string, unknown> = { ...ambiguityRecord };
      if (Array.isArray(cleaned.reasons)) cleaned.reasons = cleanStrings(cleaned.reasons, 60);
      next.ambiguity = cleaned;
    }
    if (Array.isArray(row.alternatives)) {
      next.alternatives = row.alternatives.map((alternative) => {
        if (typeof alternative !== "object" || alternative === null || Array.isArray(alternative)) {
          // Leave malformed entries for the canonical sanitizer to reject.
          return alternative;
        }
        const cleaned = { ...(alternative as Record<string, unknown>) };
        if (typeof cleaned.notes === "string" && cleaned.notes.trim().length === 0) delete cleaned.notes;
        return cleaned;
      });
    }
    const unit = row.unit_semantics;
    if (typeof unit === "object" && unit !== null && !Array.isArray(unit)) {
      const unitRecord = unit as Record<string, unknown>;
      const cleaned: Record<string, unknown> = { ...unitRecord };
      // ACI-01 live finding: an empty optional unit token is information-free.
      for (const key of ["raw", "interpreted_unit"] as const) {
        const value = cleaned[key];
        if (typeof value === "string" && value.trim().length === 0) delete cleaned[key];
      }
      next.unit_semantics = cleaned;
    }
    const count = row.count_semantics;
    if (typeof count === "object" && count !== null && !Array.isArray(count)) {
      const countRecord = count as Record<string, unknown>;
      const cleaned: Record<string, unknown> = { ...countRecord };
      for (const key of ["noun", "size", "state"] as const) {
        const value = cleaned[key];
        if (typeof value === "string" && value.trim().length === 0) delete cleaned[key];
      }
      next.count_semantics = cleaned;
    }
    return next;
  });
  return { ...envelope, interpretations };
}
