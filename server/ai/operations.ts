/**
 * The Kitchen Codex — AI operation capability requirements (v0.7 Phase 1A).
 *
 * Maps each server-side AI operation to the provider capabilities it REQUIRES.
 * This is the minimal operation-requirement model needed for selection. It does
 * NOT add Create-for-Me or generalized Search-the-Web roles yet; those arrive in
 * later phases by extending this map (plus their own operations).
 */

import type { AiCapabilityKey } from "./providerRegistry.js";

/** The server-side AI operations that exist today. */
export type AiOperation =
  | "kitchenInterpret"
  | "kitchenRank"
  | "kitchenDiscover"
  | "shisoConversation"
  | "culinaryResearch"
  | "nutrition"
  | "metadataRecovery"
  | "recipeGrabber"
  | "createRecipe";

/** Every server-side AI operation, in a stable order (single source for catalogs). */
export const AI_OPERATIONS: AiOperation[] = [
  "kitchenInterpret",
  "kitchenRank",
  "kitchenDiscover",
  "shisoConversation",
  "culinaryResearch",
  "nutrition",
  "metadataRecovery",
  "recipeGrabber",
  "createRecipe",
];

/**
 * Required capabilities per operation. `structuredOutput` operations retain their
 * existing deterministic fallback; `kitchenDiscover` ONLY runs a webSearch-capable
 * provider (never an ordinary text generator). `createRecipe` (Create for Me) is
 * explicit invention and requires BOTH schema-constrained output AND recipe
 * generation — it never degrades to plain-text/json_object/regex extraction.
 */
export const OPERATION_REQUIRED_CAPABILITIES: Record<AiOperation, AiCapabilityKey[]> = {
  kitchenInterpret: ["structuredOutput"],
  kitchenRank: ["structuredOutput"],
  kitchenDiscover: ["webSearch"],
  // SHISO autonomous research requires a complete provider research turn with
  // real citations. It is deliberately separate from generic webSearch.
  culinaryResearch: ["webResearch"],
  // Shiso can use schema-constrained output when available, or its validated
  // JSON-over-text adapter for ordinary conversational text models.
  shisoConversation: [],
  // UNCHANGED generic gate. The native ChatGPT plan does NOT advertise
  // structuredOutput and is never made a generic nutrition candidate here.
  // NUT-INTEL-01-LA1 adds a separate, operation-specific validated text adapter
  // inside the supported nutrition operations, selected only by the exact native
  // account/model metadata.
  nutrition: ["structuredOutput"],
  metadataRecovery: ["structuredOutput"],
  recipeGrabber: ["structuredOutput"],
  createRecipe: ["structuredOutput", "recipeGeneration"],
};

/** Returns the required capabilities for an operation (empty for unknown ops). */
export function operationRequiredCapabilities(operation: AiOperation): AiCapabilityKey[] {
  return OPERATION_REQUIRED_CAPABILITIES[operation] ?? [];
}
