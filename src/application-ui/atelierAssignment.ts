/**
 * Secret-free presentation mapping for the two AI Studio assignments.
 *
 * This module consumes the existing server-owned catalog/readiness contracts
 * and the existing user preference cache. It does not decide which provider
 * executes, persist selections, or invent an additional readiness authority.
 */

import type { SavedSelection } from '../application/aiSelection';
import type { ProviderCatalogView } from './providerCatalog';
import type { ProviderOperationReadinessView } from './providerStatus';
import type { SessionKeyStatusView } from './sessionKey';
import { formatImageModelPrice, formatModelPrice } from './modelPicker';

export type AtelierLoadState = 'loading' | 'ready' | 'error';
export type AssignmentReadiness =
  | 'loading'
  | 'ready'
  | 'available'
  | 'not_configured'
  | 'disconnected'
  | 'unavailable'
  | 'model_unavailable'
  | 'unknown';

export interface AssignmentPresentation {
  readonly providerId?: string;
  readonly providerName: string;
  readonly modelId?: string;
  readonly modelName: string;
  readonly selectionSource: string;
  readonly credentialSource: string;
  readonly credentialPersistence: string;
  readonly readiness: AssignmentReadiness;
  readonly readinessLabel: string;
  readonly readinessDetail: string;
  readonly pricing: string;
  readonly usage: string;
}

function sourceLabel(
  source: 'server_managed' | 'user_selected' | 'server_default' | undefined,
): string {
  switch (source) {
    case 'server_managed': return 'Managed by the server';
    case 'user_selected': return 'Your selection';
    case 'server_default': return 'Application default';
    default: return 'Assignment unavailable';
  }
}

function credentialLabel(source: string | undefined): string {
  switch (source) {
    case 'native_plan': return 'ChatGPT subscription';
    case 'session_only': return 'Your API key';
    case 'server_environment': return 'Server-managed key';
    default: return 'Not reported';
  }
}

function persistenceLabel(value: string | undefined): string {
  switch (value) {
    case 'encrypted_desktop': return 'Encrypted on this device';
    case 'session_memory': return 'This session only';
    case 'server_environment': return 'Managed by the server';
    case 'unavailable': return 'Unavailable';
    case 'unknown': return 'Unknown';
    default: return 'Not reported';
  }
}

function readinessLabel(readiness: AssignmentReadiness): string {
  switch (readiness) {
    case 'loading': return 'Loading';
    case 'ready': return 'Ready';
    case 'available': return 'Available';
    case 'not_configured': return 'Not configured';
    case 'disconnected': return 'Disconnected';
    case 'unavailable': return 'Unavailable';
    case 'model_unavailable': return 'Model unavailable';
    case 'unknown': return 'Unknown';
  }
}

function basePresentation(input: {
  providerId?: string;
  providerName?: string;
  modelId?: string;
  modelName?: string;
  source?: 'server_managed' | 'user_selected' | 'server_default';
  credentialSource?: string;
  credentialPersistence?: string;
  readiness: AssignmentReadiness;
  readinessDetail?: string;
  pricing?: string;
  usage?: string;
}): AssignmentPresentation {
  return {
    providerId: input.providerId,
    providerName: input.providerName || 'No effective provider',
    modelId: input.modelId,
    modelName: input.modelName || (input.modelId ? input.modelId : 'No effective model'),
    selectionSource: sourceLabel(input.source),
    credentialSource: credentialLabel(input.credentialSource),
    credentialPersistence: persistenceLabel(input.credentialPersistence),
    readiness: input.readiness,
    readinessLabel: readinessLabel(input.readiness),
    readinessDetail: input.readinessDetail || '',
    pricing: input.pricing || 'Pricing is not reported by the provider catalog.',
    usage: input.usage || 'Usage totals are not reported in AI Studio.',
  };
}

function hasPricingMetadata(model: { pricing?: unknown; isFree?: boolean; costClass?: unknown }): boolean {
  return Boolean(model.pricing) || typeof model.isFree === 'boolean' || typeof model.costClass === 'string';
}

function textPrice(
  model: ProviderCatalogView['textProviders'][number]['models'][number] | undefined,
): string {
  if (!model || !hasPricingMetadata(model)) return 'Pricing is not reported by the provider catalog.';
  if (model.pricingVerified !== true) return 'Pricing is listed but not verified by the provider catalog.';
  return `Catalog pricing: ${formatModelPrice(model)}`;
}

function imagePrice(
  model: ProviderCatalogView['imageProviders'][number]['models'][number] | undefined,
): string {
  if (!model || !hasPricingMetadata(model)) return 'Pricing is not reported by the provider catalog.';
  if (model.pricingVerified !== true) return 'Pricing is listed but not verified by the provider catalog.';
  return `Catalog pricing: ${formatImageModelPrice(model as Parameters<typeof formatImageModelPrice>[0])}`;
}

/**
 * Maps the effective SHISO text assignment from the operation-readiness
 * response. A configured server key is never described as a connected account:
 * only the native subscription contract can report an authorized account.
 */
