/**
 * The Kitchen Codex — authoritative provider readiness (ASA-02).
 *
 * One provider-neutral readiness snapshot for every consumer (Studio, SHISO,
 * creation, nutrition and research). It separates the questions that were
 * previously conflated:
 *
 *   requested assignment  ≠ effective assignment
 *   operator policy       ≠ user preference
 *   credential present    ≠ authorization valid
 *   catalog reachable     ≠ account connected
 *   model discovered      ≠ model verified for this operation
 *
 * This module performs NO network request and reads NO secret value. It may
 * name a credential source, account presence and catalog freshness, but never a
 * credential, token, account identifier or raw provider body.
 */

import type { AiCandidate, AiCapabilityKey, RegisteredProvider } from "./providerRegistry.js";
import {
  effectiveCapabilities,
  getRegisteredProviders,
  selectCandidates,
} from "./providerRegistry.js";
import {
  coerceSelectionInput,
  isNativePlanRecipeSelection,
  resolveTextCandidateContext,
  type SelectionInput,
} from "./effectiveSelection.js";
import { isNativePlanNutritionSelection } from "./nativePlanNutrition.js";
import { createChatGptPlanProvider } from "./chatGptPlanProvider.js";
import { validateUserTextSelection } from "./effectiveSelection.js";
import { roleModelsForProvider } from "./roleModels.js";
import { getTextSelection } from "./providerSelection.js";
import type { AiOperation } from "./operations.js";
import { AI_OPERATIONS, operationRequiredCapabilities } from "./operations.js";
import {
  CHATGPT_PLAN_PROVIDER_ID,
  CHATGPT_PLAN_CATALOG_AUTHORITY_MAX_AGE_MS,
  chatGptPlanModelIds,
  getChatGptPlanBridgeConfig,
  getChatGptPlanConnectionSnapshot,
  isValidChatGptPlanAccountKey,
  type ChatGptPlanConnectionSnapshot,
} from "./chatGptPlanBridge.js";
import { resolveCredential, type CredentialSource } from "./credentialResolver.js";
import {
  createProviderFailure,
  type ProviderFailure,
  type ProviderFailureStage,
  type ProviderGuidance,
} from "./providerFailure.js";

export type CredentialPersistence =
  | "server_environment"
  | "encrypted_desktop"
  | "session_memory"
  | "unavailable"
  | "unknown";

export type CredentialAuthorization =
  | "authorized"
  | "configured"
  | "missing"
  | "expired_refreshable"
  | "rejected"
  | "restricted"
  | "unknown";

export interface ProviderReadinessSnapshot {
  readonly operation: AiOperation;
  readonly requested: {
    readonly providerId?: string;
    readonly modelId?: string;
    readonly credentialSource: CredentialSource;
    readonly accountPresent: boolean;
  };
  readonly effective: {
    readonly providerId: string;
    readonly model: string;
    readonly source: "server_managed" | "user_selected" | "server_default";
    readonly credentialSource: CredentialSource;
  } | null;
  readonly policy: {
    readonly selectionMode: "server_default" | "server_managed";
    readonly valid: boolean;
    /** True when an explicit preference is overridden by a valid operator pin. */
    readonly conflict: boolean;
  };
  readonly credential: {
    readonly source: CredentialSource;
    readonly persistence: CredentialPersistence;
    readonly configured: boolean;
    readonly authorization: CredentialAuthorization;
  };
  readonly catalog: {
    readonly state: "fresh" | "stale" | "unavailable" | "unknown";
    readonly observedAt?: number;
    readonly lastSuccessAt?: number;
    readonly modelAvailable: boolean | "unknown";
    readonly failureStage?: ProviderFailureStage;
  };
  readonly capability: {
    readonly ready: boolean;
    readonly required: AiCapabilityKey[];
    readonly missing: AiCapabilityKey[];
  };
  readonly failure?: ProviderFailure;
  readonly guidance: ProviderGuidance;
}

function failure(
  stage: ProviderFailureStage,
  domainCode: Parameters<typeof createProviderFailure>[0]["domainCode"],
  code: Parameters<typeof createProviderFailure>[0]["code"],
  extra: Partial<Parameters<typeof createProviderFailure>[0]> = {},
): ProviderFailure {
  return createProviderFailure({ stage, domainCode, code, ...extra });
}

