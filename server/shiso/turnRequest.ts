/**
 * The Kitchen Codex — SHISO turn request validation (server boundary).
 *
 * The wire body is UNTRUSTED. This is the only place it is accepted, and it
 * accepts a CLOSED shape: unknown top-level keys are refused whole, every field
 * is bounded, and the history is trimmed to the released conversation ceiling.
 *
 * A model cannot reach this module — it runs before any provider call — so a
 * malformed body costs nothing.
 */

import {
  SHISO_LIMITS,
  SHISO_TURN_CONTRACT_VERSION,
  isShisoToolName,
  type ShisoCollectedFinding,
  type ShisoConversationContinuation,
  type ShisoConversationContext,
  type ShisoConversationMessage,
  type ShisoDraftContext,
  type ShisoObservation,
  type ShisoToolName,
  type ShisoTurnRequestBody,
} from "../../src/core/shiso/protocol.js";

const KNOWN_CODES: ReadonlySet<string> = new Set([
  'invalid_request','invalid_arguments','vault_unavailable','vault_recipe_not_found',
  'vault_selection_rejected','investigation_cancelled','vault_changed','vault_read_failed',
  'no_active_recipe','no_nutrition_review','unknown_line_ref',
  'catalog_search_empty','record_not_found','no_usable_portion','budget_exhausted',
  'no_analysis_owner','analysis_unavailable','review_not_initialized','stale_recipe',
  'invalid_selection','explicit_choice_required','selection_rejected','no_edit_owner',
  'edit_rejected','no_correction_owner','correction_rejected','mixed_working_copy',
  'correction_not_authorized','correction_requires_apply','no_save_owner','save_unavailable',
  'save_not_authorized','no_defensible_estimate','provider_error','timeout','unavailable',
  'cancelled','unsupported',
  'recipe_discovery_unavailable','no_recipe_candidates','recipe_import_unavailable',
  'recipe_import_rejected','recipe_url_not_authorized','candidate_not_found',
  'existing_working_recipe','import_review_required',
  'recipe_author_mismatch','recipe_author_unverified',
]);

const TOP_LEVEL_KEYS: ReadonlySet<string> = new Set([
  "turn_version",
  "user_message",
  "history",
  "continuation",
  "available_tools",
  "context",
  "observation",
  "collected",
  "task_evidence",
  "finalize",
  "model_invocations_used",
  "tool_calls_used",
  "research_calls_used",
  "execution_turn_id",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function boundedInt(value: unknown, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(max, Math.floor(value)));
}

function readDraft(raw: unknown): ShisoDraftContext | null {
  if (!isPlainObject(raw)) return null;
  const ingredients = Array.isArray(raw["ingredients"])
    ? raw["ingredients"]
        .filter((entry): entry is string => typeof entry === "string")
        .slice(0, 40)
        .map((entry) => entry.slice(0, 160))
    : [];
  const title = typeof raw["title"] === "string" ? raw["title"].slice(0, 200) : "";
  if (title.length === 0 && ingredients.length === 0) return null;
  return {
    title,
    servings: typeof raw["servings"] === "number" ? Number(raw["servings"]) : null,
    ingredientCount: boundedInt(raw["ingredientCount"], 1000),
    ingredients,
    stepCount: boundedInt(raw["stepCount"], 1000),
    unsaved: raw["unsaved"] !== false,
    imageRequested: raw["imageRequested"] === true,
  };
}

function readContext(raw: unknown): ShisoConversationContext {
  const c = isPlainObject(raw) ? raw : {};
  const recipe = isPlainObject(c["recipe"]) ? (c["recipe"] as Record<string, unknown>) : null;
  const nutrition = isPlainObject(c["nutrition"]) ? (c["nutrition"] as Record<string, unknown>) : {};
  const draft = readDraft(c["draft"]);
  return {
    recipe: recipe === null
      ? null
      : {
          title: typeof recipe["title"] === "string" ? String(recipe["title"]).slice(0, 200) : "",
          servings: typeof recipe["servings"] === "number" ? Number(recipe["servings"]) : null,
          ingredientCount: boundedInt(recipe["ingredientCount"], 1000),
          stepCount: boundedInt(recipe["stepCount"], 1000),
        },
    nutrition: {
      available: nutrition["available"] === true,
      summary: typeof nutrition["summary"] === "string" ? String(nutrition["summary"]).slice(0, 400) : null,
      unresolvedCount: boundedInt(nutrition["unresolvedCount"], 1000),
      needsAmountCount: boundedInt(nutrition["needsAmountCount"], 1000),
      needsMatchCount: boundedInt(nutrition["needsMatchCount"], 1000),
      unsavedWorkingReview: nutrition["unsavedWorkingReview"] === true,
    },
    ...(draft !== null ? { draft } : {}),
    ...(
      c["measurementPreference"] === "us_customary"
      || c["measurementPreference"] === "metric"
      || c["measurementPreference"] === "none"
        ? { measurementPreference: c["measurementPreference"] }
        : {}
    ),
    recipeKey: typeof c["recipeKey"] === "string" ? String(c["recipeKey"]).slice(0, 200) : null,
    sessionIdentity: typeof c["sessionIdentity"] === "string" ? String(c["sessionIdentity"]).slice(0, 200) : null,
  };
}

function readAvailableTools(raw: unknown): ShisoToolName[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: ShisoToolName[] = [];
  const seen = new Set<string>();
  for (const entry of raw.slice(0, 64)) {
    if (!isShisoToolName(entry) || seen.has(entry)) continue;
    seen.add(entry);
    out.push(entry);
  }
  return out;
}

function readHistory(raw: unknown): ShisoConversationMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: ShisoConversationMessage[] = [];
  for (const entry of raw.slice(-SHISO_LIMITS.maxHistoryMessages)) {
    if (!isPlainObject(entry)) continue;
    const role = entry["role"];
    const text = entry["text"];
    if (role !== "user" && role !== "assistant") continue;
    if (typeof text !== "string") continue;
    const bounded = text.slice(0, SHISO_LIMITS.maxAssistantMessageChars);
    if (bounded.length === 0) continue;
    out.push({ role, text: bounded });
  }
  return out;
}

