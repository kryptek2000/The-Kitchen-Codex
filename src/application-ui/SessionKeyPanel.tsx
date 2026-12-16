/**
 * The Kitchen Codex — Session Credentials panel (BYOK-5E).
 *
 * User-facing management of SESSION-ONLY BYOK keys. All async orchestration lives
 * in the platform-neutral `SessionKeyController` (provider-bound + unmount-safe);
 * this component only renders its state and forwards user intent.
 *
 * SECURITY / TRUTH:
 *   - The typed key lives ONLY in the controller's in-memory state and is cleared
 *     after a successful save, on revoke, on provider change, on credential-source
 *     switch, and on unmount. It is NEVER persisted and is sent ONLY to
 *     POST /api/providers/session-key.
 *   - The server never returns the key, so the UI NEVER re-displays it (no masked
 *     fragment, prefix, suffix, or hash).
 *   - Session-only BYOK is enabled only when the SERVER reports it is supported.
 *   - Image providers: session credential validation AND session image generation
 *     are supported for the registered image providers (Gemini, OpenRouter, and
 *     OpenAI Image). Text and image ids remain separately scoped.
 *   - P2: a user may EXPLICITLY reuse the already-saved OpenAI Text AI session key
 *     for OpenAI Image (and vice versa). The copy happens server-side; the key
 *     never returns to the browser and each provider keeps an independent entry.
 */

import React, { useEffect, useRef, useState } from 'react';
import type { NetworkAdapter } from '../application/adapters/NetworkAdapter';
import {
  SessionKeyController,
  type SessionKeyNotice,
  type SessionKeyProviderOption,
  type SessionKeyState,
  type SessionKeyStatusState,
} from './sessionKeyController';
import type { ConnectionTestView } from './sessionKey';

export type { SessionKeyProviderOption } from './sessionKeyController';
export type SessionKeyStatusStateAlias = SessionKeyStatusState;

/** Human-readable, non-secret expiry text (never reveals key material). */
export function sessionExpiryText(expiresAt: string | undefined, now: number = Date.now()): string | undefined {
  if (!expiresAt) return undefined;
  const ts = Date.parse(expiresAt);
  if (!Number.isFinite(ts)) return undefined;
  const ms = ts - now;
  if (ms <= 0) return 'Expired';
  const minutes = Math.max(1, Math.round(ms / 60000));
  if (minutes < 60) return `Expires in ${minutes} min`;
  const hours = Math.round(minutes / 60);
  return `Expires in ${hours} h`;
}

/** Presentational props (pure; SSR-testable). */
export interface SessionKeyPanelViewProps {
  sessionByokSupported: boolean;
  providers: SessionKeyProviderOption[];
  selectedProviderId: string;
  selectedModelId: string;
  apiKey: string;
  status: SessionKeyStatusState;
  storageScope?: 'session_only' | 'desktop_persistent';
  persistenceError?: string | null;
  expiresAt?: string;
  saveState: 'idle' | 'saving';
  revokeState: 'idle' | 'revoking';
  testState: 'idle' | 'testing';
  /** P2: explicit cross-surface credential reuse (never automatic). */
  reuseState?: 'idle' | 'reusing';
  /**
   * P2: when set and the target provider has no key, offer an EXPLICIT
   * server-side copy from this already-configured related provider.
   */
  reuseSource?: { providerId: string; name: string };
  testResult?: ConnectionTestView;
  notice?: SessionKeyNotice;
  /**
   * Compact in-card mode (AI Settings redesign): hides the standalone section
   * heading and the provider/model selects because the parent surface card
   * already owns provider/model selection.
   */
  compact?: boolean;
  onSelectProvider: (providerId: string) => void;
  onSelectModel: (modelId: string) => void;
  onChangeApiKey: (value: string) => void;
  onSave: () => void;
  onRevoke: () => void;
  onTest: () => void;
  onReuse?: () => void;
}