export function resolveTextAssignmentPresentation(input: {
  readonly loadState: AtelierLoadState;
  readonly catalog: ProviderCatalogView | null;
  readonly savedSelection: SavedSelection;
  readonly operationReadiness: ProviderOperationReadinessView | null;
}): AssignmentPresentation {
  const { loadState, catalog, savedSelection, operationReadiness: readiness } = input;
  if (loadState === 'loading') {
    return basePresentation({
      readiness: 'loading',
      readinessDetail: 'Reading the effective SHISO assignment.',
      usage: 'Usage totals are not reported in AI Studio.',
    });
  }
  if (loadState === 'error' || !catalog || !readiness) {
    return basePresentation({
      readiness: 'unknown',
      readinessDetail: 'Assignment readiness could not be verified. No alternate provider is assumed.',
    });
  }

  const locked = !catalog.selection.userSelectionAllowed.text &&
    catalog.selection.text.selectionMode === 'server_managed';
  const providerId = locked
    ? catalog.selection.text.selectedProviderId
    : readiness.effective?.providerId ??
      (savedSelection.mode === 'user_selected' ? savedSelection.providerId : undefined);
  const modelId = locked
    ? catalog.selection.text.selectedModelId
    : readiness.effective?.model ??
      (savedSelection.mode === 'user_selected' ? savedSelection.modelId : undefined);
  const source = locked
    ? 'server_managed'
    : readiness.effective?.source ??
      (savedSelection.mode === 'user_selected' ? 'user_selected' : 'server_default');
  const credentialSource = locked
    ? 'server_environment'
    : readiness.effective?.credentialSource ??
      (savedSelection.mode === 'user_selected' ? savedSelection.credentialSource : undefined);
  const provider = catalog.textProviders.find((row) => row.providerId === providerId);
  const model = provider?.models.find((row) => row.id === modelId) ??
    (provider && !modelId ? provider.models.find((row) => row.default) : undefined);
  const modelUnavailable = Boolean(modelId && !model);

  let state: AssignmentReadiness = 'unknown';
  let detail = 'The server did not provide a complete readiness result.';
  if (readiness.catalog.state === 'unavailable') {
    state = 'unavailable';
    detail = 'The provider catalog is unavailable; execution readiness is not confirmed.';
  } else if (
    (readiness.policy.selectionMode === 'server_managed' && !readiness.policy.valid) ||
    readiness.failure?.domainCode === 'POLICY_CONFLICT' ||
    readiness.failure?.domainCode === 'TEMPORARY_UNAVAILABLE'
  ) {
    state = 'unavailable';
    detail = 'The effective assignment is not executable. No alternate provider is assumed.';
  } else if (readiness.credential.authorization === 'missing') {
    state = credentialSource === 'native_plan' ? 'disconnected' : 'not_configured';
    detail = credentialSource === 'native_plan'
      ? 'Connect or select the authorized ChatGPT account; no other provider will be substituted.'
      : 'The selected credential source has no configured credential.';
  } else if (modelUnavailable || readiness.catalog.modelAvailable === false) {
    state = 'model_unavailable';
    detail = 'The selected model is not currently available in the authoritative catalog.';
  } else if (
    readiness.credential.authorization === 'rejected' ||
    readiness.credential.authorization === 'restricted'
  ) {
    state = 'unavailable';
    detail = 'The selected credential is not authorized for this assignment.';
  } else if (readiness.failure?.domainCode === 'MODEL_UNSUPPORTED') {
    state = 'model_unavailable';
    detail = 'The selected model cannot satisfy the current SHISO operation.';
  } else if (readiness.catalog.state === 'stale') {
    state = 'unknown';
    detail = 'The model catalog is stale; refresh before relying on this assignment.';
  } else if (readiness.capability.ready && readiness.effective) {
    if (
      credentialSource === 'native_plan' &&
      readiness.credential.authorization === 'authorized' &&
      readiness.catalog.modelAvailable === true
    ) {
      state = 'ready';
      detail = 'The native subscription, account authorization, model catalog and SHISO capability checks pass.';
    } else if (readiness.credential.configured) {
      state = 'available';
      detail = 'Local provider, credential and SHISO capability checks pass. The remote connection has not been probed.';
    } else {
      state = 'unknown';
      detail = 'Credential readiness is not confirmed by the server.';
    }
  }

  const providerName = provider?.name ?? providerId;
  const modelName = model?.displayName ?? model?.id ?? modelId;
  const usage = credentialSource === 'native_plan'
    ? 'Remaining plan usage is not reported here. Usage management is available in the ChatGPT connection controls.'
    : 'Usage totals are not reported by this provider.';
  return basePresentation({
    providerId,
    providerName,
    modelId,
    modelName,
    source,
    credentialSource,
    credentialPersistence: readiness.credential.persistence,
    readiness: state,
    readinessDetail: detail,
    pricing: textPrice(model),
    usage,
  });
}

/**
 * Maps the effective image assignment from the existing image catalog and
 * provider-scoped session-key status endpoint. The catalog's `available` field
 * is only local credential/provider availability, so this UI explicitly
 * distinguishes it from an explicit image credential check.
 */