/**
 * Bounded older-turn continuation memory. Unknown fields are ignored, every
 * string/array is capped, and verified findings use the same closed tool
 * vocabulary as the in-turn findings channel.
 */
function readContinuation(raw: unknown): ShisoConversationContinuation | undefined {
  if (!isPlainObject(raw)) return undefined;
  const openingObjectiveRaw = raw["opening_objective"];
  const openingObjective = typeof openingObjectiveRaw === "string"
    ? openingObjectiveRaw.trim().slice(0, SHISO_LIMITS.maxContinuationMessageChars)
    : "";
  const user = raw["earlier_user_messages"];
  const assistant = raw["earlier_assistant_messages"];
  const findings = raw["verified_findings"];
  const workingState = raw["working_state"];
  const evidenceGapRaw = raw["evidence_gap"];
  const readTexts = (value: unknown, max: number): string[] => {
    if (!Array.isArray(value)) return [];
    return value
      .slice(-max)
      .flatMap((entry) => typeof entry === "string" && entry.trim().length > 0
        ? [entry.trim().slice(0, SHISO_LIMITS.maxContinuationMessageChars)]
        : []);
  };
  const earlierUserMessages = readTexts(user, SHISO_LIMITS.maxContinuationUserMessages);
  const earlierAssistantMessages = readTexts(assistant, SHISO_LIMITS.maxContinuationAssistantMessages);
  const verifiedFindings: ShisoCollectedFinding[] = [];
  if (Array.isArray(findings)) {
    for (const entry of findings.slice(-SHISO_LIMITS.maxContinuationFindings)) {
      if (!isPlainObject(entry)) continue;
      const tool = entry["tool"];
      const summary = entry["summary"];
      if (!isShisoToolName(tool) || typeof summary !== "string") continue;
      const bounded = summary.trim().slice(0, SHISO_LIMITS.maxContinuationFindingChars);
      if (bounded.length === 0) continue;
      verifiedFindings.push({ tool, ok: entry["ok"] === true, summary: bounded });
    }
  }
  const boundedWorkingState =
    typeof workingState === "string"
      ? workingState.trim().slice(0, SHISO_LIMITS.maxContinuationWorkingStateChars)
      : undefined;
  const boundedEvidenceGap =
    typeof evidenceGapRaw === "string"
      ? evidenceGapRaw.trim().slice(0, SHISO_LIMITS.maxContinuationWorkingStateChars)
      : undefined;
  const activeTaskRaw = raw["active_task"];
  let activeTask: ShisoConversationContinuation["active_task"];
  if (isPlainObject(activeTaskRaw) && activeTaskRaw["kind"] === "nutrition_completion") {
    const taskId = typeof activeTaskRaw["task_id"] === "string"
      ? activeTaskRaw["task_id"].trim().slice(0, 160)
      : "";
    const pendingSummary = typeof activeTaskRaw["pending_summary"] === "string"
      ? activeTaskRaw["pending_summary"].trim().slice(0, 400)
      : "";
    if (taskId.length > 0 && pendingSummary.length > 0) {
      activeTask = { kind: "nutrition_completion", task_id: taskId, pending_summary: pendingSummary };
    }
  }
  if (
    earlierUserMessages.length === 0 &&
    earlierAssistantMessages.length === 0 &&
    verifiedFindings.length === 0 &&
    (boundedWorkingState === undefined || boundedWorkingState.length === 0) &&
    (boundedEvidenceGap === undefined || boundedEvidenceGap.length === 0) &&
    openingObjective.length === 0 &&
    activeTask === undefined
  ) {
    return undefined;
  }
  return {
    ...(openingObjective ? { opening_objective: openingObjective } : {}),
    earlier_user_messages: earlierUserMessages,
    earlier_assistant_messages: earlierAssistantMessages,
    verified_findings: verifiedFindings,
    ...(boundedWorkingState ? { working_state: boundedWorkingState } : {}),
    ...(boundedEvidenceGap ? { evidence_gap: boundedEvidenceGap } : {}),
    ...(activeTask !== undefined ? { active_task: activeTask } : {}),
  };
}