/** Presentational session-credentials card (no hooks). */
export function SessionKeyPanelView(props: SessionKeyPanelViewProps) {
  const selectedProvider = props.providers.find((p) => p.providerId === props.selectedProviderId);
  const isImage = selectedProvider?.kind === 'image';
  const configured = props.status === 'configured';
  const persistent = props.storageScope === 'desktop_persistent';
  const unavailable = !props.sessionByokSupported || props.status === 'unavailable';
  const busy = props.saveState === 'saving' || props.revokeState === 'revoking';
  const canSave = !unavailable && props.apiKey.trim().length > 0 && !busy;
  const canTest = !unavailable && !busy && props.testState !== 'testing' && configured;

  const wrapperClass = props.compact
    ? 'space-y-3'
    : 'max-w-7xl mx-auto px-4 sm:px-6 pt-4 border-t border-[var(--border-subtle,rgba(255,255,255,0.08))] space-y-4';
  const innerClass = props.compact
    ? 'border border-[var(--border-subtle,rgba(255,255,255,0.08))] rounded-lg bg-[var(--bg-elevated,#1E1E1E)] p-3 space-y-3'
    : 'border border-[var(--border-subtle,rgba(255,255,255,0.08))] rounded-xl bg-[var(--bg-surface,#141414)] p-4 space-y-4 max-w-2xl';

  return (
    <section
      data-session-key-panel="true"
      data-session-bound-provider={props.selectedProviderId || undefined}
      data-session-bound-model={props.selectedModelId || undefined}
      className={wrapperClass}
    >
      {!props.compact && (
        <div>
          <h3 className="font-serif font-semibold text-sm text-[var(--text-primary,#F3F4F6)]">{persistent ? 'Secure API Keys' : 'Session API Keys'}</h3>
          <p className="mt-1 max-w-2xl text-xs text-[var(--text-secondary,#9CA3AF)]">
            {persistent
              ? 'The key is encrypted with your operating-system keyring and restored when the desktop app restarts. It is never written to your browser, Vault, settings, or logs.'
              : 'Store an API key in this server process memory only. It expires automatically and is lost when the server restarts. The key is never saved to your browser, vault, or this preference store.'}
          </p>
        </div>
      )}

      {props.persistenceError && props.sessionByokSupported && (
        <div
          data-session-persistence-error="true"
          className="rounded-md border border-[var(--accent-text,#F59E0B)]/35 bg-[var(--accent-subtle,rgba(245,158,11,0.12))] px-3 py-2 text-[11px] text-[var(--text-primary,#F3F4F6)]"
        >
          Secure credential persistence is unavailable: {props.persistenceError} Keys remain session-only and will not survive an app restart.
        </div>
      )}

      {!props.sessionByokSupported && (
        <div
          data-session-unavailable="true"
          className="rounded-md border border-[var(--accent-text,#F59E0B)]/35 bg-[var(--accent-subtle,rgba(245,158,11,0.12))] px-3 py-2 text-[11px] text-[var(--text-primary,#F3F4F6)]"
        >
          Session-only BYOK is available only in local, single-user deployments.
        </div>
      )}

      <div className={innerClass}>
        {!props.compact && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted,#6B7280)]">Provider</span>
              <select
                data-session-provider-select="true"
                value={props.selectedProviderId}
                onChange={(e) => props.onSelectProvider(e.target.value)}
                className="min-h-10 w-full rounded-md border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-elevated,#1E1E1E)] px-3 py-2 text-[12px] text-[var(--text-primary,#F3F4F6)]"
              >
                <option value="">Choose a provider…</option>
                {props.providers.map((p) => (
                  <option key={`${p.kind}:${p.providerId}`} value={p.providerId}>
                    {p.name} ({p.providerId})
                  </option>
                ))}
              </select>
            </label>

            {selectedProvider && selectedProvider.models.length > 0 && (
              <label className="block space-y-1">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted,#6B7280)]">Model</span>
                <select
                  data-session-model-select="true"
                  value={props.selectedModelId}
                  onChange={(e) => props.onSelectModel(e.target.value)}
                  className="min-h-10 w-full rounded-md border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-elevated,#1E1E1E)] px-3 py-2 text-[12px] text-[var(--text-primary,#F3F4F6)]"
                >
                  {selectedProvider.models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.id}
                      {m.default ? ' (default)' : ''}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}

        {isImage && !props.compact && (
          <div className="rounded-md border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-elevated,#1E1E1E)] px-3 py-2 text-[11px] text-[var(--text-secondary,#9CA3AF)]">
            Session keys are supported for this image provider (credential validation and
            image generation).
          </div>
        )}

        {!selectedProvider ? (
          <div className="text-[12px] text-[var(--text-secondary,#9CA3AF)]">Choose a provider to manage its session key.</div>
        ) : (
          <>
            <div className="space-y-1">
              <label
                htmlFor="session-api-key-input"
                className="text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted,#6B7280)]"
              >
                Session API key
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  id="session-api-key-input"
                  data-session-key-input="true"
                  type="password"
                  name="session-api-key"
                  autoComplete="new-password"
                  spellCheck={false}
                  placeholder="Enter API key"
                  value={props.apiKey}
                  onChange={(e) => props.onChangeApiKey(e.target.value)}
                  disabled={unavailable || busy}
                  className="min-h-10 min-w-[12rem] flex-1 rounded-md border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-elevated,#1E1E1E)] px-3 py-2 text-[12px] text-[var(--text-primary,#F3F4F6)]"
                />
                <button
                  type="button"
                  data-session-save="true"
                  onClick={props.onSave}
                  disabled={!canSave}
                  className="min-h-10 rounded-md border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-elevated,#1E1E1E)] px-3 py-2 text-xs font-medium text-[var(--text-primary,#F3F4F6)] transition-colors hover:bg-[var(--bg-surface,#141414)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {props.saveState === 'saving' ? 'Saving…' : configured ? (persistent ? 'Update secure key' : 'Update session key') : (persistent ? 'Save secure key' : 'Save session key')}
                </button>
                {configured && (
                  <button
                    type="button"
                    data-session-revoke="true"
                    onClick={props.onRevoke}
                    disabled={busy}
                    className="min-h-10 rounded-md border border-[var(--border-subtle,rgba(255,255,255,0.08))] px-3 py-2 text-xs font-medium text-[var(--text-secondary,#9CA3AF)] transition-colors hover:bg-[var(--bg-elevated,#1E1E1E)] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {props.revokeState === 'revoking' ? 'Forgetting…' : (persistent ? 'Forget API key' : 'Revoke session key')}
                  </button>
                )}
              </div>
              <div className="text-[11px] text-[var(--text-muted,#6B7280)]">
                {persistent ? 'Encrypted with the OS keyring. Restored after restart. Never re-displayed.' : 'Stored only in server memory. Lost on restart. Never re-displayed.'}
              </div>
            </div>

            <div
              className="text-[11px]"
              data-session-status={props.status}
              role="status"
              aria-live="polite"
            >
              {props.status === 'loading' && <span className="text-[var(--text-secondary,#9CA3AF)]">Checking session key…</span>}
              {props.status === 'unavailable' && <span className="text-[var(--text-secondary,#9CA3AF)]">Unavailable in this deployment.</span>}
              {props.status === 'error' && <span className="text-[var(--text-primary,#F3F4F6)]">Could not read session key status.</span>}
              {props.status === 'not-configured' && <span className="text-[var(--text-secondary,#9CA3AF)]">Not configured</span>}
              {props.status === 'configured' && (
                <span className="text-[var(--accent-text,#F59E0B)]">
                  {persistent ? 'Configured securely · restored on restart' : 'Configured for this session'}
                  {!persistent && sessionExpiryText(props.expiresAt) ? ` · ${sessionExpiryText(props.expiresAt)}` : ''}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-session-test="true"
                onClick={props.onTest}
                disabled={!canTest}
                title={!configured ? 'Save a session key before testing the connection.' : undefined}
                className="min-h-10 rounded-md border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-elevated,#1E1E1E)] px-3 py-2 text-xs font-medium text-[var(--text-primary,#F3F4F6)] transition-colors hover:bg-[var(--bg-surface,#141414)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                {props.testState === 'testing' ? 'Testing…' : 'Test Connection'}
              </button>
              {!configured && (
                <span className="text-[11px] text-[var(--text-muted,#6B7280)]">Save a session key before testing the connection.</span>
              )}
            </div>

            {/* P2: EXPLICIT reuse of an already-saved related session key. The
                key never leaves server memory; source and target stay separately
                revocable. Hidden when this provider already has its own key. */}
            {!configured && !unavailable && props.reuseSource && props.onReuse && (
              <div className="space-y-1 rounded-md border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-elevated,#1E1E1E)] px-3 py-2">
                <button
                  type="button"
                  data-session-reuse="true"
                  onClick={props.onReuse}
                  disabled={busy || props.reuseState === 'reusing'}
                  className="min-h-10 rounded-md border border-[var(--border-subtle,rgba(255,255,255,0.08))] px-3 py-2 text-xs font-medium text-[var(--text-primary,#F3F4F6)] transition-colors hover:bg-[var(--bg-surface,#141414)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {props.reuseState === 'reusing'
                    ? 'Reusing…'
                    : `Use the ${props.reuseSource.name} session key`}
                </button>
                <div className="text-[11px] text-[var(--text-muted,#6B7280)]">
                  Copies the key already saved for {props.reuseSource.name} inside server memory. It is never sent
                  back to the browser, and either provider can still be revoked separately.
                </div>
              </div>
            )}

            {props.testResult && (
              <div
                data-session-test-result={props.testResult.ok ? 'success' : 'failure'}
                role="status"
                aria-live="polite"
                className={`text-[11px] ${props.testResult.ok ? 'text-[var(--accent-text,#F59E0B)]' : 'text-[var(--text-primary,#F3F4F6)]'}`}
              >
                {props.testResult.ok
                  ? `Credential check passed${props.testResult.model ? ` · ${props.testResult.model}` : ''}${
                      props.testResult.latencyMs !== undefined ? ` · ${props.testResult.latencyMs} ms` : ''
                    }`
                  : `${props.testResult.message ?? 'Connection test failed.'}${
                      props.testResult.code ? ` (${props.testResult.code})` : ''
                    }`}
              </div>
            )}

            {props.notice && (
              <div
                data-session-notice={props.notice.kind}
                role={props.notice.kind === 'error' ? 'alert' : 'status'}
                aria-live={props.notice.kind === 'error' ? 'assertive' : 'polite'}
                className={`rounded-md border px-3 py-2 text-[11px] ${
                  props.notice.kind === 'error'
                    ? 'border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-elevated,#1E1E1E)] text-[var(--text-primary,#F3F4F6)]'
                    : 'border-[var(--accent-text,#F59E0B)]/35 bg-[var(--accent-subtle,rgba(245,158,11,0.12))] text-[var(--text-primary,#F3F4F6)]'
                }`}
              >
                {props.notice.text}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

/**
 * Stateful container: owns one `SessionKeyController` (created lazily, disposed
 * on unmount) and renders its state. `clearKeySignal` increments when the text
 * credential source switches away from session_only, clearing the typed key.
 */
export function SessionKeyPanel({
  network,
  sessionByokSupported,
  providers,
  clearKeySignal = 0,
  compact = false,
  lockedProviderId,
  lockedModelId,
  reuseSource,
  onStatusChange,
}: {
  network: NetworkAdapter;
  sessionByokSupported: boolean;
  providers: SessionKeyProviderOption[];
  clearKeySignal?: number;
  /** Compact in-card mode (AI Settings redesign). */
  compact?: boolean;
  /**
   * Compact mode: the EXACT provider this panel is bound to. The controller
   * initializes from it (never `providers[0]`) and can never drift away from it.
   */
  lockedProviderId?: string;
  /** Compact mode: the card's currently selected model (drives Test Connection). */
  lockedModelId?: string;
  /** P2: explicit server-side reuse source (OpenAI text <-> image). */
  reuseSource?: { providerId: string; name: string };
  /**
   * Notifies the parent card whether a session key is configured (non-secret).
   * `revision` is the controller's non-secret status-settlement counter; it
   * changes on confirmed status reads and successful credential mutations even
   * when the configured boolean stays the same (for example key replacement).
   */
  onStatusChange?: (configured: boolean, revision?: number) => void;
}) {
  const controllerRef = useRef<SessionKeyController | null>(null);
  const controllerMountedRef = useRef(false);
  const controllerDisposalTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  if (controllerRef.current === null) {
    controllerRef.current = new SessionKeyController(
      network,
      providers,
      lockedProviderId ? { providerId: lockedProviderId, modelId: lockedModelId } : undefined
    );
  }
  const controller = controllerRef.current;
  const [state, setState] = useState<SessionKeyState>(controller.getState());

  useEffect(() => {
    controllerMountedRef.current = true;
    if (controllerDisposalTimerRef.current) {
      clearTimeout(controllerDisposalTimerRef.current);
      controllerDisposalTimerRef.current = null;
    }
    const unsubscribe = controller.subscribe(() => setState(controller.getState()));
    return () => {
      controllerMountedRef.current = false;
      unsubscribe();
      if (controllerDisposalTimerRef.current) {
        clearTimeout(controllerDisposalTimerRef.current);
      }
      // StrictMode replays setup -> cleanup -> setup while preserving the ref.
      // Defer disposal so the replay can cancel it; only a genuine unmount
      // actually disposes the controller.
      controllerDisposalTimerRef.current = setTimeout(() => {
        controllerDisposalTimerRef.current = null;
        if (!controllerMountedRef.current) {
          controller.dispose();
        }
      }, 0);
    };
  }, [controller]);

  // Kick off the initial status fetch once.
  useEffect(() => {
    void controller.refreshStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Clear the typed key when the credential source switches away from session_only.
  useEffect(() => {
    if (clearKeySignal > 0) controller.clearTypedKey();
  }, [clearKeySignal, controller]);

  // A locked provider owns its model via the parent card; keep the controller's
  // Test Connection model in sync when the card changes model (no remount).
  useEffect(() => {
    if (lockedProviderId) controller.syncLockedModel(lockedModelId);
  }, [lockedProviderId, lockedModelId, controller]);

  // Surface the non-secret "configured" truth + settlement revision to the parent.
  useEffect(() => {
    if (state.status === 'loading') return;
    onStatusChange?.(state.status === 'configured', state.credentialRevision);
  }, [state.status, state.credentialRevision, onStatusChange]);

  return (
    <SessionKeyPanelView
      sessionByokSupported={sessionByokSupported}
      providers={providers}
      compact={compact}
      selectedProviderId={state.selectedProviderId}
      selectedModelId={state.selectedModelId}
      apiKey={state.apiKey}
      status={state.status}
      storageScope={state.storageScope}
      persistenceError={state.persistenceError}
      expiresAt={state.expiresAt}
      saveState={state.saveState}
      revokeState={state.revokeState}
      testState={state.testState}
      reuseState={state.reuseState}
      reuseSource={reuseSource}
      testResult={state.testResult}
      notice={state.notice}
      onSelectProvider={(id) => controller.selectProvider(id)}
      onSelectModel={(id) => controller.selectModel(id)}
      onChangeApiKey={(v) => controller.setApiKey(v)}
      onSave={() => void controller.save()}
      onRevoke={() => void controller.revoke()}
      onTest={() => void controller.test()}
      onReuse={reuseSource ? () => void controller.reuseFrom(reuseSource.providerId) : undefined}
    />
  );
}
