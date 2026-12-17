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
    default: return 'Not available';
  }
}

function credentialLabel(source: string | undefined): string {
  switch (source) {
    case 'native_plan': return 'ChatGPT subscription';
    case 'session_only': return 'Your API key';
    case 'server_environment': return 'Server API key';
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
    providerName: input.providerName || 'No provider available',
    modelId: input.modelId,
    modelName: input.modelName || (input.modelId ? input.modelId : 'No model selected'),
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
      modelName: 'Checking…',
      readiness: 'loading',
      readinessDetail: 'Checking your current assignment.',
      usage: 'Usage totals are not reported in AI Studio.',
    });
  }
  if (loadState === 'error' || !catalog || !readiness) {
    return basePresentation({
      readiness: 'unknown',
      readinessDetail: "We couldn't verify this assignment. Nothing else will be used in its place.",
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
  let detail = 'Assignment status is not confirmed yet.';
  if (readiness.catalog.state === 'unavailable') {
    state = 'unavailable';
    detail = "Provider status is unavailable right now, so readiness can't be confirmed.";
  } else if (
    (readiness.policy.selectionMode === 'server_managed' && !readiness.policy.valid) ||
    readiness.failure?.domainCode === 'POLICY_CONFLICT' ||
    readiness.failure?.domainCode === 'TEMPORARY_UNAVAILABLE'
  ) {
    state = 'unavailable';
    detail = "This assignment can't be used right now. Nothing else will be used in its place.";
  } else if (
    savedSelection.mode === 'server_default' &&
    !readiness.effective &&
    catalog.textProviders.some((row) =>
      row.providerId === 'chatgpt-plan' &&
      row.configured === true &&
      row.available === true
    )
  ) {
    state = 'not_configured';
    detail = 'No server default provider is configured. ChatGPT plan is connected but not selected; choose it as Default Text AI to use it for supported SHISO and nutrition requests.';
  } else if (readiness.credential.authorization === 'missing') {
    state = credentialSource === 'native_plan' ? 'disconnected' : 'not_configured';
    detail = credentialSource === 'native_plan'
      ? "ChatGPT isn't connected. No other provider will be used in its place."
      : 'No API key is configured for this selection.';
  } else if (modelUnavailable || readiness.catalog.modelAvailable === false) {
    state = 'model_unavailable';
    detail = "This model isn't available in the current catalog. Nothing else will be used in its place.";
  } else if (
    readiness.credential.authorization === 'rejected' ||
    readiness.credential.authorization === 'restricted'
  ) {
    state = 'unavailable';
    detail = "This credential isn't authorized for the selected model.";
  } else if (readiness.failure?.domainCode === 'MODEL_UNSUPPORTED') {
    state = 'model_unavailable';
    detail = "This model can't handle the current SHISO request. Nothing else will be used in its place.";
  } else if (readiness.catalog.state === 'stale') {
    state = 'unknown';
    detail = 'The model catalog is out of date. Refresh before relying on this assignment.';
  } else if (readiness.capability.ready && readiness.effective) {
    if (
      credentialSource === 'native_plan' &&
      readiness.credential.authorization === 'authorized' &&
      readiness.catalog.modelAvailable === true
    ) {
      state = 'ready';
      detail = 'Connected and authorized for SHISO conversation. Selected as Default Text AI; supported nutrition analysis uses the validated native nutrition adapter.';
    } else if (readiness.credential.configured) {
      state = 'available';
      detail = 'Configured here. The remote connection has not been tested yet.';
    } else {
      state = 'unknown';
      detail = 'Credential status has not been confirmed.';
    }
  }

  const providerName = provider?.name ?? providerId;
  const modelName = model?.displayName ?? model?.id ?? modelId;
  const usage = credentialSource === 'native_plan'
    ? 'Remaining plan usage is not reported. Manage usage is available in the ChatGPT connection controls.'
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
      modelName: 'Checking…',
      readiness: 'loading',
      readinessDetail: 'Checking your current assignment.',
      usage: 'Generation totals are not reported by this provider catalog.',
    });
  }
  if (loadState === 'error' || !catalog) {
    return basePresentation({
      readiness: 'unknown',
      readinessDetail: "We couldn't verify this assignment. Nothing else will be used in its place.",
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
  let detail = 'Image assignment status is not confirmed yet.';
  let persistence: string | undefined;
  if (locked && !catalog.selection.image.valid) {
    state = 'unavailable';
    detail = 'This server-managed image assignment is invalid. Nothing else will be used in its place.';
  } else if (modelUnavailable) {
    state = 'model_unavailable';
    detail = "This image provider or model isn't in the current catalog. Nothing else will be used in its place.";
  } else if (credentialSource === 'session_only') {
    if (
      catalog.sessionByokSupported !== true ||
      provider?.sessionKeySupported !== true ||
      (sessionStatus && !sessionStatus.ok && sessionStatus.status === 503)
    ) {
      state = 'unavailable';
      detail = "Personal API keys aren't available in this deployment.";
    } else if (!sessionStatus) {
      state = 'unknown';
      detail = "API key status hasn't been checked yet.";
    } else if (!sessionStatus.ok) {
      state = 'unknown';
      detail = 'API key status could not be read.';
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
        detail = 'No API key is configured for this provider.';
      } else {
        state = 'available';
        detail = 'API key configured; not yet verified remotely.';
      }
    }
  } else if (!provider?.configured) {
    state = 'not_configured';
    detail = 'No server API key is configured for this image provider.';
    persistence = 'server_environment';
  } else if (!provider.enabled || !provider.available || (locked && !catalog.selection.executable.image)) {
    state = 'unavailable';
    detail = 'This image provider is configured but currently unavailable.';
    persistence = 'server_environment';
  } else {
    state = 'available';
    detail = 'Available on this server; not yet verified remotely.';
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