export function resolveImageAssignmentPresentation(input: {
  readonly loadState: AtelierLoadState;
  readonly catalog: ProviderCatalogView | null;
  readonly savedSelection: SavedSelection;
  readonly sessionStatus: {
    readonly ok: boolean;
    readonly status?: number;
    readonly providers?: readonly SessionKeyStatusView[];
    readonly persistence?: { enabled: boolean; error: string | null };
  } | null;
}): AssignmentPresentation {
  const { loadState, catalog, savedSelection, sessionStatus } = input;
  if (loadState === 'loading') {
    return basePresentation({
      readiness: 'loading',
      readinessDetail: 'Reading the effective image assignment.',
      usage: 'Generation totals are not reported by this provider catalog.',
    });
  }
  if (loadState === 'error' || !catalog) {
    return basePresentation({
      readiness: 'unknown',
      readinessDetail: 'The image assignment could not be verified. No alternate provider is assumed.',
    });
  }

  const locked = !catalog.selection.userSelectionAllowed.image &&
    catalog.selection.image.selectionMode === 'server_managed';
  const defaultProvider = catalog.imageProviders.find((provider) =>
    provider.models.some((model) => model.default),
  );
  const defaultModel = defaultProvider?.models.find((model) => model.default);
  const providerId = locked
    ? catalog.selection.image.selectedProviderId
    : savedSelection.mode === 'user_selected'
      ? savedSelection.providerId
      : defaultProvider?.providerId;
  const modelId = locked
    ? catalog.selection.image.selectedModelId
    : savedSelection.mode === 'user_selected'
      ? savedSelection.modelId
      : defaultModel?.id;
  const source = locked
    ? 'server_managed'
    : savedSelection.mode === 'user_selected'
      ? 'user_selected'
      : 'server_default';
  const credentialSource = locked
    ? 'server_environment'
    : savedSelection.mode === 'user_selected'
      ? savedSelection.credentialSource ?? 'server_environment'
      : 'server_environment';
  const provider = catalog.imageProviders.find((row) => row.providerId === providerId);
  const model = provider?.models.find((row) => row.id === modelId) ??
    (provider && !modelId ? provider.models.find((row) => row.default) : undefined);
  const modelUnavailable = !providerId || !provider || !model;

  let state: AssignmentReadiness = 'unknown';
  let detail = 'Image-provider status could not be verified.';
  let persistence: string | undefined;
  if (locked && !catalog.selection.image.valid) {
    state = 'unavailable';
    detail = 'The server-managed image assignment is invalid; the app will not substitute another provider.';
  } else if (modelUnavailable) {
    state = 'model_unavailable';
    detail = 'The selected image provider or model is not in the current authoritative catalog.';
  } else if (credentialSource === 'session_only') {
    if (
      catalog.sessionByokSupported !== true ||
      provider?.sessionKeySupported !== true ||
      (sessionStatus && !sessionStatus.ok && sessionStatus.status === 503)
    ) {
      state = 'unavailable';
      detail = 'Session-only credentials are unavailable in this deployment.';
    } else if (!sessionStatus) {
      state = 'unknown';
      detail = 'Session credential status has not been verified.';
    } else if (!sessionStatus.ok) {
      state = 'unknown';
      detail = 'Session credential status could not be read.';
    } else {
      const credential = sessionStatus.providers?.find((row) => row.providerId === providerId);
      persistence = credential?.storageScope === 'desktop_persistent'
        ? 'encrypted_desktop'
        : credential?.storageScope === 'session_only'
          ? 'session_memory'
          : sessionStatus.persistence?.enabled
            ? 'encrypted_desktop'
            : 'session_memory';
      if (!credential?.configured) {
        state = 'not_configured';
        detail = 'No credential is configured for this exact image provider.';
      } else {
        state = 'available';
        detail = 'A provider-scoped credential is present. Use the explicit credential check to validate access; no image is generated.';
      }
    }
  } else if (!provider?.configured) {
    state = 'not_configured';
    detail = 'No server-managed credential is configured for this image provider.';
    persistence = 'server_environment';
  } else if (!provider.enabled || !provider.available || (locked && !catalog.selection.executable.image)) {
    state = 'unavailable';
    detail = 'The selected image provider is configured but not currently available.';
    persistence = 'server_environment';
  } else {
    state = 'available';
    detail = 'The provider is locally available. Its connection has not been probed; use the explicit credential check to validate access.';
    persistence = 'server_environment';
  }

  const providerName = provider?.name ?? providerId;
  const modelName = model?.displayName ?? model?.id ?? modelId;
  const usage = 'Generation totals and remaining credits are not reported here. Actual pricing is confirmed by the Image Atelier before each request.';
  return basePresentation({
    providerId,
    providerName,
    modelId,
    modelName,
    source,
    credentialSource,
    credentialPersistence: persistence,
    readiness: state,
    readinessDetail: detail,
    pricing: imagePrice(model),
    usage,
  });
}