function credentialPersistenceForNative(
  snapshot: ChatGptPlanConnectionSnapshot,
): CredentialPersistence {
  switch (snapshot.persistence) {
    case "encrypted_desktop":
      return "encrypted_desktop";
    case "session_memory":
      return "session_memory";
    case "unavailable":
      return "unavailable";
    default:
      return "unknown";
  }
}

function nativeFailure(
  selection: { modelId?: string; accountKey?: string; accountKeyPresent: boolean },
  snapshot: ChatGptPlanConnectionSnapshot,
): { failure: ProviderFailure; catalogState: ProviderReadinessSnapshot["catalog"]["state"]; authorization: CredentialAuthorization } {
  const model = selection.modelId;
  if (getChatGptPlanBridgeConfig() === null) {
    // The native bridge is absent in this deployment/build. Do not describe
    // that as a catalog outage; there is no account authority to check.
    return {
      failure: failure("credential", "ACCOUNT_MISSING", "AUTH", {
        providerId: CHATGPT_PLAN_PROVIDER_ID,
        ...(model ? { model } : {}),
        submitted: false,
        completion: "not_started",
      }),
      catalogState: "unknown",
      authorization: "missing",
    };
  }
  if (snapshot.discovery === "failed") {
    return {
      failure: failure("discovery", "TEMPORARY_UNAVAILABLE", "UNAVAILABLE", {
        providerId: CHATGPT_PLAN_PROVIDER_ID,
        ...(model ? { model } : {}),
        ...(snapshot.failure?.status ? { status: snapshot.failure.status } : {}),
        retryable: snapshot.failure?.retryable === true,
        submitted: false,
        completion: "not_started",
      }),
      catalogState: "unavailable",
      authorization: "unknown",
    };
  }
  if (snapshot.discovery !== "ok") {
    return {
      failure: failure("discovery", "TEMPORARY_UNAVAILABLE", "UNAVAILABLE", {
        providerId: CHATGPT_PLAN_PROVIDER_ID,
        ...(model ? { model } : {}),
        submitted: false,
        completion: "not_started",
      }),
      catalogState: "unknown",
      authorization: "unknown",
    };
  }
  const stale = snapshot.fetchedAt <= 0 || Date.now() - snapshot.fetchedAt > 5 * 60_000;
  const catalogState: ProviderReadinessSnapshot["catalog"]["state"] = stale ? "stale" : "fresh";
  if (!snapshot.connected) {
    return {
      failure: failure("credential", "ACCOUNT_MISSING", "AUTH", {
        providerId: CHATGPT_PLAN_PROVIDER_ID,
        ...(model ? { model } : {}),
        submitted: false,
        completion: "not_started",
      }),
      catalogState,
      authorization: "missing",
    };
  }
  if (!snapshot.planEnabled) {
    return {
      failure: failure("credential", "SCOPE_REJECTED", "AUTH", {
        providerId: CHATGPT_PLAN_PROVIDER_ID,
        ...(model ? { model } : {}),
        submitted: false,
        completion: "not_started",
      }),
      catalogState,
      authorization: "restricted",
    };
  }
  if (stale) {
    return {
      failure: failure("discovery", "TEMPORARY_UNAVAILABLE", "UNAVAILABLE", {
        providerId: CHATGPT_PLAN_PROVIDER_ID,
        ...(model ? { model } : {}),
        retryable: true,
        submitted: false,
        completion: "not_started",
      }),
      catalogState,
      authorization: "authorized",
    };
  }
  if (!selection.accountKeyPresent) {
    return {
      failure: failure("selection", "ACCOUNT_MISSING", "AUTH", {
        providerId: CHATGPT_PLAN_PROVIDER_ID,
        submitted: false,
        completion: "not_started",
      }),
      catalogState,
      authorization: "missing",
    };
  }
  if (snapshot.activeAccountKey && selection.accountKey && snapshot.activeAccountKey !== selection.accountKey) {
    return {
      failure: failure("selection", "ACCOUNT_MISSING", "AUTH", {
        providerId: CHATGPT_PLAN_PROVIDER_ID,
        ...(model ? { model } : {}),
        submitted: false,
        completion: "not_started",
      }),
      catalogState,
      authorization: "missing",
    };
  }
  return {
    failure: failure("selection", "MODEL_UNSUPPORTED", "UNSUPPORTED_CAPABILITY", {
      providerId: CHATGPT_PLAN_PROVIDER_ID,
      ...(model ? { model } : {}),
      submitted: false,
      completion: "not_started",
    }),
    catalogState,
    authorization: "authorized",
  };
}

