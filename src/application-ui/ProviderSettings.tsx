/**
 * The Kitchen Codex — Provider Status / AI Settings UI (v0.7 Phase 1E + BYOK-4).
 *
 * Two surfaces:
 *   1. READ-ONLY provider status + model catalog (server operator truth), and
 *   2. INTERACTIVE non-secret client preferences:
 *        - per-surface (text / image) provider + model selection, persisted as
 *          NON-SECRET preferences and honored server-side per-request via
 *          `x-kitchen-ai-text-selection` / `x-kitchen-ai-image-selection`,
 *        - a REAL bounded "Test Connection" probe (server-side, rate-limited,
 *          never exposes API keys or raw provider errors).
 *
 * TRUTH / SECURITY MODEL:
 *   - No API key, token, masked key, or partial secret is ever rendered, stored,
 *     or transported by this UI. Selection preferences store provider/model IDs
 *     only (readable, non-secret).
 *   - No key-entry / Reveal / Copy / Edit / Delete secret controls exist.
 *   - A server-managed pin (catalog `selection.userSelectionAllowed == false`)
 *     locks the surface: the UI renders the selection read-only (fail-closed),
 *     and saved user preferences become inert server-side.
 *   - Selection IDs are validated against the CURRENT catalog for DISPLAY only;
 *     a stale/invalid selection is PRESERVED and fails closed (never silently
 *     rewritten to `server_default`, never another paid provider). Hydration is
 *     owned by the central application bootstrap (App.tsx), not this panel.
 *   - No model/capability data is fabricated: a failed status OR catalog fetch
 *     renders a bounded "unavailable" state (fail-closed / no fabrication).
 */

