/**
 * The Kitchen Codex — AiProvider barrel (v0.6.0 Phase 1).
 *
 * Convenience re-exports so consumers/tests import the provider layer from one
 * place instead of reaching into each module.
 */

export type {
  AiCapability,
  AiCapabilities,
  AiGenerateOptions,
  AiJsonSchema,
  AiProvider,
  AiSearchOptions,
  AiSearchResult,
  AiStructuredOptions,
} from "./types.js";
export { GeminiProvider } from "./geminiProvider.js";
export { OpenRouterProvider, OPENROUTER_MODEL_CAPABILITIES, OPENROUTER_STRUCTURED_MODEL } from "./openRouterProvider.js";
export {
  DeepSeekProvider,
  DEEPSEEK_MODEL_CAPABILITIES,
  DEEPSEEK_FLASH_MODEL,
  DEEPSEEK_PRO_MODEL,
} from "./deepSeekProvider.js";
export {
  OpenAIProvider,
  OPENAI_MODEL_CAPABILITIES,
  OPENAI_DEFAULT_MODEL,
  OPENAI_FALLBACK_MODEL,
  OPENAI_MODELS,
  OPENAI_API_BASE_URL,
  OPENAI_RESPONSES_ENDPOINT,
  OPENAI_TEXT_TIMEOUT_MS,
  OPENAI_DEFAULT_MAX_OUTPUT_TOKENS,
  OPENAI_MAX_OUTPUT_TOKENS,
} from "./openAIProvider.js";
export {
  getAiProvider,
  getDefaultAiProvider,
  getRegisteredProviders,
  findRegisteredProvider,
  effectiveCapabilities,
  hasAllCapabilities,
  selectCandidates,
  selectAiCandidates,
  runWithAiFallback,
} from "./providerRegistry.js";
export type {
  RegisteredProvider,
  AiCandidate,
  AiCapabilityKey,
  FallbackResult,
  FallbackRunOptions,
  FallbackRetryPolicy,
} from "./providerRegistry.js";
export {
  ProviderOperationError,
  FALLBACK_ELIGIBLE_ERROR_CODES,
  classifyProviderError,
  normalizeProviderError,
  toProviderDiagnostic,
  isFallbackEligible,
} from "./providerErrors.js";
export type { ProviderErrorCode, ProviderErrorContext, ProviderDiagnostic } from "./providerErrors.js";
export {
  createProviderFailure,
  providerFailureFromError,
  isSafeToRetry,
  guidanceForDomain,
  messageForDomain,
} from "./providerFailure.js";
export type {
  ProviderFailure,
  ProviderFailureStage,
  ProviderDomainCode,
  ProviderCompletionState,
  ProviderGuidance,
} from "./providerFailure.js";
export {
  resolveProviderReadiness,
  summarizeProviderReadiness,
} from "./providerReadiness.js";
export type {
  ProviderReadinessSnapshot,
  ProviderReadinessSummary,
  CredentialPersistence,
  CredentialAuthorization,
} from "./providerReadiness.js";
export {
  getRecentExecutionDiagnostics,
  startExecutionTrace,
} from "./executionDiagnostics.js";
export type { ExecutionTrace, ExecutionAttemptTrace } from "./executionDiagnostics.js";
export { OPERATION_REQUIRED_CAPABILITIES, operationRequiredCapabilities } from "./operations.js";
export type { AiOperation } from "./operations.js";
export { resolveRoleCandidates } from "./roleCandidates.js";
export { roleModelsForProvider, curatedTextModels } from "./roleModels.js";
export {
  coerceLegacyOperationSelection,
  coerceSelectionInput,
  hasExplicitUserSelection,
  validateUserTextSelection,
  userTextSelectionMatchesOperation,
  resolveTextCandidateContext,
  resolveExecutableTextCandidates,
  validateUserImageSelection,
  resolveEffectiveImageSelection,
} from "./effectiveSelection.js";
export type {
  EffectiveImageSelection,
  SelectedOperationMetadata,
  SelectionInput,
  CoercedSelectionInput,
} from "./effectiveSelection.js";
export {
  parseTextSelectionHeader,
  parseImageSelectionHeader,
  isExplicitSelectionIntent,
  selectionIntentToMetadata,
  SELECTION_HEADER_NAMES,
  SELECTION_HEADER_BOUNDS,
} from "./parseSelectionMetadata.js";
export type {
  SelectionHeaderSource,
  SelectionIntent,
  SelectionInvalidReason,
} from "./parseSelectionMetadata.js";
export {
  resolveCredential,
  isCredentialSource,
  createCredentialBoundTextProvider,
  createSessionBoundTextProvider,
  supportsSessionBoundTextProvider,
  createCredentialBoundImageProvider,
  createSessionBoundImageProvider,
  supportsSessionBoundImageProvider,
} from "./credentialResolver.js";
export type {
  CredentialSource,
  CredentialLease,
  CredentialResolution,
  CredentialErrorCode,
} from "./credentialResolver.js";