/**
 * Resolves readiness for one operation from the same selection/registry truth
 * execution uses. A missing candidate always yields a typed failure whose
 * guidance distinguishes account, credential, model, policy, catalog and
 * capability conditions.
 */
export function resolveProviderReadiness(
  operation: AiOperation,
  userSelection?: SelectionInput,
  regs: RegisteredProvider[] = getRegisteredProviders(),
): ProviderReadinessSnapshot {
  const coerced = coerceSelectionInput(userSelection);
  const metadata = coerced.metadata;
  const requestedCredentialSource: CredentialSource = metadata?.credentialSource ?? "server_environment";
  const pinned = getTextSelection();
  const requested = {
    ...(metadata?.providerId ? { providerId: metadata.providerId } : {}),
    ...(metadata?.modelId ? { modelId: metadata.modelId } : {}),
    credentialSource: requestedCredentialSource,
    accountPresent: isValidChatGptPlanAccountKey(metadata?.accountKey),
  };

  const context = resolveTextCandidateContext(operation, regs, userSelection);
  const required = operationRequiredCapabilities(operation);
  const candidates: AiCandidate[] = selectCandidates(regs, context.candidates, required);
  const candidate = candidates[0];

  // ASA-02-F1: the native plan has validated operation-specific adapters for
  // nutrition and recipe creation. Their actual execution resolvers accept the
  // same exact selection, so readiness must use those predicates instead of
  // applying the generic structured-output gate.
  const nativeNutritionCompatible =
    operation === "nutrition" && isNativePlanNutritionSelection(userSelection);
  const nativeRecipeCompatible =
    operation === "createRecipe" && isNativePlanRecipeSelection(userSelection);
  const nativeValidated =
    !candidate && metadata?.providerId === CHATGPT_PLAN_PROVIDER_ID &&
    metadata?.credentialSource === "native_plan" &&
    (nativeNutritionCompatible || nativeRecipeCompatible)
      ? validateUserTextSelection(metadata, regs, "native_plan")
      : null;
  let resolvedCandidate: AiCandidate | undefined = candidate;
  if (!resolvedCandidate && nativeValidated?.modelId) {
    const provider = createChatGptPlanProvider(metadata?.accountKey);
    if (provider) {
      resolvedCandidate = {
        provider,
        model: nativeValidated.modelId,
        credentialSource: "native_plan",
        singleAttempt: true,
        terminalOnFailure: true,
      };
    }
  }
  const nativeSpecialReady =
    Boolean(resolvedCandidate) &&
    (nativeNutritionCompatible || nativeRecipeCompatible);

  const conflict =
    pinned.selectionMode === "server_managed" &&
    coerced.explicit &&
    Boolean(metadata?.providerId) &&
    (metadata?.providerId !== pinned.selectedProviderId ||
      (Boolean(metadata?.modelId) && Boolean(pinned.selectedModelId) && metadata?.modelId !== pinned.selectedModelId));

  const nativeSnapshot = getChatGptPlanConnectionSnapshot();
  const effectiveProviderId = resolvedCandidate?.provider.id ?? metadata?.providerId ?? pinned.selectedProviderId;
  // Native-specific readiness applies to the EFFECTIVE provider. A valid
  // operator pin to another provider must not be described with native state.
  const isNative = resolvedCandidate
    ? resolvedCandidate.provider.id === CHATGPT_PLAN_PROVIDER_ID
    : effectiveProviderId === CHATGPT_PLAN_PROVIDER_ID;

  let persistence: CredentialPersistence = "unknown";
  let configured = false;
  let authorization: CredentialAuthorization = "unknown";
  // The credential section describes the EFFECTIVE execution authority. A
  // superseded user preference must not be reported as the credential in use.
  const effectiveCredentialSource: CredentialSource =
    context.source === "server_managed" ? "server_environment" : requestedCredentialSource;

  if (isNative) {
    persistence = credentialPersistenceForNative(nativeSnapshot);
    configured = getChatGptPlanBridgeConfig() !== null;
    authorization = nativeSnapshot.discovery === "failed"
      ? "unknown"
      : !nativeSnapshot.connected
        ? "missing"
        : !nativeSnapshot.planEnabled
          ? "restricted"
          : "authorized";
  } else if (effectiveCredentialSource === "session_only") {
    persistence = "session_memory";
    const lease = resolveCredential(
      effectiveProviderId ?? metadata?.providerId ?? "",
      "session_only",
    );
    configured = lease.ok;
    authorization = lease.ok ? "authorized" : "missing";
  } else if (effectiveCredentialSource === "server_environment") {
    persistence = "server_environment";
    const lease = resolveCredential(
      resolvedCandidate?.provider.id ?? effectiveProviderId ?? metadata?.providerId ?? "",
      "server_environment",
    );
    configured = lease.ok;
    authorization = lease.ok ? "configured" : "missing";
  }

  const effective = resolvedCandidate
    ? {
        providerId: resolvedCandidate.provider.id,
        model: resolvedCandidate.model,
        source: context.source,
        credentialSource: context.credentialSource,
      }
    : null;

  let modelAvailable: boolean | "unknown" = resolvedCandidate ? true : "unknown";
  let catalogState: ProviderReadinessSnapshot["catalog"]["state"] = "unknown";
  if (isNative) {
    if (nativeSnapshot.discovery === "failed") catalogState = "unavailable";
    else if (nativeSnapshot.discovery !== "ok") catalogState = "unknown";
    else if (nativeSnapshot.fetchedAt <= 0 || Date.now() - nativeSnapshot.fetchedAt > 5 * 60_000) catalogState = "stale";
    else catalogState = "fresh";
    if (resolvedCandidate) modelAvailable = true;
    else if (nativeSnapshot.discovery === "ok" && nativeSnapshot.connected && nativeSnapshot.planEnabled) {
      modelAvailable = requested.modelId
        ? chatGptPlanModelIds().includes(requested.modelId)
        : false;
    }
  }

  let missingCapabilities: AiCapabilityKey[] = [];
  if (resolvedCandidate && !nativeSpecialReady) {
    const registered = regs.find((entry) => entry.provider.id === resolvedCandidate!.provider.id);
    if (registered) {
      const caps = effectiveCapabilities(registered, resolvedCandidate.model);
      missingCapabilities = required.filter((key) => caps[key] !== true);
    }
  } else if (!resolvedCandidate && metadata?.providerId && metadata?.modelId) {
    const registered = regs.find((entry) => entry.provider.id === metadata.providerId);
    if (registered) {
      const caps = effectiveCapabilities(registered, metadata.modelId);
      missingCapabilities = required.filter((key) => caps[key] !== true);
    }
  }

  let readinessFailure: ProviderFailure | undefined;
  if (!resolvedCandidate) {
    if (coerced.invalid) {
      readinessFailure = failure("selection", "REQUEST_INVALID", "PROVIDER_ERROR", {
        providerId: metadata?.providerId,
        model: metadata?.modelId,
        retryable: false,
        submitted: false,
        completion: "not_started",
      });
    } else if (context.source === "server_managed") {
      const managedProviderId = pinned.selectedProviderId;
      const managed = managedProviderId
        ? regs.find((entry) => entry.provider.id === managedProviderId)
        : undefined;
      if (!pinned.valid || !managedProviderId || !managed || managed.enabled === false) {
        readinessFailure = failure("selection", "POLICY_CONFLICT", "UNSUPPORTED_CAPABILITY", {
          providerId: managedProviderId,
          model: pinned.selectedModelId,
          submitted: false,
          completion: "not_started",
        });
      } else {
        const managedCredential = resolveCredential(managedProviderId, "server_environment");
        if (!managedCredential.ok) {
          readinessFailure = failure("credential", "CREDENTIAL_MISSING", "AUTH", {
            providerId: managedProviderId,
            model: pinned.selectedModelId,
            submitted: false,
            completion: "not_started",
          });
        } else {
          const managedModel = pinned.selectedModelId ?? roleModelsForProvider(managedProviderId, operation)[0];
          const managedCaps = managedModel
            ? effectiveCapabilities(managed, managedModel)
            : undefined;
          const managedMissing = managedCaps
            ? required.filter((key) => managedCaps[key] !== true)
            : required.slice();
          if (managedModel && managedMissing.length === 0) {
            readinessFailure = failure("dispatch", "TEMPORARY_UNAVAILABLE", "UNAVAILABLE", {
              providerId: managedProviderId,
              model: managedModel,
              retryable: false,
              submitted: false,
              completion: "not_started",
            });
          } else {
            readinessFailure = failure("selection", "MODEL_UNSUPPORTED", "UNSUPPORTED_CAPABILITY", {
              providerId: managedProviderId,
              model: managedModel,
              submitted: false,
              completion: "not_started",
            });
          }
        }
      }
    } else if (context.pricingBlocked) {
      readinessFailure = failure("selection", "POLICY_CONFLICT", "PROVIDER_ERROR", {
        providerId: metadata?.providerId,
        model: metadata?.modelId,
        submitted: false,
        completion: "not_started",
      });
    } else if (isNative) {
      const native = nativeFailure(
        {
          ...(requested.modelId ? { modelId: requested.modelId } : {}),
          ...(metadata?.accountKey ? { accountKey: metadata.accountKey } : {}),
          accountKeyPresent: requested.accountPresent,
        },
        nativeSnapshot,
      );
      readinessFailure = native.failure;
      catalogState = native.catalogState;
      authorization = native.authorization;
    } else if (requestedCredentialSource === "session_only" && !configured) {
      readinessFailure = failure("credential", "CREDENTIAL_MISSING", "AUTH", {
        providerId: metadata?.providerId,
        model: metadata?.modelId,
        submitted: false,
        completion: "not_started",
      });
    } else if (requestedCredentialSource === "server_environment" && !configured) {
      readinessFailure = failure("credential", "CREDENTIAL_MISSING", "AUTH", {
        providerId: metadata?.providerId,
        model: metadata?.modelId,
        submitted: false,
        completion: "not_started",
      });
    } else if (missingCapabilities.length > 0) {
      readinessFailure = failure("selection", "MODEL_UNSUPPORTED", "UNSUPPORTED_CAPABILITY", {
        providerId: metadata?.providerId,
        model: metadata?.modelId,
        submitted: false,
        completion: "not_started",
      });
    } else if (coerced.explicit) {
      readinessFailure = failure("selection", "MODEL_UNSUPPORTED", "UNSUPPORTED_CAPABILITY", {
        providerId: metadata?.providerId,
        model: metadata?.modelId,
        submitted: false,
        completion: "not_started",
      });
    } else {
      readinessFailure = failure("selection", "MODEL_UNSUPPORTED", "UNSUPPORTED_CAPABILITY", {
        submitted: false,
        completion: "not_started",
      });
    }
  }

  return {
    operation,
    requested,
    effective,
    policy: {
      selectionMode: pinned.selectionMode,
      valid: pinned.valid,
      conflict,
    },
    credential: {
      source: effectiveCredentialSource,
      persistence,
      configured,
      authorization,
    },
    catalog: {
      state: catalogState,
      ...(isNative && nativeSnapshot.fetchedAt > 0 ? { observedAt: nativeSnapshot.fetchedAt } : {}),
      ...(isNative && nativeSnapshot.lastSuccessAt > 0 ? { lastSuccessAt: nativeSnapshot.lastSuccessAt } : {}),
      modelAvailable,
      ...(nativeSnapshot.failure ? { failureStage: "discovery" as const } : {}),
    },
    capability: {
      ready: Boolean(resolvedCandidate) && missingCapabilities.length === 0,
      required,
      missing: missingCapabilities,
    },
    ...(readinessFailure ? { failure: readinessFailure } : {}),
    guidance: readinessFailure?.guidance ?? "none",
  };
}