import React, { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { NetworkAdapter } from '../application/adapters/NetworkAdapter';
import type { SettingsAdapter } from '../application/adapters/SettingsAdapter';
import type { AiCapabilities } from '../core/ai/types';
import {
  CAPABILITY_KEYS,
  capabilityLabel,
  createRequestSequencer,
  credentialPersistenceLabel,
  fetchProviderStatus,
  readinessStateLabel,
  storageScopeLabel,
  type ProviderStatusView,
} from './providerStatus';
import {
  fetchProviderCatalog,
  openRouterModelVerifyPath,
  openRouterModelVerifyRecipePath,
  type ProviderCatalogImageProviderView,
  type ProviderCatalogTextProviderView,
  type ProviderCatalogView,
  type ProviderSelectionView,
} from './providerCatalog';
import {
  getCachedAiSelections,
  hydrateAiSelections,
  isSelectionValidAgainstCatalog,
  resetAiSelectionWithOutcome,
  saveAiSelectionWithOutcome,
  type SavedCredentialSource,
  type SavedCostClass,
  type SavedSelection,
  type SavedSelectionMode,
  type SavedAiSelections,
} from '../application/aiSelection';
import { SessionKeyPanel, type SessionKeyProviderOption } from './SessionKeyPanel';
import { ModelPicker } from './ModelPicker';
import { STRICT_JSON_SCHEMA_PROFILE, type OpenRouterProfile } from '../core/ai/openRouterProfile';
import type { ModelVerificationView, SurfaceModelOption } from './modelPicker';
import {
  isProbeFailureClassification,
  probeFailureMessage,
  PROBE_FAILURE_FALLBACK_MESSAGE,
} from './modelPicker';

/** The app-scoped server endpoint for a bounded provider connection test. */
export const PROVIDER_TEST_CONNECTION_API_PATH = '/api/providers/test-connection';

/** Per-provider connection test result view-model (bounded, secret-free). */
interface ConnectionTestView {
  state: 'idle' | 'testing' | 'success' | 'failure';
  latencyMs?: number;
  model?: string;
  code?: string;
  message?: string;
  diagnostic?: { stage: string; httpStatus?: number; providerCode?: string };
}

/** A surface selection draft held by the selection UI before Apply. */
export interface ProviderSelectionDraft {
  mode: SavedSelectionMode;
  providerId?: string;
  modelId?: string;
  /** BYOK-5E: non-secret credential-source preference (text surface). */
  credentialSource?: SavedCredentialSource;
  /** v0.8.0: non-secret acknowledged cost class (FREE -> PAID protection). */
  selectedCostClass?: SavedCostClass;
}

/** Label for the server's connection-test surface kind (truthful, non-secret). */
function connectionTestKindLabel(kind: ProviderCatalogTextProviderView['connectionTest']): string {
  switch (kind) {
    case 'network_probe':
      return 'Network probe';
    case 'credential_check':
      return 'Credential check';
    default:
      return 'Unavailable';
  }
}

/**
 * Truthful success copy for a connection test. An IMAGE credential check does
 * NOT prove a generation connection, so it is labeled "Credential check passed"
 * (never "Connected · model"). A TEXT network probe is a real connection.
 */
export function connectionTestSuccessLabel(
  kind: ProviderCatalogTextProviderView['connectionTest'],
  model?: string
): string {
  if (kind === 'credential_check') return 'Credential check passed';
  return model ? `Connected · ${model}` : 'Connected';
}

/**
 * The upper "Server Environment Connection Tests" ALWAYS probe the operator/
 * environment credential source. Session-only credentials are validated
 * separately in the Session API Keys panel. This pure builder is exported so the
 * credential-source contract is directly testable (and can never silently drift
 * to `session_only`). No secret is ever included.
 */
export function buildServerEnvironmentTestBody(
  providerId: string,
  kind: 'text' | 'image',
  modelId?: string
): { providerId: string; kind: 'text' | 'image'; modelId?: string; credentialSource: 'server_environment' } {
  return {
    providerId,
    kind,
    ...(modelId ? { modelId } : {}),
    credentialSource: 'server_environment',
  };
}

/**
 * A truthful, NON-SECRET label for the USER's active runtime selection (their
 * browser preference), distinct from the server/operator catalog truth. Never
 * contains a key, version, expiry token, or any secret material.
 */
export function activeSelectionLabel(
  selection: SavedSelection,
  providers: { providerId: string; name: string }[] = []
): string {
  if (selection.mode !== 'user_selected' || !selection.providerId) return 'Server default';
  const name =
    providers.find((p) => p.providerId === selection.providerId)?.name ?? selection.providerId;
  const model = selection.modelId ? ` / ${selection.modelId}` : '';
  const source =
    selection.credentialSource === 'session_only'
      ? ' / Session only'
      : selection.credentialSource === 'native_plan'
      ? ' / ChatGPT plan'
      : selection.credentialSource === 'server_environment'
      ? ' / Server environment'
      : '';
  return `${name}${model}${source}`;
}

/**
 * Friendly, non-secret display names for the primary (user-facing) AI settings
 * cards. Exact internal ids remain available in Advanced / Server Diagnostics.
 * Unknown ids fall back to the raw id (never invented).
 */
const PROVIDER_DISPLAY_NAMES: Record<string, string> = {
  gemini: 'Google Gemini',
  openrouter: 'OpenRouter',
  deepseek: 'DeepSeek',
  openai: 'OpenAI',
  'gemini-image': 'Google Gemini Image',
  'openrouter-image': 'OpenRouter Image',
  'openai-image': 'OpenAI Image',
  'chatgpt-plan': 'ChatGPT plan',
};

const MODEL_DISPLAY_NAMES: Record<string, string> = {
  'openai/gpt-4o-mini': 'GPT-4o Mini',
  'gemini-3.7-flash': 'Gemini 3.7 Flash',
  'gemini-3.1-flash-lite': 'Gemini 3.1 Flash Lite',
  'gemini-flash-latest': 'Gemini Flash Latest',
  'gemini-nano-banana-2.1': 'Nano Banana 2.1',
  'gemini-3.1-flash-image': 'Nano Banana 2',
  'gemini-3.1-flash-lite-image': 'Nano Banana 2 Lite',
  'gemini-3-pro-image': 'Nano Banana Pro',
  'google/gemini-2.5-flash-image': 'Gemini 2.5 Flash Image',
  'gemini-2.5-flash-image': 'Gemini 2.5 Flash Image',
  'bytedance-seed/seedream-4.5': 'Seedream 4.5',
  'deepseek-v4-flash': 'DeepSeek V4 Flash',
  'deepseek-v4-pro': 'DeepSeek V4 Pro',
  'gpt-6.2-sol': 'GPT-6.2 Sol',
  'gpt-6.2-terra': 'GPT-6.2 Terra',
  'gpt-6.1-terra': 'GPT-6.1 Terra',
  'gpt-6-luna': 'GPT-6 Luna',
  'gpt-image-2.6-flare': 'GPT Image 2.6 Flare',
  'gpt-image-2.6-sunburst': 'GPT Image 2.6 Sunburst',
};

export function friendlyProviderName(providerId: string | undefined, catalogName?: string): string {
  if (!providerId) return '';
  return catalogName || PROVIDER_DISPLAY_NAMES[providerId] || providerId;
}

export function friendlyModelName(modelId: string | undefined): string {
  if (!modelId) return '';
  return MODEL_DISPLAY_NAMES[modelId] || modelId;
}

/** Friendly user-facing label for WHOSE credential is active. */
export function credentialUsageLabel(source: SavedCredentialSource | undefined): string {
  if (source === 'native_plan') return 'Using ChatGPT plan';
  return source === 'session_only' ? 'Using your own API key' : 'Using server API key';
}

/** Friendly option label for the credential control. */
export function credentialSourceControlLabel(source: SavedCredentialSource | undefined): string {
  return source === 'session_only' ? 'Use my API key' : 'Server API key';
}

/** Concise explanation for the session-key option. */
export const SESSION_KEY_EXPLANATION =
  'API keys are never saved to your browser or vault. Storage is shown below.';

/** Truthful, friendly primary status for a surface card (never secret). */
export function surfaceStatusLabel(
  selection: SavedSelection,
  sessionConfigured: boolean
): string {
  if (selection.mode !== 'user_selected' || !selection.providerId) return 'Server default';
  if (selection.credentialSource === 'native_plan') return 'ChatGPT plan selected';
  if (selection.credentialSource === 'session_only') {
    return sessionConfigured ? 'API key configured' : 'Key required';
  }
  return 'Using server API key';
}

/**
 * Compact-panel status binding: a session "configured" signal is accepted ONLY
 * when it belongs to the EXACT provider currently selected in the card. A late
 * response from a previously selected provider can never be shown as the new
 * provider's status.
 */
export function resolveSessionConfigured(
  status: { providerId: string; configured: boolean } | null,
  providerId: string | undefined
): boolean {
  if (!providerId || !status) return false;
  return status.providerId === providerId ? status.configured : false;
}

/**
 * Truthful Apply/Reset confirmation for ONE operation. `persistenceFailed` is
 * the outcome of THAT operation's own SettingsAdapter write (never shared state),
 * so overlapping operations cannot misattribute a failure. If the write failed,
 * the selection is still active in memory for this session, so the copy must not
 * claim it was saved to the browser.
 */
export function selectionPersistenceNotice(base: string, persistenceFailed: boolean): string {
  return persistenceFailed
    ? `${base} (active this session; could not be saved to this browser)`
    : base;
}

/** Maps a saved selection to the fully-explicit editable draft shape. */
function selectionToDraft(selection: SavedSelection): ProviderSelectionDraft {
  return {
    mode: selection.mode,
    providerId: selection.providerId,
    modelId: selection.modelId,
    credentialSource: selection.credentialSource,
    selectedCostClass: selection.selectedCostClass,
  };
}

type SelectionDrafts = { text: ProviderSelectionDraft; image: ProviderSelectionDraft };

/**
 * Pure Apply transition: synchronize ONLY the target surface's draft to the
 * actually-applied selection. The other surface is never touched.
 */
export function applyDraftSync(
  drafts: SelectionDrafts,
  kind: 'text' | 'image',
  applied: SavedSelection
): SelectionDrafts {
  return { ...drafts, [kind]: selectionToDraft(applied) };
}

/**
 * Pure Reset transition: reset ONLY the target surface's draft to
 * server_default. The other surface is never touched.
 */
export function resetDraftSync(drafts: SelectionDrafts, kind: 'text' | 'image'): SelectionDrafts {
  return { ...drafts, [kind]: selectionToDraft({ mode: 'server_default' }) };
}

/**
 * The selection-control state slice owned by `ProviderSelectionPanel`. This is a
 * pure reducer so the panel's Apply/Reset interaction is directly testable
 * without a DOM harness. The persistence outcome travels IN the action payload,
 * so it is ALWAYS operation-local (never inferred from shared module state).
 */
export interface ProviderSelectionControlState {
  saved: SavedAiSelections;
  drafts: SelectionDrafts;
  notices: { text?: string; image?: string };
  /**
   * Per-surface id of the MOST RECENTLY STARTED Apply/Reset operation. A
   * completion may mutate this surface's state ONLY when its captured id still
   * equals this value; older same-surface completions are discarded. The two
   * surfaces are INDEPENDENT (a new Image op never invalidates an in-flight Text
   * op, and vice versa).
   */
  opIds: { text: number; image: number };
}

export type ProviderSelectionControlAction =
  | { type: 'hydrated'; selections: SavedAiSelections }
  | { type: 'draftChanged'; kind: 'text' | 'image'; patch: Partial<ProviderSelectionDraft> }
  | { type: 'operationStarted'; kind: 'text' | 'image'; opId: number }
  | {
      type: 'applied';
      kind: 'text' | 'image';
      opId: number;
      selections: SavedAiSelections;
      persistenceFailed: boolean;
    }
  | {
      type: 'reset';
      kind: 'text' | 'image';
      opId: number;
      selections: SavedAiSelections;
      persistenceFailed: boolean;
    };

export function providerSelectionReducer(
  state: ProviderSelectionControlState,
  action: ProviderSelectionControlAction
): ProviderSelectionControlState {
  switch (action.type) {
    case 'hydrated':
      return {
        // Hydration is a full sync from the authoritative cache; it preserves the
        // monotonic per-surface operation ids so an in-flight operation is never
        // silently re-adopted by a late hydration.
        ...state,
        saved: action.selections,
        drafts: {
          text: selectionToDraft(action.selections.textAi),
          image: selectionToDraft(action.selections.imageAi),
        },
        // A fresh hydration never resurrects a stale confirmation.
        notices: {},
      };
    case 'draftChanged':
      return {
        ...state,
        drafts: { ...state.drafts, [action.kind]: { ...state.drafts[action.kind], ...action.patch } },
        // Any edit invalidates this surface's previous confirmation.
        notices: { ...state.notices, [action.kind]: undefined },
      };
    case 'operationStarted':
      return {
        ...state,
        opIds: { ...state.opIds, [action.kind]: action.opId },
      };
    case 'applied': {
      // SAME-SURFACE STALE-COMPLETION GUARD: ignore an older operation's result.
      if (action.opId !== state.opIds[action.kind]) return state;
      const key = action.kind === 'text' ? 'textAi' : 'imageAi';
      const applied = action.selections[key];
      return {
        ...state,
        // Merge ONLY the target surface — the opposite surface is never altered.
        saved: { ...state.saved, [key]: applied },
        drafts: applyDraftSync(state.drafts, action.kind, applied),
        notices: {
          ...state.notices,
          [action.kind]: selectionPersistenceNotice(
            applied.mode === 'user_selected' ? 'Selection applied' : 'Reset to server default',
            action.persistenceFailed
          ),
        },
      };
    }
    case 'reset': {
      // SAME-SURFACE STALE-COMPLETION GUARD: ignore an older operation's result.
      if (action.opId !== state.opIds[action.kind]) return state;
      const key = action.kind === 'text' ? 'textAi' : 'imageAi';
      return {
        ...state,
        // Merge ONLY the target surface — the opposite surface is never altered.
        saved: { ...state.saved, [key]: { mode: 'server_default' } },
        drafts: resetDraftSync(state.drafts, action.kind),
        notices: {
          ...state.notices,
          [action.kind]: selectionPersistenceNotice(
            'Reset to server default',
            action.persistenceFailed
          ),
        },
      };
    }
  }
}

/** The initial selection-control state from the current cached selections. */
export function initialProviderSelectionControlState(): ProviderSelectionControlState {
  const cached = getCachedAiSelections();
  return {
    saved: cached,
    drafts: {
      text: selectionToDraft(cached.textAi),
      image: selectionToDraft(cached.imageAi),
    },
    notices: {},
    opIds: { text: 0, image: 0 },
  };
}

/**
 * BYOK-5E: true when a TEXT credential-source transition (or a reset to
 * server_default, represented by `undefined`) must clear any typed session key.
 * Only `session_only` keeps the session-key panel's typed state.
 */
export function shouldClearSessionKeyOnCredentialSource(
  source: SavedCredentialSource | undefined
): boolean {
  return source !== 'session_only';
}

/**
 * Fail-closed copy for an unavailable provider catalog. It must NOT promise a
 * server-default execution when an explicit saved user selection may still be
 * active/fail-closed.
 */
export const PROVIDER_CATALOG_UNAVAILABLE_COPY =
  'The provider catalog is unavailable, so this view cannot show provider truth. Your saved provider selection still applies and fails closed if it is stale — AI requests are never silently routed to a different paid provider.';

/** Renders a single provider card (pure presentational piece, no hooks). */
function ProviderCard({ status }: { status: ProviderStatusView }) {
  const configured = status.configured ? 'Configured' : 'Not configured';
  const enabled = status.enabled ? 'Enabled' : 'Disabled';
  const available = status.available ? 'Available' : 'Unavailable';
  const supportedCapabilities = CAPABILITY_KEYS.filter((k) => status.capabilities[k] === true);

  return (
    <article
      data-provider-id={status.providerId}
      className="space-y-3 rounded-xl border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-surface,#141414)] p-4"
    >
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-[var(--text-primary,#F3F4F6)]">{status.name}</h3>
        {/* Optional providers that are simply unconfigured are normal, not errors. */}
        <span className="text-[12px] font-medium text-[var(--text-secondary,#9CA3AF)]">{status.providerId}</span>
      </div>

      <div className="flex flex-wrap gap-1.5">
        <span
          className={`px-2 py-0.5 rounded-md text-[12px] font-semibold border ${
            status.configured
              ? 'bg-[var(--bg-elevated,#1E1E1E)] text-[var(--text-primary,#F3F4F6)] border-[var(--border-subtle,rgba(255,255,255,0.08))]'
              : 'bg-[var(--bg-elevated,#1E1E1E)] text-[var(--text-secondary,#9CA3AF)] border-[var(--border-subtle,rgba(255,255,255,0.08))]'
          }`}
        >
          {configured}
        </span>
        <span
          className={`px-2 py-0.5 rounded-md text-[12px] font-semibold border ${
            status.enabled
              ? 'bg-[var(--accent-subtle,rgba(245,158,11,0.12))] text-[var(--text-primary,#F3F4F6)] border-[var(--border-subtle,rgba(255,255,255,0.08))]'
              : 'bg-[var(--bg-elevated,#1E1E1E)] text-[var(--text-secondary,#9CA3AF)] border-[var(--border-subtle,rgba(255,255,255,0.08))]'
          }`}
        >
          {enabled}
        </span>
        <span
          className={`px-2 py-0.5 rounded-md text-[12px] font-semibold border ${
            status.available
              ? 'bg-[var(--accent-subtle,rgba(245,158,11,0.12))] text-[var(--text-primary,#F3F4F6)] border-[var(--border-subtle,rgba(255,255,255,0.08))]'
              : 'bg-[var(--bg-elevated,#1E1E1E)] text-[var(--text-secondary,#9CA3AF)] border-[var(--border-subtle,rgba(255,255,255,0.08))]'
          }`}
        >
          {available}
        </span>
      </div>

      <div className="text-[12px] text-[var(--text-secondary,#9CA3AF)] space-y-1">
        <div>
          Secret source:{' '}
          <span className="text-[var(--text-secondary,#9CA3AF)]">{storageScopeLabel(status.storageScope)}</span>
        </div>
        {status.credentialPersistence ? (
          <div>
            Credential protection:{' '}
            <span className="text-[var(--text-secondary,#9CA3AF)]">
              {credentialPersistenceLabel(status.credentialPersistence)}
            </span>
          </div>
        ) : null}
        {status.readiness ? (
          <div>
            Readiness:{' '}
            <span className="text-[var(--text-secondary,#9CA3AF)]">
              {readinessStateLabel(status.readiness.state)}
              {status.readiness.detail ? ` — ${status.readiness.detail}` : ''}
            </span>
          </div>
        ) : null}
        <div>
          Managed by: <span className="text-[var(--text-secondary,#9CA3AF)]">server operator</span>
        </div>
        <div>
          Secret writes: <span className="text-[var(--text-secondary,#9CA3AF)]">{status.supportsSecretWrites ? 'Supported' : 'Not supported'}</span>
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="text-[12px] uppercase tracking-wide text-[var(--text-secondary,#9CA3AF)] font-semibold">Capabilities</div>
        {supportedCapabilities.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {supportedCapabilities.map((k) => (
              <span
                key={k}
                className="px-2 py-0.5 rounded-md text-[12px] text-[var(--text-secondary,#9CA3AF)] bg-[var(--bg-elevated,#1E1E1E)] border border-[var(--border-subtle,rgba(255,255,255,0.08))]"
              >
                {capabilityLabel(k)}
              </span>
            ))}
          </div>
        ) : (
          <div className="text-[12px] text-[var(--text-secondary,#9CA3AF)]">No provider-backed capabilities for this provider.</div>
        )}
      </div>
    </article>
  );
}

/** Renders the per-model capability chips (read from the server-owned catalog truth). */
function ModelCapabilities({ capabilities }: { capabilities: AiCapabilities }) {
  const supported = CAPABILITY_KEYS.filter((k) => capabilities[k] === true);
  if (supported.length === 0) {
    return <div className="text-[12px] text-[var(--text-secondary,#9CA3AF)]">No curated capabilities for this model.</div>;
  }
  return (
    <div className="flex flex-wrap gap-1.5">
      {supported.map((k) => (
        <span
          key={k}
          className="px-2 py-0.5 rounded-md text-[12px] text-[var(--text-secondary,#9CA3AF)] bg-[var(--bg-elevated,#1E1E1E)] border border-[var(--border-subtle,rgba(255,255,255,0.08))]"
        >
          {capabilityLabel(k)}
        </span>
      ))}
    </div>
  );
}

/** Renders a single text-provider model list (read-only, no selection controls). */
function ModelCatalogTextCard({ provider }: { provider: ProviderCatalogTextProviderView }) {
  return (
    <article
      data-catalog-provider-id={provider.providerId}
      className="space-y-3 rounded-xl border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-surface,#141414)] p-4"
    >
      <div className="flex items-center justify-between gap-3">
        <h4 className="text-sm font-semibold text-[var(--text-primary,#F3F4F6)]">{provider.name}</h4>
        <span className="text-[12px] font-medium text-[var(--text-secondary,#9CA3AF)]">{provider.providerId}</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <span className="px-2 py-0.5 rounded-md text-[12px] font-semibold border bg-[var(--bg-elevated,#1E1E1E)] text-[var(--text-secondary,#9CA3AF)] border-[var(--border-subtle,rgba(255,255,255,0.08))]">
          Connection: {connectionTestKindLabel(provider.connectionTest)}
        </span>
        {provider.selectable ? (
          <span className="px-2 py-0.5 rounded-md text-[12px] font-semibold border bg-[var(--bg-elevated,#1E1E1E)] text-[var(--text-primary,#F3F4F6)] border-[var(--border-subtle,rgba(255,255,255,0.08))]">
            Selectable
          </span>
        ) : (
          <span className="px-2 py-0.5 rounded-md text-[12px] font-semibold border bg-[var(--bg-elevated,#1E1E1E)] text-[var(--text-secondary,#9CA3AF)] border-[var(--border-subtle,rgba(255,255,255,0.08))]">
            Not selectable
          </span>
        )}
      </div>
      <div className="space-y-2">
        {provider.models.length > 0 ? (
          provider.models.map((model) => (
            <div
              key={model.id}
              data-model-id={model.id}
              className="space-y-1.5 border border-[var(--border-subtle,rgba(255,255,255,0.08))] rounded-xl p-3"
            >
              <div className="flex items-center gap-2">
                <span className="text-[12px] font-medium text-[var(--text-primary,#F3F4F6)] font-mono">{model.id}</span>
                {model.default && (
                  <span className="px-1.5 py-0.5 rounded text-[9px] font-semibold bg-[var(--bg-elevated,#1E1E1E)] text-[var(--text-secondary,#9CA3AF)] border border-[var(--border-subtle,rgba(255,255,255,0.08))]">
                    Default
                  </span>
                )}
              </div>
              <ModelCapabilities capabilities={model.capabilities} />
            </div>
          ))
        ) : (
          <div className="text-[12px] text-[var(--text-secondary,#9CA3AF)]">No curated models for this provider.</div>
        )}
      </div>
    </article>
  );
}

/** Renders a single image-provider card (read-only). */
function ImageModelCatalogCard({ provider }: { provider: ProviderCatalogImageProviderView }) {
  return (
    <article
      data-catalog-provider-id={provider.providerId}
      className="space-y-3 rounded-xl border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-surface,#141414)] p-4"
    >
      <div className="flex items-center justify-between gap-3">
        <h4 className="text-sm font-semibold text-[var(--text-primary,#F3F4F6)]">{provider.name}</h4>
        <span className="text-[12px] font-medium text-[var(--text-secondary,#9CA3AF)]">{provider.providerId}</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <span className="px-2 py-0.5 rounded-md text-[12px] font-semibold border bg-[var(--bg-elevated,#1E1E1E)] text-[var(--text-secondary,#9CA3AF)] border-[var(--border-subtle,rgba(255,255,255,0.08))]">
          Image generation: {provider.imageGeneration ? 'Enabled' : 'Disabled'}
        </span>
        <span className="px-2 py-0.5 rounded-md text-[12px] font-semibold border bg-[var(--bg-elevated,#1E1E1E)] text-[var(--text-secondary,#9CA3AF)] border-[var(--border-subtle,rgba(255,255,255,0.08))]">
          Connection: {connectionTestKindLabel(provider.connectionTest)}
        </span>
        <span className="px-2 py-0.5 rounded-md text-[12px] font-semibold border bg-[var(--bg-elevated,#1E1E1E)] text-[var(--text-secondary,#9CA3AF)] border-[var(--border-subtle,rgba(255,255,255,0.08))]">
          Formats: {provider.formats.join(', ')}
        </span>
        <span className="px-2 py-0.5 rounded-md text-[12px] font-semibold border bg-[var(--bg-elevated,#1E1E1E)] text-[var(--text-secondary,#9CA3AF)] border-[var(--border-subtle,rgba(255,255,255,0.08))]">
          Max size: {formatMaxBytes(provider.maxBytes)}
        </span>
      </div>
      <div className="space-y-2">
        {provider.models.map((model) => (
          <div key={model.id} data-model-id={model.id} className="flex items-center gap-2">
            <span className="text-[12px] font-medium text-[var(--text-primary,#F3F4F6)] font-mono">{model.id}</span>
            {model.default && (
              <span className="px-1.5 py-0.5 rounded text-[9px] font-semibold bg-[var(--bg-elevated,#1E1E1E)] text-[var(--text-secondary,#9CA3AF)] border border-[var(--border-subtle,rgba(255,255,255,0.08))]">
                Default
              </span>
            )}
          </div>
        ))}
      </div>
    </article>
  );
}

/** Formats a byte limit truthfully for display (e.g. 4194304 -> "4 MB"). */
function formatMaxBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    const mb = bytes / (1024 * 1024);
    return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
  }
  return `${bytes} bytes`;
}

