/**
 * The Kitchen Codex — Provider Status View Model (v0.7 Phase 1E).
 *
 * Client-side, platform-neutral logic for the read-only Provider Status UI. It is
 * intentionally SEPARATE from the server (`server/ai/providerStatus.ts`) so the
 * browser bundle never imports server-only code. It consumes the existing
 * `NetworkAdapter` (never a direct `fetch`), and its view-model strips unknown
 * fields so a provider secret could never enter the client model even if a
 * backend response were malformed or malicious.
 *
 * SEMANTICS (mirror the backend, never conflated):
 *   - `configured`: a server operator secret exists for this provider.
 *   - `enabled`:    the registry descriptor permits selection (read-only here).
 *   - `available`:  the provider's cheap local availability check (no network probe).
 *   - `capabilities`: registry-owned truth — read-only, never user-editable.
 */

import type { NetworkAdapter, NetworkRequestOptions, NetworkResponse } from '../application/adapters/NetworkAdapter';
import type { SecretStorageScope } from '../application/adapters/SecretAdapter';
import type { AiCapabilities, AiCapability } from '../core/ai/types';

/** The single application-backed status path (read-only). */
export const PROVIDER_STATUS_API_PATH = '/api/providers';

/** The client-facing view of a provider (never carries a secret value). */
export interface ProviderStatusView {
  providerId: string;
  name: string;
  configured: boolean;
  enabled: boolean;
  available: boolean;
  storageScope: SecretStorageScope;
  /** ASA-02: actual credential/session protection (distinct from storageScope). */
  credentialPersistence?: CredentialPersistenceView;
  /** ASA-02: condition-specific readiness, never a raw provider error. */
  readiness?: ProviderReadinessView;
  supportsSecretWrites: boolean;
  capabilities: AiCapabilities;
}

export type CredentialPersistenceView =
  | 'server_environment'
  | 'encrypted_desktop'
  | 'session_memory'
  | 'unavailable'
  | 'unknown';

export interface ProviderReadinessView {
  state: 'ready' | 'not_configured' | 'not_connected' | 'catalog_unavailable' | 'restricted' | 'unknown';
  guidance:
    | 'none'
    | 'connect'
    | 'reconnect'
    | 'review_access'
    | 'choose_model'
    | 'fix_request'
    | 'check_service'
    | 'retry_later'
    | 'manage_usage'
    | 'cancelled';
  checkedAt?: number;
  detail?: string;
}

/** ASA-02-F1: operation-specific readiness shared with SHISO. */
export interface ProviderOperationReadinessView {
  operation: string;
  effective: {
    providerId: string;
    model: string;
    source: 'server_managed' | 'user_selected' | 'server_default';
    credentialSource: 'server_environment' | 'session_only' | 'native_plan';
  } | null;
  policy: {
    selectionMode: 'server_default' | 'server_managed';
    valid: boolean;
    conflict: boolean;
  };
  credential: {
    source: 'server_environment' | 'session_only' | 'native_plan';
    persistence: CredentialPersistenceView;
    configured: boolean;
    authorization: 'authorized' | 'configured' | 'missing' | 'expired_refreshable' | 'rejected' | 'restricted' | 'unknown';
  };
  catalog: {
    state: 'fresh' | 'stale' | 'unavailable' | 'unknown';
    modelAvailable: boolean | 'unknown';
  };
  capability: {
    ready: boolean;
    required: string[];
    missing: string[];
  };
  guidance: ProviderReadinessView['guidance'];
  failure?: {
    stage: string;
    domainCode: string;
    code: string;
    status?: number;
    retryable: boolean;
    retryAfterMs?: number;
    submitted: boolean;
    completion: string;
    guidance: ProviderReadinessView['guidance'];
    message: string;
  };
}

export interface ProviderStatusSnapshot {
  providers: ProviderStatusView[];
  readiness?: ProviderOperationReadinessView;
}

/** The raw response shape from `GET /api/providers`. */
interface ProviderStatusResponse {
  providers?: unknown;
}