/** A compact, secret-free summary for `/api/providers` rows. */
export interface ProviderReadinessSummary {  readonly state: "ready" | "not_configured" | "not_connected" | "catalog_unavailable" | "restricted" | "unknown";
  readonly guidance: ProviderGuidance;
  readonly checkedAt?: number;
  readonly detail?: string;
}

/**
 * Provider-list readiness (not operation-specific). Native rows use the
 * discovery/connection snapshot; other rows use credential presence only and
 * never claim that a key was validated.
 */
export function summarizeProviderReadiness(input: {
  providerId: string;
  configured: boolean;
  enabled: boolean;
  available: boolean;
}): ProviderReadinessSummary {
  if (input.providerId === CHATGPT_PLAN_PROVIDER_ID) {
    const snapshot = getChatGptPlanConnectionSnapshot();
    if (!snapshot.discovery || snapshot.discovery === "unknown") {
      return { state: "unknown", guidance: "check_service", ...(snapshot.lastAttemptAt ? { checkedAt: snapshot.lastAttemptAt } : {}) };
    }
    if (snapshot.discovery === "failed") {
      return {
        state: "catalog_unavailable",
        guidance: "check_service",
        checkedAt: snapshot.lastAttemptAt,
        detail: "Catalog discovery failed; execution is blocked until a successful check.",
      };
    }
    if (!snapshot.connected) {
      return {
        state: "not_connected",
        guidance: "connect",
        checkedAt: snapshot.fetchedAt,
        detail: "No ChatGPT plan account is connected.",
      };
    }
    if (!snapshot.planEnabled) {
      return {
        state: "restricted",
        guidance: "review_access",
        checkedAt: snapshot.fetchedAt,
        detail: "The connected account has not granted plan usage.",
      };
    }
    if (
      snapshot.fetchedAt <= 0 ||
      Date.now() - snapshot.fetchedAt > CHATGPT_PLAN_CATALOG_AUTHORITY_MAX_AGE_MS
    ) {
      return {
        state: "unknown",
        guidance: "check_service",
        checkedAt: snapshot.lastAttemptAt,
        detail: "The catalog check is stale; refresh before execution.",
      };
    }
    return { state: "ready", guidance: "none", checkedAt: snapshot.fetchedAt };
  }
  if (!input.configured) {
    return { state: "not_configured", guidance: "connect", detail: "No credential is configured for this provider." };
  }
  if (!input.enabled || !input.available) {
    return { state: "restricted", guidance: "review_access", detail: "The provider is configured but not available for selection." };
  }
  return { state: "ready", guidance: "none" };
}