/** Renders one read-only selection-truth block (text or image). */
export function SelectionSummaryCard({
  kind,
  selection,
  executable,
}: {
  kind: 'text' | 'image';
  selection: ProviderSelectionView;
  /** Runtime executability truth from the server (`selection.executable`). */
  executable?: boolean;
}) {
  const label = kind === 'text' ? 'Server Text AI' : 'Server Image AI';
  const value =
    selection.selectionMode === 'server_managed'
      ? `Server managed: ${selection.selectedProviderId ?? '(unset)'}${selection.selectedModelId ? ` / ${selection.selectedModelId}` : ''}`
      : 'Server default';
  return (
    <div
      data-selection-kind={kind}
      className="space-y-1 rounded-lg border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-elevated,#1E1E1E)] p-3"
    >
      <div className="text-[12px] uppercase tracking-wide text-[var(--text-secondary,#9CA3AF)] font-semibold">{label}</div>
      <div className="text-[12px] text-[var(--text-primary,#F3F4F6)]">{value}</div>
      <div className="text-[12px] text-[var(--text-secondary,#9CA3AF)]">
        Operator/server truth (not your browser selection).
      </div>
      {executable !== undefined && (
        <div
          data-selection-executable={kind}
          className={`text-[12px] ${executable ? 'text-[var(--text-primary,#F3F4F6)]' : 'text-[var(--text-primary,#F3F4F6)]'}`}
        >
          Runtime provider: {executable ? 'Available' : 'Unavailable'}
        </div>
      )}
      {selection.selectionMode === 'server_managed' && !selection.valid && (
        <div className="text-[12px] text-[var(--text-primary,#F3F4F6)]">Server-managed provider selection is invalid; Kitchen Codex will not use another provider until the selection is fixed.</div>
      )}
    </div>
  );
}