/** Human-facing labels for the truthful storage scopes. */
const STORAGE_SCOPE_LABELS: Record<SecretStorageScope, string> = {
  server_environment: 'Server environment',
  secure_platform: 'Secure platform storage',
  local_plaintext: 'Local plaintext storage',
  session_only: 'Session only (server memory)',
  unavailable: 'Unavailable',
};

/** Order of capability chips to display (registry-owned truth). */
export const CAPABILITY_KEYS: AiCapability[] = [
  'reasoning',
  'structuredOutput',
  'recipeGeneration',
  'webSearch',
  'webResearch',
];

const CAPABILITY_LABELS: Record<AiCapability, string> = {
  reasoning: 'Reasoning',
  structuredOutput: 'Structured Output',
  recipeGeneration: 'Recipe Generation',
  webSearch: 'Grounded Web Search',
  webResearch: 'Autonomous Research',
};

/** Maps a machine storage-scope key to a truthful human label. Unknown -> Unavailable. */
export function storageScopeLabel(scope: SecretStorageScope): string {
  return STORAGE_SCOPE_LABELS[scope as SecretStorageScope] ?? 'Unavailable';
}

const CREDENTIAL_PERSISTENCE_LABELS: Record<CredentialPersistenceView, string> = {
  server_environment: 'Server environment',
  encrypted_desktop: 'Encrypted on this device',
  session_memory: 'This session only',
  unavailable: 'Unavailable',
  unknown: 'Unknown',
};

/** Maps the ACTUAL credential/session persistence to a truthful human label. */
export function credentialPersistenceLabel(value: CredentialPersistenceView | undefined): string {
  return value ? CREDENTIAL_PERSISTENCE_LABELS[value] ?? 'Unknown' : 'Unknown';
}

const READINESS_STATE_LABELS: Record<ProviderReadinessView['state'], string> = {
  ready: 'Ready',
  not_configured: 'Not configured',
  not_connected: 'Not connected',
  catalog_unavailable: 'Catalog unavailable',
  restricted: 'Restricted',
  unknown: 'Unknown',
};

const READINESS_GUIDANCE_LABELS: Record<ProviderReadinessView['guidance'], string> = {
  none: '',
  connect: 'Connect account',
  reconnect: 'Reconnect account',
  review_access: 'Review access',
  choose_model: 'Choose a model',
  fix_request: 'Fix the request',
  check_service: 'Check the service',
  retry_later: 'Retry later',
  manage_usage: 'Manage usage',
  cancelled: 'Cancelled',
};

export function readinessStateLabel(state: ProviderReadinessView['state']): string {
  return READINESS_STATE_LABELS[state] ?? 'Unknown';
}

export function readinessGuidanceLabel(guidance: ProviderReadinessView['guidance']): string {
  return READINESS_GUIDANCE_LABELS[guidance] ?? '';
}

const READINESS_STATES = new Set<ProviderReadinessView['state']>([  'ready',
  'not_configured',
  'not_connected',
  'catalog_unavailable',
  'restricted',
  'unknown',
]);
const READINESS_GUIDANCE = new Set<ProviderReadinessView['guidance']>([
  'none',
  'connect',
  'reconnect',
  'review_access',
  'choose_model',
  'fix_request',
  'check_service',
  'retry_later',
  'manage_usage',
  'cancelled',
]);
const CREDENTIAL_PERSISTENCE = new Set<CredentialPersistenceView>([
  'server_environment',
  'encrypted_desktop',
  'session_memory',
  'unavailable',
  'unknown',
]);

