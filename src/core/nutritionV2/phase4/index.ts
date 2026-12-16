/**
 * The Kitchen Codex — Advanced Nutrition Phase 4: isolated barrel.
 *
 * PURE, platform-neutral, offline, ADVISORY REVIEW AND DISPLAY ONLY. This
 * barrel is intentionally NOT re-exported from `src/core/nutritionV2/index.ts`
 * or `src/core/index.ts`: the React presentation layer imports it explicitly.
 *
 * The internal session authority registry is module-local to `./session` and is
 * never exported.
 */

export * from './types';
export * from './adapt';
export * from './session';
export * from './state';
export * from './display';
export * from './stored';
export * from './portion';
export * from './countPortion';
export * from './countContext';
export * from './householdContext';
export * from './userMass';
export * from './rows';
export * from './analyzer';
export * from './liveRow';
export * from './hydrate';
export * from './aiResolve';
export * from './aiFirstVerify';
export * from './aiAmountResolve';
export * from './aiHouseholdResolve';
export * from './deterministicAcceptanceView';
export * from './aiPlanReconcile';
// Phase 4 is the explicit application review boundary for the pure matching
// projection. SHISO orchestration and Phase 5 authorization consume this
// reviewed projection through the boundary rather than reaching into the
// isolated matching namespace directly.
export { projectIngredientAlternatives } from '../matching/query';
export * from './ingredientInvestigation';
export * from './edibleYield';
export * from './cookingAdjustment';
export type { AiResolutionIssueKind } from '../aiResolution';