/** Presentational panel (pure, no hooks) — renders the provider list of cards. */
export function ProviderStatusPanel({
  statuses,
  onRefresh,
  catalog,
}: {
  statuses: ProviderStatusView[];
  onRefresh: () => void;
  catalog?: ProviderCatalogView;
}) {
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-2 border-b border-[var(--border-subtle,rgba(255,255,255,0.08))]">
        <div>
          <h2 className="font-serif font-bold text-base text-[var(--text-primary,#F3F4F6)]">AI Providers</h2>
          <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-[var(--text-secondary,#9CA3AF)]">
            AI providers are configured by the server operator. API keys are not stored in your
            browser or vault.
          </p>
        </div>
        <button
          onClick={onRefresh}
          className="kc-studio-button"
        >
          Refresh
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {statuses.map((s) => (
          <ProviderCard key={s.providerId} status={s} />
        ))}
      </div>

      {catalog && (
        <section
          data-catalog-section="provider-model-catalog"
          className="space-y-5 pt-4 border-t border-[var(--border-subtle,rgba(255,255,255,0.08))]"
        >
          <div>
            <h3 className="font-serif text-[18px] font-semibold text-[var(--text-primary,#F3F4F6)]">Provider Model Catalog</h3>
            <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-[var(--text-secondary,#9CA3AF)]">
              The curated models this server can actually execute, with their effective
              capabilities. Read-only — selection and keys are managed by the server operator.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <SelectionSummaryCard
              kind="text"
              selection={catalog.selection.text}
              executable={catalog.selection.executable.text}
            />
            <SelectionSummaryCard
              kind="image"
              selection={catalog.selection.image}
              executable={catalog.selection.executable.image}
            />
          </div>

          <div data-catalog-kind="text" className="space-y-3">
            {catalog.textProviders.map((provider) => (
              <ModelCatalogTextCard key={provider.providerId} provider={provider} />
            ))}
          </div>

          <div className="space-y-3">
            <h4 className="text-[12px] uppercase tracking-wide text-[var(--text-secondary,#9CA3AF)] font-semibold">
              Image Providers
            </h4>
            <div data-catalog-kind="image" className="space-y-3">
              {catalog.imageProviders.map((provider) => (
                <ImageModelCatalogCard key={provider.providerId} provider={provider} />
              ))}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

/** Presentational loading state. */
export function ProviderStatusLoading() {
  return (
    <div className="py-6 text-[14px] text-[var(--text-secondary,#9CA3AF)]">
      Loading provider status…
    </div>
  );
}

/** Presentational fail-closed error state (a fetch failure is NOT provider-unavailable). */
export function ProviderStatusError({ onRefresh }: { onRefresh: () => void }) {
  return (
    <div className="py-6">
      <div className="max-w-md space-y-3 rounded-2xl border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-surface,#141414)] p-4">
        <p className="text-sm text-[var(--text-primary,#F3F4F6)]">Provider status unavailable.</p>
        <button
          onClick={onRefresh}
          className="kc-studio-button"
        >
          Refresh
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Interactive BYOK-4 selection + connection-test UI (stateful; rendered by
// ProviderSettings after the catalog loads).
// ---------------------------------------------------------------------------

/** Presentational surface-selection controls (value -> callback, no hooks). */
export function SelectionControlCard({
  kind,
  label,
  allowed,
  effective,
  lockedPin,
  invalid,
  draft,
  providers,
  sessionByokSupported,
  network,
  clearKeySignal = 0,
  envTest,
  notice,
  verifications,
  onChangeDraft,
  onReset,
  onTestServerEnvironment,
  onVerifyModel,
  recipeVerifications,
  onVerifyRecipeModel,
  onSessionStatusChange,
}: {
  kind: 'text' | 'image';
  label: string;
  allowed: boolean;
  effective: SavedSelection;
  lockedPin?: { selectedProviderId?: string; selectedModelId?: string };
  invalid?: boolean;
  draft: ProviderSelectionDraft;
  providers: { providerId: string; name: string; models: SurfaceModelOption[]; discoveredModels?: SurfaceModelOption[] }[];
  sessionByokSupported: boolean;
  network: NetworkAdapter;
  clearKeySignal?: number;
  envTest?: ConnectionTestView;
  notice?: string;
  verifications?: Record<string, ModelVerificationView>;
  onChangeDraft: (patch: Partial<ProviderSelectionDraft>) => void;
  onReset: () => void;
  onTestServerEnvironment: (providerId: string, modelId?: string) => void;
  onVerifyModel?: (modelId: string, profile?: OpenRouterProfile) => void;
  recipeVerifications?: Record<string, ModelVerificationView>;
  onVerifyRecipeModel?: (modelId: string) => void;
  onSessionStatusChange?: (kind: 'text' | 'image', configured: boolean, revision?: number) => void;
  /** AI-5D: forward a surface runtime-selection change up to the shell. */
  onSurfaceRuntimeChanged?: (kind: 'text' | 'image') => void;
}) {
  const selectedProvider = providers.find((p) => p.providerId === draft.providerId);
  const activeProvider = providers.find((p) => p.providerId === effective.providerId);
  const source = draft.credentialSource ?? 'server_environment';
  const activeSource = effective.credentialSource ?? 'server_environment';
  // Session-configured truth is scoped to the EXACT provider it was reported for.
  // A late/old provider's status can never be shown as the newly selected one.
  const [sessionStatus, setSessionStatus] = useState<{
    providerId: string;
    configured: boolean;
    revision: number;
  } | null>(null);
  const lockedProviderId = selectedProvider?.providerId;
  const activeProviderRef = useRef<string | undefined>(lockedProviderId);
  activeProviderRef.current = lockedProviderId;
  const lockedModelId = draft.modelId;
  const sessionConfigured = resolveSessionConfigured(sessionStatus, lockedProviderId);

  const handleSessionStatusChange = useCallback(
    (configured: boolean, revision = 0) => {
      if (!lockedProviderId || activeProviderRef.current !== lockedProviderId) return;
      setSessionStatus({ providerId: lockedProviderId, configured, revision });
    },
    [lockedProviderId]
  );

  useEffect(() => {
    if (!sessionStatus || sessionStatus.providerId !== lockedProviderId) return;
    onSessionStatusChange?.(kind, sessionConfigured, sessionStatus.revision);
  }, [kind, lockedProviderId, sessionStatus, sessionConfigured, onSessionStatusChange]);

  // Compact panels receive EXACTLY the selected provider (never the full surface
  // list) AND an explicit lock. Provider ordering is never trusted.
  const sessionProviders: SessionKeyProviderOption[] = selectedProvider
    ? [
        {
          providerId: selectedProvider.providerId,
          name: selectedProvider.name,
          kind,
          models: selectedProvider.models,
        },
      ]
    : [];

  const isUserSelected = effective.mode === 'user_selected' && Boolean(effective.providerId);
  // When the surface is operator-locked, the SERVER pin is the effective truth.
  const summaryProviderId = !allowed
    ? lockedPin?.selectedProviderId
    : isUserSelected
    ? effective.providerId
    : undefined;
  const summaryModelId = !allowed ? lockedPin?.selectedModelId : isUserSelected ? effective.modelId : undefined;
  const summaryProviderName = summaryProviderId
    ? friendlyProviderName(
        summaryProviderId,
        providers.find((p) => p.providerId === summaryProviderId)?.name
      )
    : undefined;
  const activeStatus = !allowed
    ? summaryProviderId
      ? 'Server managed'
      : 'Server default'
    : isUserSelected
    ? surfaceStatusLabel(effective, sessionConfigured)
    : 'Server default';

  return (
    <div
      data-selection-control-kind={kind}
      data-ai-surface-card={kind}
      className="flex min-w-0 flex-col space-y-4 rounded-xl border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-surface,#141414)] p-4 sm:p-5"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="kc-studio-eyebrow">{kind === 'image' ? 'Image generation' : 'Text intelligence'}</p>
          <h4 className="mt-1 font-serif text-[20px] font-semibold leading-tight text-[var(--text-primary,#F3F4F6)]">{label}</h4>
          <p className="mt-1 text-[12px] leading-relaxed text-[var(--text-secondary,#9CA3AF)]">
            {kind === 'image'
              ? 'Used for approved recipe images.'
              : 'Powers SHISO conversation.'}
          </p>
        </div>
        {!allowed && (
          <span className="kc-studio-badge shrink-0" data-readiness="unavailable">
            Server locked
          </span>
        )}
      </div>

      {/* Friendly active summary (never secret). */}
      <div
        data-active-summary={kind}
        className="space-y-1 rounded-lg border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-elevated,#1E1E1E)] px-3 py-3"
      >
        <div className="break-words font-serif text-[17px] leading-snug text-[var(--text-primary,#F3F4F6)]">
          {summaryModelId
            ? (providers.find((p) => p.providerId === summaryProviderId)?.models.find((m) => m.id === summaryModelId)?.displayName || friendlyModelName(summaryModelId))
            : summaryProviderName ?? 'Server default'}
        </div>
        {summaryModelId && summaryProviderName && (
          <div className="break-words text-[12px] text-[var(--text-secondary,#9CA3AF)]">
            {summaryProviderName}
          </div>
        )}
        <div className="text-[12px] text-[var(--text-secondary,#9CA3AF)]">
          {!allowed
            ? 'Server default'
            : isUserSelected
            ? credentialUsageLabel(activeSource)
            : 'Server default'}
        </div>
        <div data-surface-status={kind} className="text-[12px] font-medium text-[var(--text-primary,#F3F4F6)]">
          {activeStatus}
        </div>
      </div>

      {allowed && kind === 'text' && (effective.providerId === 'chatgpt-plan' || draft.providerId === 'chatgpt-plan') ? (
        <div
          data-native-chatgpt-default={kind}
          className="space-y-3 rounded-lg border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-elevated,#1E1E1E)] px-3 py-3"
        >
          <p className="text-[12px] leading-[1.55] text-[var(--text-secondary,#9CA3AF)]">
            ChatGPT plan is selected for Culinary Intelligence. Manage the connected account under
            Native ChatGPT subscription in Connections. No API key is used.
          </p>
          <button
            type="button"
            onClick={onReset}
            className="kc-studio-button"
          >
            Use configured server provider
          </button>
        </div>
      ) : !allowed ? (
        <div className="text-[12px] text-[var(--text-secondary,#9CA3AF)]">
          This surface is managed by the server operator and cannot be changed here.
        </div>
      ) : (
        <div className="space-y-3 flex-1 flex flex-col">
          {invalid && (
            <div
              data-selection-invalid={kind}
              className="rounded-lg border border-[var(--accent-text,#F59E0B)]/35 bg-[var(--accent-subtle,rgba(245,158,11,0.12))] px-3 py-2 text-[12px] leading-relaxed text-[var(--text-primary,#F3F4F6)]"
            >
              Your saved selection is no longer available. It fails closed — no other provider is
              used — until you choose another provider or reset to server default.
            </div>
          )}

          <label className="block space-y-1">
            <span className="kc-studio-eyebrow">Provider</span>
            <select
              data-surface-provider-select={kind}
              value={draft.providerId ?? ''}
              onChange={(e) => {
                const id = e.target.value || undefined;
                const p = providers.find((x) => x.providerId === id);
                const defaultModel = p?.models.find((m) => m.default)?.id ?? p?.models[0]?.id;
                const defaultCost = p?.models.find((m) => m.id === defaultModel)?.costClass;
                onChangeDraft({ mode: 'user_selected', providerId: id, modelId: defaultModel, selectedCostClass: defaultCost });
              }}
              className="kc-studio-control"
            >
              <option value="">Choose a provider…</option>
              {providers.map((p) => (
                <option key={p.providerId} value={p.providerId}>
                  {friendlyProviderName(p.providerId, p.name)}
                </option>
              ))}
            </select>
          </label>

          {selectedProvider && selectedProvider.models.length > 0 && (
            <div className="block space-y-1">
              <span className="kc-studio-eyebrow">Model</span>
              {selectedProvider.providerId === 'openrouter' ||
              selectedProvider.providerId === 'openrouter-image' ? (
                <ModelPicker
                  kind={kind}
                  models={selectedProvider.models.map((m) => ({
                    ...m,
                    displayName: m.displayName || friendlyModelName(m.id),
                  }))}
                  discoveredModels={(selectedProvider.discoveredModels ?? []).map((m) => ({
                    ...m,
                    displayName: m.displayName || friendlyModelName(m.id),
                  }))}
                  value={draft.modelId}
                  verifications={verifications}
                  onVerifyModel={onVerifyModel}
                  recipeVerifications={recipeVerifications}
                  onVerifyRecipeModel={onVerifyRecipeModel}
                  onChange={(modelId) => {
                    const chosen = modelId
                      ? selectedProvider.models.find((m) => m.id === modelId)
                      : undefined;
                    onChangeDraft({ modelId, selectedCostClass: chosen?.costClass });
                  }}
                />
              ) : (
                <select
                  data-surface-model-select={kind}
                  value={draft.modelId ?? ''}
                  onChange={(e) => onChangeDraft({ modelId: e.target.value || undefined })}
                  className="kc-studio-control"
                >
                  <option value="">Provider default</option>
                  {selectedProvider.models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {friendlyModelName(m.id)}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          <label className="block space-y-1">
            <span className="kc-studio-eyebrow">
              Credential
            </span>
            <select
              data-surface-credential-select={kind}
              value={source}
              onChange={(e) =>
                onChangeDraft({
                  credentialSource:
                    e.target.value === 'session_only' ? 'session_only' : 'server_environment',
                })
              }
              className="kc-studio-control"
            >
              <option value="server_environment">Server API key</option>
              <option value="session_only">Use my API key</option>
            </select>
          </label>

          {source === 'session_only' ? (
            <div className="space-y-2" data-surface-key-panel={kind}>
              <div className="text-[12px] leading-relaxed text-[var(--text-secondary,#9CA3AF)]">{SESSION_KEY_EXPLANATION}</div>
              {selectedProvider && (
                <SessionKeyPanel
                  key={selectedProvider.providerId}
                  compact
                  network={network}
                  sessionByokSupported={sessionByokSupported}
                  providers={sessionProviders}
                  lockedProviderId={selectedProvider.providerId}
                  lockedModelId={lockedModelId}
                  clearKeySignal={clearKeySignal}
                  onStatusChange={handleSessionStatusChange}
                  reuseSource={
                    kind === 'image' && selectedProvider.providerId === 'openai-image'
                      ? { providerId: 'openai', name: 'Text AI OpenAI' }
                      : undefined
                  }
                />
              )}
            </div>
          ) : (
            <div className="space-y-2">
              <button
                type="button"
                data-surface-test={kind}
                onClick={() => {
                  if (draft.providerId) onTestServerEnvironment(draft.providerId, draft.modelId);
                }}
                disabled={envTest?.state === 'testing'}
                className="kc-studio-button"
              >
                {envTest?.state === 'testing' ? 'Testing…' : 'Test Connection'}
              </button>
              {envTest?.state === 'success' && (
                <div data-surface-test-result={kind} className="text-[12px] leading-relaxed text-[var(--text-primary,#F3F4F6)]">
                  Connection passed
                  {envTest.model ? ` · ${friendlyModelName(envTest.model)}` : ''}
                  {envTest.latencyMs !== undefined ? ` · ${envTest.latencyMs} ms` : ''}
                </div>
              )}
              {envTest?.state === 'failure' && (
                <div data-surface-test-result={kind} className="text-[12px] text-[var(--text-primary,#F3F4F6)]">
                  {envTest.message ?? 'Connection test failed.'}
                  {envTest.code ? ` (${envTest.code})` : ''}
                  {envTest.diagnostic && ` · ${envTest.diagnostic.stage}${envTest.diagnostic.httpStatus ? ` · HTTP ${envTest.diagnostic.httpStatus}` : ''}${envTest.diagnostic.providerCode ? ` · ${envTest.diagnostic.providerCode}` : ''}`}
                </div>
              )}
            </div>
          )}

          {/* Stable card footer: notice (left) + Reset (right). Reset is ALWAYS
              rendered — independent of notice state — so it stays visible when a
              session-key panel, a Test Connection result, or a notice is shown. */}
          <div
            data-surface-footer={kind}
            className="mt-auto flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-[var(--border-subtle,rgba(255,255,255,0.08)) pt-3"
          >
            <div
              data-surface-notice={kind}
              role="status"
              aria-live="polite"
              className="min-w-0 text-[12px] text-[var(--text-primary,#F3F4F6)]"
            >
              {notice ? `✓ ${notice}` : ''}
            </div>
            <button
              type="button"
              data-surface-reset={kind}
              onClick={onReset}
              className="inline-flex min-h-[44px] shrink-0 items-center text-[12px] text-[var(--text-secondary,#9CA3AF)] underline-offset-2 hover:text-[var(--text-primary,#F3F4F6)] hover:underline"
            >
              Reset to server default
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Interactive BYOK-4 panel: selection preference + connection tests. */
export function ProviderSelectionPanel({
  catalog,
  settings,
  network,
  statuses = [],
  onRefresh,
  sessionClearSignal = 0,
  onCredentialSourceChange,
  onSessionStatusChange,
  onConnectionTestSettled,
  onSurfaceRuntimeChanged,
  onTextConnectionTestSettled,
  showText = true,
  showImage = true,
}: {
  catalog: ProviderCatalogView;
  settings: SettingsAdapter;
  network: NetworkAdapter;
  /** Server/operator status rows, shown ONLY inside Advanced diagnostics. */
  statuses?: ProviderStatusView[];
  onRefresh?: () => void;
  /** Incremented by the parent when the credential source leaves session_only. */
  sessionClearSignal?: number;
  /** BYOK-5E: notified when the TEXT credential source changes (to clear typed keys). */
  onCredentialSourceChange?: (source: SavedCredentialSource | undefined) => void;
  /**
   * AI-5D: a session-only key became configured or unconfigured. Carries NO secret.
   * The listener may only treat this as "readiness may be stale".
   */
  onSessionStatusChange?: (kind: 'text' | 'image', configured: boolean, revision?: number) => void;
  /** A bounded diagnostic probe settled for the selected surface. */
  onConnectionTestSettled?: (kind: 'text' | 'image') => void;
  /** AI-5D: a surface's provider/model/credential-source selection or reset changed. */
  onSurfaceRuntimeChanged?: (kind: 'text' | 'image') => void;
  /** AI-5D: a TEXT connection test settled and may indicate changed availability. */
  onTextConnectionTestSettled?: () => void;
  /** Visual focus: when 'image' is false for text, hide the text surface card. */
  showText?: boolean;
  showImage?: boolean;
}) {
  // The selection-control slice is a pure reducer (component-used) so the
  // Apply/Reset interaction is directly testable without a DOM harness. The
  // persistence outcome is carried IN the dispatched action (operation-local).
  const [control, dispatch] = useReducer(
    providerSelectionReducer,
    undefined,
    initialProviderSelectionControlState
  );
  const { saved, drafts, notices } = control;
  // A ref mirror of the latest drafts so immediate-save always persists the
  // freshest merged draft (avoids a stale-closure on rapid successive changes).
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  // Per-surface monotonic operation counters. The guard is PER SURFACE: a new
  // Image operation never invalidates an in-flight Text operation (and vice
  // versa). Hydration uses aiSelection's separate deliberate-generation guard.
  const opCounterRef = useRef<{ text: number; image: number }>({ text: 0, image: 0 });
  const [envTests, setEnvTests] = useState<Record<string, ConnectionTestView>>({});
  const [verifications, setVerifications] = useState<Record<string, ModelVerificationView>>({});
  const [recipeVerifications, setRecipeVerifications] = useState<Record<string, ModelVerificationView>>({});
  const [hydrationError, setHydrationError] = useState(false);

  // Reflect the APPLICATION-BOOTSTRAP hydration (App.tsx). This panel is NOT the
  // hydration trigger; it only observes the shared application state so the UI
  // is truthful even when the user never opened Provider Settings. A settings
  // read error is surfaced explicitly and is NEVER presented as server_default.
  useEffect(() => {
    let cancelled = false;
    hydrateAiSelections(settings)
      .then((effective) => {
        if (cancelled) return;
        setHydrationError(false);
        dispatch({ type: 'hydrated', selections: effective });
      })
      .catch(() => {
        if (!cancelled) setHydrationError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [settings]);

  // BYOK-5F: the user-selectable provider list is CREDENTIAL-SOURCE AWARE. A
  // provider is offered when it is selectable under EITHER source:
  //   - server_environment: the existing environment availability/selectability;
  //   - session_only: the server declares it session-capable AND the deployment
  //     supports session-only BYOK (operator env availability is irrelevant).
  // Unknown/unregistered providers are never offered (they are not in the
  // server-owned catalog), and the server re-validates every selection.
  const sessionByokSupported = catalog.sessionByokSupported === true;
  const isSessionSelectable = (p: { sessionKeySupported: boolean; models: unknown[] }) =>
    sessionByokSupported && p.sessionKeySupported && p.models.length > 0;
  const selectedTextProviders = catalog.textProviders.filter((p) => p.selectable || isSessionSelectable(p));
  const selectedImageProviders = catalog.imageProviders.filter((p) => p.selectable || isSessionSelectable(p));

  // A preserved explicit selection that no longer exists in the catalog is shown
  // as invalid; it keeps failing closed at the server until the user resets.
  const textSelectionInvalid =
    saved.textAi.mode === 'user_selected' && !isSelectionValidAgainstCatalog(saved.textAi, catalog, 'text');
  const imageSelectionInvalid =
    saved.imageAi.mode === 'user_selected' && !isSelectionValidAgainstCatalog(saved.imageAi, catalog, 'image');

  /**
   * Immediate-save: persist ONE surface's NON-SECRET preference for an explicit
   * next draft. No provider call, no connection test, no image generation, no key
   * write. Uses the SAME per-surface op-id guard + operation-local persistence as
   * the previous Apply flow.
   */
  const persistDraft = useCallback(
    async (kind: 'text' | 'image', next: ProviderSelectionDraft) => {
      if (next.mode !== 'user_selected' || !next.providerId) return;
      const opId = (opCounterRef.current[kind] += 1);
      dispatch({ type: 'operationStarted', kind, opId });
      const { selections, persistenceFailed } = await saveAiSelectionWithOutcome(
        settings,
        kind,
        'user_selected',
        next.providerId,
        next.modelId,
        next.credentialSource,
        next.selectedCostClass
      );
      dispatch({ type: 'applied', kind, opId, selections, persistenceFailed });
      // AI-5D: notify that this surface's runtime selection may have changed.
      onSurfaceRuntimeChanged?.(kind);
    },
    [settings, onSurfaceRuntimeChanged]
  );

  const resetSelection = useCallback(
    async (kind: 'text' | 'image') => {
      const opId = (opCounterRef.current[kind] += 1);
      dispatch({ type: 'operationStarted', kind, opId });
      // The persistence outcome is operation-local (see persistDraft).
      const { selections, persistenceFailed } = await resetAiSelectionWithOutcome(settings, kind);
      dispatch({ type: 'reset', kind, opId, selections, persistenceFailed });
      // BYOK-5E/5F: resetting a surface to server_default must clear any typed
      // session key (same signal as switching away from session_only). The
      // server-side session key is NOT revoked and no provider traffic occurs.
      onCredentialSourceChange?.(undefined);
      // AI-5D: a selection reset changes the surface's runtime truth.
      onSurfaceRuntimeChanged?.(kind);
    },
    [settings, onCredentialSourceChange, onSurfaceRuntimeChanged]
  );

  const changeDraft = useCallback(
    (kind: 'text' | 'image', patch: Partial<ProviderSelectionDraft>) => {
      const next: ProviderSelectionDraft = { ...draftsRef.current[kind], ...patch };
      dispatch({ type: 'draftChanged', kind, patch });
      // BYOK-5E/5F: tell the session panel to clear any typed session key whenever
      // a surface's credential source changes away from session_only (or the mode
      // resets to server_default).
      if (patch.mode === 'server_default') onCredentialSourceChange?.(undefined);
      else if (patch.credentialSource !== undefined) onCredentialSourceChange?.(patch.credentialSource);
      // Immediate persistence (never a provider call / spend).
      if (next.mode === 'server_default') {
        void resetSelection(kind);
      } else if (next.providerId) {
        void persistDraft(kind, next);
      }
    },
    [onCredentialSourceChange, persistDraft, resetSelection]
  );

  const testConnection = useCallback(
    async (kind: 'text' | 'image', providerId: string, modelId?: string) => {
      const key = `${kind}:${providerId}`;
      setEnvTests((prev) => ({ ...prev, [key]: { state: 'testing' } }));
      try {
        // BYOK-5E: the explicit per-provider test uses the operator environment
        // credential source; session-only testing is owned by SessionKeyPanel.
        const res = await network.post<{
          ok?: boolean;
          model?: string;
          latencyMs?: number;
          code?: string;
          message?: string;
          diagnostic?: { stage?: string; httpStatus?: number; providerCode?: string };
        }>(PROVIDER_TEST_CONNECTION_API_PATH, buildServerEnvironmentTestBody(providerId, kind, modelId));
        const data = res.data ?? {};
        if (res.ok && data.ok === true) {
          setEnvTests((prev) => ({
            ...prev,
            [key]: { state: 'success', latencyMs: data.latencyMs, model: data.model },
          }));
        } else {
          setEnvTests((prev) => ({
            ...prev,
            [key]: {
              state: 'failure',
              code: data.code ?? 'PROVIDER_ERROR',
              message: data.message ?? 'Connection test failed.',
              diagnostic: data.diagnostic && typeof data.diagnostic.stage === 'string'
                ? {
                    stage: data.diagnostic.stage,
                    ...(Number.isInteger(data.diagnostic.httpStatus) ? { httpStatus: data.diagnostic.httpStatus } : {}),
                    ...(typeof data.diagnostic.providerCode === 'string' ? { providerCode: data.diagnostic.providerCode } : {}),
                  }
                : undefined,
            },
          }));
        }
      } catch {
        setEnvTests((prev) => ({
          ...prev,
          [key]: { state: 'failure', code: 'NETWORK_ERROR', message: 'Could not reach the server.' },
        }));
      } finally {
        // AI-5D: a connection test is a DIAGNOSTIC probe, never an entitlement. It may
        // indicate recovered OR lost availability, so a settled TEXT test asks the
        // shell to re-read readiness. It never sets a nutrition capability itself.
        onConnectionTestSettled?.(kind);
        if (kind === 'text') onTextConnectionTestSettled?.();
      }
    },
    [network, onTextConnectionTestSettled, onConnectionTestSettled]
  );

  /**
   * v0.8.x: EXPLICIT capability verification for a discovered FREE OpenRouter
   * text model. NEVER runs automatically (not on render, selection, filter, or
   * catalog refresh) — only from the user's click. On success the catalog is
   * refreshed so the model becomes selectable; on failure a bounded message is
   * shown and nothing is auto-retried.
   */
  const verifyModel = useCallback(
    async (modelId: string, profile: OpenRouterProfile = STRICT_JSON_SCHEMA_PROFILE) => {
      setVerifications((prev) => ({ ...prev, [modelId]: { state: 'verifying' } }));
      const credentialSource = draftsRef.current.text.credentialSource ?? 'server_environment';
      try {
        const res = await network.post<{
          ok?: boolean;
          code?: string;
          message?: string;
          probeClassification?: string;
        }>(openRouterModelVerifyPath(modelId), { credentialSource, profile });
        const data = res.data ?? {};
        if (res.ok && data.ok === true) {
          setVerifications((prev) => ({ ...prev, [modelId]: { state: 'verified' } }));
          onRefresh?.();
        } else {
          // Only a KNOWN bounded classification renders a specific message.
          // Unknown response messages are never rendered as provider diagnostics.
          const classification = isProbeFailureClassification(data.probeClassification)
            ? data.probeClassification
            : undefined;
          setVerifications((prev) => ({
            ...prev,
            [modelId]: {
              state: 'failed',
              ...(classification ? { classification } : {}),
              message: classification
                ? probeFailureMessage(classification)
                : PROBE_FAILURE_FALLBACK_MESSAGE,
            },
          }));
        }
      } catch {
        setVerifications((prev) => ({
          ...prev,
          [modelId]: { state: 'failed', message: 'Could not reach the server.' },
        }));
      }
    },
    [network, onRefresh]
  );

  /**
   * v0.8.x: EXPLICIT recipe-creation verification for a profile-verified free
   * OpenRouter model. Makes exactly one free capability probe. NEVER runs
   * automatically. On success the catalog is refreshed so Create for Me becomes
   * eligible for this model.
   */
  const verifyRecipeModel = useCallback(
    async (modelId: string) => {
      setRecipeVerifications((prev) => ({ ...prev, [modelId]: { state: 'verifying' } }));
      const credentialSource = draftsRef.current.text.credentialSource ?? 'server_environment';
      try {
        const res = await network.post<{
          ok?: boolean;
          code?: string;
          message?: string;
          probeClassification?: string;
        }>(openRouterModelVerifyRecipePath(modelId), { credentialSource });
        const data = res.data ?? {};
        if (res.ok && data.ok === true) {
          setRecipeVerifications((prev) => ({ ...prev, [modelId]: { state: 'verified' } }));
          onRefresh?.();
        } else {
          const classification = isProbeFailureClassification(data.probeClassification)
            ? data.probeClassification
            : undefined;
          setRecipeVerifications((prev) => ({
            ...prev,
            [modelId]: {
              state: 'failed',
              ...(classification ? { classification } : {}),
              message: classification
                ? probeFailureMessage(classification)
                : PROBE_FAILURE_FALLBACK_MESSAGE,
            },
          }));
        }
      } catch {
        setRecipeVerifications((prev) => ({
          ...prev,
          [modelId]: { state: 'failed', message: 'Could not reach the server.' },
        }));
      }
    },
    [network, onRefresh]
  );

  const allProviders: {
    kind: 'text' | 'image';
    providerId: string;
    name: string;
    connectionTest: ProviderCatalogTextProviderView['connectionTest'];
    sessionKeySupported: boolean;
    defaultModelId?: string;
  }[] = [
    ...catalog.textProviders.map((p) => ({
      kind: 'text' as const,
      providerId: p.providerId,
      name: p.name,
      connectionTest: p.connectionTest,
      sessionKeySupported: p.sessionKeySupported,
      defaultModelId: p.models.find((m) => m.default)?.id ?? p.models[0]?.id,
    })),
    ...catalog.imageProviders.map((p) => ({
      kind: 'image' as const,
      providerId: p.providerId,
      name: p.name,
      connectionTest: p.connectionTest,
      sessionKeySupported: p.sessionKeySupported,
      defaultModelId: p.models.find((m) => m.default)?.id ?? p.models[0]?.id,
    })),
  ];
  const visibleProviders = allProviders.filter((provider) =>
    provider.kind === 'text' ? showText : showImage
  );
  const visibleStatuses = statuses.filter((status) =>
    (showText && catalog.textProviders.some((provider) => provider.providerId === status.providerId)) ||
    (showImage && catalog.imageProviders.some((provider) => provider.providerId === status.providerId))
  );
  const diagnosticCatalog = showText && showImage
    ? catalog
    : {
        ...catalog,
        textProviders: showText ? catalog.textProviders : [],
        imageProviders: showImage ? catalog.imageProviders : [],
      };

  const envTestFor = (kind: 'text' | 'image'): ConnectionTestView | undefined => {
    const pid = drafts[kind].providerId;
    return pid ? envTests[`${kind}:${pid}`] : undefined;
  };

  return (
    <section
      data-selection-panel="provider-selection"
      className="min-w-0 space-y-5"
    >
      <div className="border-t border-[var(--border-subtle,rgba(255,255,255,0.08))] pt-4">
        <p className="kc-studio-eyebrow">AI Settings</p>
        <h3 className="mt-1 font-serif text-[22px] font-semibold leading-snug text-[var(--text-primary,#F3F4F6)]">Configure your assignment</h3>
        <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-[var(--text-secondary,#9CA3AF)]">
          Choose a provider, model and how it connects. Preferences stay in this browser; keys follow
          the storage shown below.
        </p>
      </div>

      {hydrationError && (
        <div
          data-selection-hydration-error="true"
          className="text-[12px] rounded-lg border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--accent-subtle,rgba(245,158,11,0.12))] text-[var(--text-primary,#F3F4F6)] px-3 py-2"
        >
          Your saved AI provider selection could not be read. AI requests fail closed (no provider
          is charged) until this is resolved — they do not silently fall back to the server default.
        </div>
      )}

      {!catalog.selection.userSelectionAllowed.text && !catalog.selection.userSelectionAllowed.image ? (
        <div className="text-[12px] text-[var(--text-secondary,#9CA3AF)]">
          All provider surfaces are currently server-managed. Selections are read-only until an
          operator pin is removed.
        </div>
      ) : (
        <div className={`grid items-start gap-4 ${showText && showImage ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1'}`}>
          {showText && (
          <SelectionControlCard
            kind="text"
            label="Culinary Intelligence"
            allowed={catalog.selection.userSelectionAllowed.text}
            effective={saved.textAi}
            lockedPin={catalog.selection.text}
            invalid={textSelectionInvalid}
            draft={drafts.text}
            providers={selectedTextProviders}
            sessionByokSupported={sessionByokSupported}
            network={network}
            clearKeySignal={sessionClearSignal}
            envTest={envTestFor('text')}
            notice={notices.text}
            verifications={verifications}
            onChangeDraft={(patch) => changeDraft('text', patch)}
            onReset={() => resetSelection('text')}
            onTestServerEnvironment={(providerId, modelId) => testConnection('text', providerId, modelId)}
            onVerifyModel={verifyModel}
            recipeVerifications={recipeVerifications}
            onVerifyRecipeModel={verifyRecipeModel}
            onSessionStatusChange={onSessionStatusChange}
          />
          )}
          {showImage && (
          <SelectionControlCard
            kind="image"
            label="The Image Atelier"
            allowed={catalog.selection.userSelectionAllowed.image}
            effective={saved.imageAi}
            lockedPin={catalog.selection.image}
            invalid={imageSelectionInvalid}
            draft={drafts.image}
            providers={selectedImageProviders}
            sessionByokSupported={sessionByokSupported}
            network={network}
            clearKeySignal={sessionClearSignal}
            envTest={envTestFor('image')}
            notice={notices.image}
            onChangeDraft={(patch) => changeDraft('image', patch)}
            onReset={() => resetSelection('image')}
            onTestServerEnvironment={(providerId, modelId) => testConnection('image', providerId, modelId)}
            onSessionStatusChange={onSessionStatusChange}
          />
          )}
        </div>
      )}

      <p className="border-l-2 border-[var(--border-subtle,rgba(255,255,255,0.08))] pl-3 text-[12px] leading-relaxed text-[var(--text-secondary,#9CA3AF)]">
        Text and image credentials stay separate. Opening this view never starts inference or image generation.
      </p>

      <details data-advanced-diagnostics="true" className="kc-studio-details border-t border-[var(--border-subtle,rgba(255,255,255,0.08))] pt-2">
        <summary className="flex min-h-[44px] cursor-pointer select-none items-center justify-between gap-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--text-secondary,#9CA3AF)] focus-visible:outline-none">
          <span>Advanced / Server Diagnostics</span>
          <ChevronDown className="kc-studio-chevron h-4 w-4" aria-hidden="true" />
        </summary>
        <div className="mt-3 space-y-5">
          <ProviderStatusPanel
            statuses={visibleStatuses}
            catalog={diagnosticCatalog}
            onRefresh={onRefresh ?? (() => {})}
          />

          <div>
            <h4 className="text-[12px] uppercase tracking-wide text-[var(--text-secondary,#9CA3AF)] font-semibold">
              Explicit Connection Checks
            </h4>
            <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-[var(--text-secondary,#9CA3AF)]">
              Checks are user-triggered. Text providers make a minimal text request; image providers
              perform a credential check only and never generate an image. Session credentials are
              checked beside their assignment. Results never include API keys or raw provider errors.
            </p>
            <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {visibleProviders.map((p) => {
                const key = `${p.kind}:${p.providerId}`;
                const result = envTests[key];
                const unavailable = p.connectionTest === 'unavailable';
                // A provider with no operator env key is NOT generically "unavailable":
                // it may be session-capable (and even have a configured session key).
                const sessionAlternative =
                  unavailable && sessionByokSupported && p.sessionKeySupported;
                return (
                  <div
                    key={key}
                    data-connection-test-provider={p.providerId}
                    className="border border-[var(--border-subtle,rgba(255,255,255,0.08))] rounded-xl bg-[var(--bg-elevated,#1E1E1E)] p-3 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-[12px] text-[var(--text-primary,#F3F4F6)]">
                        <span className="font-medium">{p.name}</span>{' '}
                        <span className="text-[12px] text-[var(--text-secondary,#9CA3AF)]">{p.providerId}</span>
                      </div>
                      <button
                        type="button"
                        data-connection-test-run={key}
                        onClick={() => testConnection(p.kind, p.providerId, p.defaultModelId)}
                        disabled={result?.state === 'testing' || unavailable}
                        title={unavailable ? 'No server operator key is configured for this provider (environment test unavailable).' : undefined}
                        className="kc-studio-button"
                      >
                        {result?.state === 'testing' ? 'Testing…' : 'Test Connection'}
                      </button>
                    </div>
                    {sessionAlternative && (
                      <div className="text-[12px] text-[var(--text-primary,#F3F4F6)]">
                        Environment credential unavailable. This provider is session-capable — use
                        the session credential in the card above.
                      </div>
                    )}
                    {result?.state === 'success' && (
                      <div className="text-[12px] text-[var(--text-primary,#F3F4F6)]">
                        {connectionTestSuccessLabel(p.connectionTest, result.model)}
                        {result.latencyMs !== undefined ? ` · ${result.latencyMs} ms` : ''}
                      </div>
                    )}
                    {result?.state === 'failure' && (
                      <div className="text-[12px] text-[var(--text-primary,#F3F4F6)]">
                        {result.message ?? 'Connection test failed.'}
                        {result.code ? ` (${result.code})` : ''}
                        {result.diagnostic && ` · ${result.diagnostic.stage}${result.diagnostic.httpStatus ? ` · HTTP ${result.diagnostic.httpStatus}` : ''}${result.diagnostic.providerCode ? ` · ${result.diagnostic.providerCode}` : ''}`}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </details>
    </section>
  );
}

/**
 * Provider status + selection container. Fetches status + catalog once on mount
 * (refreshable), delegates AI-selection preference hydration to
 * `ProviderSelectionPanel`, and never polls. `network` is the application
 * transport; `settings` is the browser preferences store (non-secret).
 */
export function ProviderSettings({
  network,
  settings,
  onTextAiRuntimeChanged,
  onSurfaceRuntimeChanged,
  onConnectionTestSettled,
  focus,
}: {
  network: NetworkAdapter;
  settings: SettingsAdapter;
  /**
   * AI-5D NARROW READINESS-INVALIDATION NOTIFICATION (optional).
   *
   * Fires ONLY for changes that can alter TEXT execution truth — text provider /
   * model / credential-source selection, a text selection reset, a session-only text
   * key becoming configured or unconfigured, or a completed text connection test.
   *
   * It carries NO secret, it grants NO authority, and it means exactly one thing:
   * "a cached client-side nutrition operational-readiness result may now be stale."
   * The listener must re-read readiness through its own existing status surfaces; it
   * must not treat this as a readiness result, an entitlement, or a capability.
   *
   * IMAGE-only changes deliberately never fire this, because Advanced Nutrition
   * depends on TEXT AI only.
   */
  onTextAiRuntimeChanged?: () => void;
  /** Visual focus for the independently configurable assignment surface. */
  focus?: 'all' | 'text' | 'image';
  /** Non-secret notification that a saved assignment or explicit check changed. */
  onSurfaceRuntimeChanged?: (kind: 'text' | 'image') => void;
  /** A test/credential check settled; no provider result is granted authority. */
  onConnectionTestSettled?: (kind: 'text' | 'image') => void;
}) {
  const resolvedFocus = focus ?? 'all';
  const showText = resolvedFocus !== 'image';
  const showImage = resolvedFocus !== 'text';
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [statuses, setStatuses] = useState<ProviderStatusView[]>([]);
  const [catalog, setCatalog] = useState<ProviderCatalogView | null>(null);
  const sequencerRef = useRef(createRequestSequencer());
  // BYOK-5E: incremented when the TEXT credential source switches away from
  // session_only, so the session panel clears any typed (in-memory) key.
  const [sessionClearSignal, setSessionClearSignal] = useState(0);
  // AI-5D/F2: remembers the last non-secret session status signal (configured +
  // settlement revision) per surface so a plain re-render never triggers a
  // readiness refresh. Confirmed credential mutations increment the revision even
  // when the configured boolean stays true (key replacement), so they still notify.
  const lastSessionStatusRef = useRef<Record<'text' | 'image', { configured: boolean; revision: number } | null>>({
    text: null,
    image: null,
  });

  const load = useCallback(() => {
    const requestId = sequencerRef.current.begin();
    setState('loading');
    // Status + catalog are fetched together; BOTH must succeed or the panel
    // fails closed (no fabricated providers or model lists).
    Promise.all([fetchProviderStatus(network), fetchProviderCatalog(network)])
      .then(([rows, catalogRows]) => {
        // Stale success: a newer request has started — drop this result.
        if (!sequencerRef.current.isCurrent(requestId)) return;
        setStatuses(rows);
        setCatalog(catalogRows);
        setState('ready');
      })
      .catch(() => {
        // Stale failure: a newer request has started — do not let an older (slow)
        // failure overwrite the newer request's outcome. Fail-closed only if this
        // is still the newest request.
        if (!sequencerRef.current.isCurrent(requestId)) return;
        // A status/catalog fetch failure is NOT the same as every provider being
        // unavailable. Do not fabricate provider states or model catalogs.
        setStatuses([]);
        setCatalog(null);
        setState('error');
      });
  }, [network]);

  useEffect(() => {
    load();
  }, [load]);

  if (state === 'loading') {
    return <ProviderStatusLoading />;
  }

  if (state === 'error') {
    return (
      <>
        <ProviderStatusError onRefresh={load} />
        <div className="text-xs text-[var(--text-secondary,#9CA3AF)] max-w-2xl px-4 sm:px-6 pb-6">
          {PROVIDER_CATALOG_UNAVAILABLE_COPY}
        </div>
      </>
    );
  }

  return (
    <>
      {catalog && (
        <ProviderSelectionPanel
          catalog={catalog}
          settings={settings}
          network={network}
          statuses={statuses}
          onRefresh={load}
          sessionClearSignal={sessionClearSignal}
          onCredentialSourceChange={(source) => {
            if (shouldClearSessionKeyOnCredentialSource(source)) setSessionClearSignal((n) => n + 1);
          }}
          onSessionStatusChange={(kind, configured, revision = 0) => {
            // Session status is provider-scoped. Only a text credential change
            // invalidates nutrition's text readiness; either surface can refresh
            // its Studio assignment summary. Revision catches confirmed mutations
            // (e.g. key replacement) whose configured boolean remains true.
            const previous = lastSessionStatusRef.current[kind];
            if (!previous || previous.configured !== configured || previous.revision !== revision) {
              lastSessionStatusRef.current[kind] = { configured, revision };
              if (kind === 'text') onTextAiRuntimeChanged?.();
              onSurfaceRuntimeChanged?.(kind);
            }
          }}
          onSurfaceRuntimeChanged={(kind) => {
            // AI-5D: provider / model / credential-source selection and selection
            // resets change the surface's runtime truth. IMAGE-only mutations are
            // ignored, because Advanced Nutrition depends on TEXT AI only.
            if (kind === 'text') onTextAiRuntimeChanged?.();
            onSurfaceRuntimeChanged?.(kind);
          }}
          onTextConnectionTestSettled={() => {
            // AI-5D: a connection test is a DIAGNOSTIC probe. It may indicate
            // recovered or lost availability, so it triggers a readiness REFRESH —
            // it must never set a nutrition capability directly.
            onTextAiRuntimeChanged?.();
          }}
          onConnectionTestSettled={onConnectionTestSettled}
          showText={showText}
          showImage={showImage}
        />
      )}
    </>
  );
}

export default ProviderSettings;