export function normalizeProviderReadiness(raw: unknown): ProviderReadinessView | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const row = raw as Record<string, unknown>;
  const state = row['state'];
  const guidance = row['guidance'];
  if (typeof state !== 'string' || !READINESS_STATES.has(state as ProviderReadinessView['state'])) return undefined;
  if (typeof guidance !== 'string' || !READINESS_GUIDANCE.has(guidance as ProviderReadinessView['guidance'])) return undefined;
  const checkedAt = typeof row['checkedAt'] === 'number' && Number.isFinite(row['checkedAt']) ? row['checkedAt'] : undefined;
  const detail = typeof row['detail'] === 'string' ? row['detail'].slice(0, 300) : undefined;
  return {
    state: state as ProviderReadinessView['state'],
    guidance: guidance as ProviderReadinessView['guidance'],
    ...(checkedAt !== undefined ? { checkedAt } : {}),
    ...(detail ? { detail } : {}),
  };
}

/** Maps a machine capability key to a human label. Unknown keys render as the raw key. */
export function capabilityLabel(key: AiCapability): string {
  return (CAPABILITY_LABELS as Record<string, string>)[key as string] ?? String(key);
}

function isBoolean(v: unknown): v is boolean {
  return typeof v === 'boolean';
}

/** Validates + normalizes a single provider row, keeping ONLY allowlisted fields. */
export function normalizeCredentialPersistence(raw: unknown): CredentialPersistenceView | undefined {
  return typeof raw === 'string' && CREDENTIAL_PERSISTENCE.has(raw as CredentialPersistenceView)
    ? (raw as CredentialPersistenceView)
    : undefined;
}

function normalizeRow(raw: unknown): ProviderStatusView | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const row = raw as Record<string, unknown>;
  if (typeof row['providerId'] !== 'string' || typeof row['name'] !== 'string') return null;
  const storageScope = row['storageScope'] as SecretStorageScope;
  if (!STORAGE_SCOPE_LABELS[storageScope]) return null;
  if (
    !isBoolean(row['configured']) ||
    !isBoolean(row['enabled']) ||
    !isBoolean(row['available']) ||
    !isBoolean(row['supportsSecretWrites'])
  ) {
    return null;
  }
  const capsRaw = row['capabilities'];
  const capabilities: AiCapabilities = {
    reasoning: false,
    structuredOutput: false,
    recipeGeneration: false,
    webSearch: false,
  };
  if (typeof capsRaw === 'object' && capsRaw !== null) {
    const caps = capsRaw as Record<string, unknown>;
    capabilities.reasoning = caps['reasoning'] === true;
    capabilities.structuredOutput = caps['structuredOutput'] === true;
    capabilities.recipeGeneration = caps['recipeGeneration'] === true;
    capabilities.webSearch = caps['webSearch'] === true;
    if (caps['webResearch'] === true) capabilities.webResearch = true;
  }
  // Copy ONLY the allowlisted fields; no other key (e.g. any secret-shaped field)
  // can survive into the client view-model.
  const credentialPersistenceRaw = row['credentialPersistence'];
  const credentialPersistence = normalizeCredentialPersistence(credentialPersistenceRaw);
  const readiness = normalizeProviderReadiness(row['readiness']);
  return {
    providerId: row['providerId'],
    name: row['name'],
    configured: row['configured'],
    enabled: row['enabled'],
    available: row['available'],
    storageScope,
    ...(credentialPersistence ? { credentialPersistence } : {}),
    ...(readiness ? { readiness } : {}),
    supportsSecretWrites: row['supportsSecretWrites'],
    capabilities,
  };
}

/** Validates the whole `/api/providers` payload and returns normalized rows. */
export function normalizeProviderStatus(payload: unknown): ProviderStatusView[] {
  if (typeof payload !== 'object' || payload === null) {
    throw new Error('Provider status response was not an object.');
  }
  const providers = (payload as ProviderStatusResponse).providers;
  if (!Array.isArray(providers)) {
    throw new Error('Provider status response did not include a providers array.');
  }
  const rows: ProviderStatusView[] = [];
  for (const item of providers) {
    const row = normalizeRow(item);
    if (row) rows.push(row);
  }
  if (rows.length === 0) {
    throw new Error('Provider status response contained no valid providers.');
  }
  return rows;
}

const CREDENTIAL_AUTHORIZATIONS = new Set<ProviderOperationReadinessView['credential']['authorization']>([
  'authorized', 'configured', 'missing', 'expired_refreshable', 'rejected', 'restricted', 'unknown',
]);