/** Bounds an untrusted readiness query to the known operation set. */
export function normalizeReadinessOperation(raw: unknown): AiOperation {
  return typeof raw === "string" && (AI_OPERATIONS as string[]).includes(raw)
    ? (raw as AiOperation)
    : "shisoConversation";
}

/** Serializes readiness without any account identifier or credential value. */
export function providerReadinessView(snapshot: ProviderReadinessSnapshot): Record<string, unknown> {
  return {
    operation: snapshot.operation,
    effective: snapshot.effective,
    policy: snapshot.policy,
    credential: {
      source: snapshot.credential.source,
      persistence: snapshot.credential.persistence,
      configured: snapshot.credential.configured,
      authorization: snapshot.credential.authorization,
    },
    catalog: snapshot.catalog,
    capability: snapshot.capability,
    guidance: snapshot.guidance,
    ...(snapshot.failure
      ? {
          failure: {
            stage: snapshot.failure.stage,
            domainCode: snapshot.failure.domainCode,
            code: snapshot.failure.code,
            ...(typeof snapshot.failure.status === "number" ? { status: snapshot.failure.status } : {}),
            retryable: snapshot.failure.retryable,
            ...(typeof snapshot.failure.retryAfterMs === "number" ? { retryAfterMs: snapshot.failure.retryAfterMs } : {}),
            submitted: snapshot.failure.submitted,
            completion: snapshot.failure.completion,
            guidance: snapshot.failure.guidance,
            message: snapshot.failure.message,
          },
        }
      : {}),
  };
}