function readObservation(raw: unknown): ShisoObservation | undefined {
  if (!isPlainObject(raw)) return undefined;
  const tool = raw["tool"];
  if (!isShisoToolName(tool)) return undefined;
  const ok = raw["ok"];
  if (ok === true) {
    const summary = raw["summary"];
    const data = raw["data"];
    if (typeof summary !== "string") return undefined;
    return {
      ok: true,
      tool,
      summary: summary.slice(0, 4000),
      data: isPlainObject(data) ? (data as Record<string, unknown>) : {},
    };
  }
  const code = raw["code"];
  const message = raw["message"];
  return {
    ok: false,
    tool,
    code:
      typeof code === "string"
        ? (KNOWN_CODES.has(code) ? (code as never) : "unsupported")
        : "unsupported",
    message: typeof message === "string" ? message.slice(0, 500) : "The capability did not succeed.",
  };
}

/**
 * Already-collected findings carried forward so a turn can report real evidence
 * without spending another tool call. Only the bounded application-produced
 * summary string is accepted — a model can never author an entry here, because
 * this runs on the wire before any model output exists.
 */
function readCollected(raw: unknown): ShisoCollectedFinding[] {
  if (!Array.isArray(raw)) return [];
  const out: ShisoCollectedFinding[] = [];
  for (const entry of raw.slice(0, 32)) {
    if (!isPlainObject(entry)) continue;
    const tool = entry["tool"];
    if (!isShisoToolName(tool)) continue;
    const summary = entry["summary"];
    if (typeof summary !== "string") continue;
    const bounded = summary.trim().slice(0, 400);
    if (bounded.length === 0) continue;
    out.push({ tool, ok: entry["ok"] === true, summary: bounded });
  }
  return out;
}

/**
 * Returns the validated request, or null when the body is unusable. Never
 * throws and never partially accepts an unknown shape.
 */
export function readShisoTurnRequest(raw: unknown): ShisoTurnRequestBody | null {
  if (!isPlainObject(raw)) return null;
  for (const key of Object.keys(raw)) {
    if (!TOP_LEVEL_KEYS.has(key)) return null;
  }
  if (raw["turn_version"] !== SHISO_TURN_CONTRACT_VERSION) return null;
  const userMessage = raw["user_message"];
  if (typeof userMessage !== "string") return null;
  const trimmed = userMessage.trim().slice(0, SHISO_LIMITS.maxUserMessageChars);
  if (trimmed.length === 0) return null;

  const observation = readObservation(raw["observation"]);
  const collected = readCollected(raw["collected"]);
  const continuation = readContinuation(raw["continuation"]);
  const availableTools = readAvailableTools(raw["available_tools"]);
  const taskEvidence = typeof raw["task_evidence"] === "string"
    ? raw["task_evidence"].trim().slice(0, SHISO_LIMITS.maxTaskEvidenceChars)
    : "";
  const rawLease = raw["execution_turn_id"];
  const executionTurnId = typeof rawLease === "string" && /^[A-Za-z0-9-]{8,64}$/.test(rawLease)
    ? rawLease
    : undefined;
  return {
    turn_version: SHISO_TURN_CONTRACT_VERSION,
    user_message: trimmed,
    history: readHistory(raw["history"]),
    ...(continuation !== undefined ? { continuation } : {}),
    ...(availableTools !== undefined ? { available_tools: availableTools } : {}),
    context: readContext(raw["context"]),
    ...(observation !== undefined ? { observation } : {}),
    ...(collected.length > 0 ? { collected } : {}),
    ...(taskEvidence.length > 0 ? { task_evidence: taskEvidence } : {}),
    ...(raw["finalize"] === true ? { finalize: true } : {}),
    model_invocations_used: boundedInt(raw["model_invocations_used"], 1000),
    tool_calls_used: boundedInt(raw["tool_calls_used"], 1000),
    research_calls_used: boundedInt(raw["research_calls_used"], 1000),
    ...(executionTurnId ? { execution_turn_id: executionTurnId } : {}),
  };
}

export type { ShisoToolName };