function normalizeStringArray(raw: unknown, max = 16): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const value of raw.slice(0, max)) {
    if (typeof value === 'string' && value.length > 0 && value.length <= 80) out.push(value);
  }
  return out;
}

/** Normalizes only allowlisted operation-readiness fields. */
export function normalizeOperationReadiness(raw: unknown): ProviderOperationReadinessView | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const row = raw as Record<string, unknown>;
  if (typeof row['operation'] !== 'string' || row['operation'].length > 80) return undefined;
  const policyRaw = row['policy'];
  if (typeof policyRaw !== 'object' || policyRaw === null) return undefined;
  const policy = policyRaw as Record<string, unknown>;
  if (policy['selectionMode'] !== 'server_default' && policy['selectionMode'] !== 'server_managed') return undefined;
  if (!isBoolean(policy['valid']) || !isBoolean(policy['conflict'])) return undefined;
  const credentialRaw = row['credential'];
  if (typeof credentialRaw !== 'object' || credentialRaw === null) return undefined;
  const credential = credentialRaw as Record<string, unknown>;
  const source = credential['source'];
  if (source !== 'server_environment' && source !== 'session_only' && source !== 'native_plan') return undefined;
  const persistence = normalizeCredentialPersistence(credential['persistence']);
  if (!persistence) return undefined;
  const authorization = credential['authorization'];
  if (typeof authorization !== 'string' || !CREDENTIAL_AUTHORIZATIONS.has(authorization as ProviderOperationReadinessView['credential']['authorization'])) return undefined;
  if (!isBoolean(credential['configured'])) return undefined;
  const catalogRaw = row['catalog'];
  if (typeof catalogRaw !== 'object' || catalogRaw === null) return undefined;
  const catalog = catalogRaw as Record<string, unknown>;
  if (!['fresh', 'stale', 'unavailable', 'unknown'].includes(String(catalog['state']))) return undefined;
  const modelAvailable = catalog['modelAvailable'];
  if (modelAvailable !== true && modelAvailable !== false && modelAvailable !== 'unknown') return undefined;
  const capabilityRaw = row['capability'];
  if (typeof capabilityRaw !== 'object' || capabilityRaw === null) return undefined;
  const capability = capabilityRaw as Record<string, unknown>;
  if (!isBoolean(capability['ready'])) return undefined;
  const guidance = row['guidance'];
  if (typeof guidance !== 'string' || !READINESS_GUIDANCE.has(guidance as ProviderReadinessView['guidance'])) return undefined;
  const effectiveRaw = row['effective'];
  let effective: ProviderOperationReadinessView['effective'] = null;
  if (typeof effectiveRaw === 'object' && effectiveRaw !== null) {
    const value = effectiveRaw as Record<string, unknown>;
    const effectiveSource = value['source'];
    const effectiveCredential = value['credentialSource'];
    if (
      typeof value['providerId'] === 'string' &&
      typeof value['model'] === 'string' &&
      (effectiveSource === 'server_managed' || effectiveSource === 'user_selected' || effectiveSource === 'server_default') &&
      (effectiveCredential === 'server_environment' || effectiveCredential === 'session_only' || effectiveCredential === 'native_plan')
    ) {
      effective = {
        providerId: value['providerId'],
        model: value['model'],
        source: effectiveSource,
        credentialSource: effectiveCredential,
      };
    }
  }
  const failureRaw = row['failure'];
  let failure: ProviderOperationReadinessView['failure'];
  if (typeof failureRaw === 'object' && failureRaw !== null) {
    const value = failureRaw as Record<string, unknown>;
    const failureGuidance = value['guidance'];
    if (
      typeof value['stage'] === 'string' &&
      typeof value['domainCode'] === 'string' &&
      typeof value['code'] === 'string' &&
      isBoolean(value['retryable']) &&
      isBoolean(value['submitted']) &&
      typeof value['completion'] === 'string' &&
      typeof value['message'] === 'string' &&
      typeof failureGuidance === 'string' &&
      READINESS_GUIDANCE.has(failureGuidance as ProviderReadinessView['guidance'])
    ) {
      failure = {
        stage: value['stage'],
        domainCode: value['domainCode'],
        code: value['code'],
        ...(typeof value['status'] === 'number' ? { status: value['status'] } : {}),
        retryable: value['retryable'],
        ...(typeof value['retryAfterMs'] === 'number' ? { retryAfterMs: value['retryAfterMs'] } : {}),
        submitted: value['submitted'],
        completion: value['completion'],
        guidance: failureGuidance as ProviderReadinessView['guidance'],
        message: value['message'].slice(0, 400),
      };
    }
  }
  return {
    operation: row['operation'],
    effective,
    policy: {
      selectionMode: policy['selectionMode'] as 'server_default' | 'server_managed',
      valid: policy['valid'],
      conflict: policy['conflict'],
    },
    credential: {
      source,
      persistence,
      configured: credential['configured'],
      authorization: authorization as ProviderOperationReadinessView['credential']['authorization'],
    },
    catalog: {
      state: catalog['state'] as ProviderOperationReadinessView['catalog']['state'],
      modelAvailable: modelAvailable as boolean | 'unknown',
    },
    capability: {
      ready: capability['ready'],
      required: normalizeStringArray(capability['required']),
      missing: normalizeStringArray(capability['missing']),
    },
    guidance: guidance as ProviderReadinessView['guidance'],
    ...(failure ? { failure } : {}),
  };
}

/**
 * Fetches provider status AND the authoritative operation-readiness result in
 * one request. The UI must consume this rather than re-deriving assignment.
 */
export async function fetchProviderStatusSnapshot(
  network: NetworkAdapter,
  operation = 'shisoConversation',
  options?: NetworkRequestOptions,
): Promise<ProviderStatusSnapshot> {
  const path = `${PROVIDER_STATUS_API_PATH}?operation=${encodeURIComponent(operation)}`;
  const res: NetworkResponse<ProviderStatusResponse> = await network.get<ProviderStatusResponse>(path, options);
  if (!res.ok) {
    throw new Error(`Provider status request failed (HTTP ${res.status}).`);
  }
  if (res.data === undefined) {
    throw new Error('Provider status request returned no data.');
  }
  const providers = normalizeProviderStatus(res.data);
  const readiness = normalizeOperationReadiness((res.data as Record<string, unknown>)['readiness']);
  return { providers, ...(readiness ? { readiness } : {}) };
}

/**
 * Fetches provider status through the application `NetworkAdapter` (no direct
 * fetch, no arbitrary URL). Throws on a non-2xx response or malformed payload so
 * the UI can render a bounded "provider status unavailable" state instead of
 * fabricating provider states.
 */
export async function fetchProviderStatus(network: NetworkAdapter): Promise<ProviderStatusView[]> {
  const res: NetworkResponse<ProviderStatusResponse> = await network.get<ProviderStatusResponse>(
    PROVIDER_STATUS_API_PATH
  );
  if (!res.ok) {
    throw new Error(`Provider status request failed (HTTP ${res.status}).`);
  }
  if (res.data === undefined) {
    throw new Error('Provider status request returned no data.');
  }
  return normalizeProviderStatus(res.data);
}

/**
 * A minimal monotonic request sequence guard that makes rapid concurrent Refresh
 * requests deterministic: the NEWEST request wins, and any result belonging to a
 * superseded request (success OR failure) is ignored. No AbortController, no
 * dependency — a tiny counter is enough.
 */
export function createRequestSequencer(): {
  /** Begins a new request and returns its sequence id (latest id wins). */
  begin(): number;
  /** True only when `id` is the most recently begun request (no stale commit). */
  isCurrent(id: number): boolean;
} {
  let current = 0;
  return {
    begin(): number {
      current += 1;
      return current;
    },
    isCurrent(id: number): boolean {
      return id === current;
    },
  };
}
