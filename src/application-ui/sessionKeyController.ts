/**
 * The Kitchen Codex — Session Credentials controller (BYOK-5E).
 *
 * Platform-neutral, DOM-free state machine behind the SessionKeyPanel. It owns
 * the async orchestration (status / save / revoke / test) with STRICT ordering:
 *
 *   - PROVIDER GENERATION: bumped on provider switch + dispose. A completion is
 *     ignored unless the provider generation + providerId still match (closes
 *     cross-provider staleness and the A -> B -> A case).
 *   - OPERATION EPOCH: a monotonic counter bumped at the START of every
 *     state-affecting operation (refreshStatus / save / revoke / test) and on
 *     provider switch + dispose. A completion may update state ONLY while its
 *     captured epoch is still the current one, so NEWER USER INTENT ALWAYS WINS:
 *       save -> revoke  : the revoke supersedes the save.
 *       test -> revoke  : the revoke supersedes the test result.
 *       save#1 -> save#2: save#1 cannot clear save#2's key or state.
 *       refresh#1 -> refresh#2: refresh#1 cannot overwrite refresh#2.
 *       VERSION_CONFLICT refresh -> newer op: the newer op wins.
 *   - BUSY-STATE LIFECYCLE: each operation start resets the transient busy/result
 *     fields (its own busy flag is then set), so a stale completion can never
 *     clear a newer busy state nor restore a stale one.
 *
 * VERSION ISOLATION:
 *   - The opaque rotation version is stored WITH its providerId and is applied
 *     only after the operation epoch check passes; a stale status can never
 *     resurrect an obsolete version. It is never persisted.
 *
 * SECRET HYGIENE:
 *   - The typed key lives only in this in-memory state; it is cleared after a
 *     successful save, on revoke, on provider switch, on credential-source switch
 *     (`clearTypedKey`), and on dispose. It is never cached module-globally.
 */

import type { NetworkAdapter } from '../application/adapters/NetworkAdapter';
import {
  fetchSessionKeyStatus,
  reuseSessionKey,
  revokeSessionKey,
  saveSessionKey,
  testProviderConnection,
  type ConnectionTestView,
  type ProviderKind,
} from './sessionKey';

export interface SessionKeyProviderOption {
  providerId: string;
  name: string;
  kind: ProviderKind;
  models: { id: string; default: boolean }[];
}

/**
 * A provider the controller is HARD-LOCKED to (compact in-card mode). When set,
 * the controller NEVER initializes from `providers[0]`, NEVER drifts to another
 * provider via `selectProvider`, and owns its model via the parent card. This
 * closes the compact-panel bug where the visible card could say OpenRouter while
 * the controller targeted Gemini (element zero of the surface provider list).
 */
export interface SessionKeyLockedProvider {
  providerId: string;
  modelId?: string;
}

export type SessionKeyStatusState = 'loading' | 'unavailable' | 'not-configured' | 'configured' | 'error';
export interface SessionKeyNotice {
  kind: 'error' | 'success';
  text: string;
}

export interface SessionKeyState {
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
  /** P2 explicit cross-surface credential reuse (OpenAI text <-> image). */
  reuseState: 'idle' | 'reusing';
  testResult?: ConnectionTestView;
  notice?: SessionKeyNotice;
  /**
   * Non-secret monotonic counter of confirmed credential status settlements.
   * Bumped when an authoritative status read applies or a successful mutation
   * settles (including when confirmation fails) so consumers can refresh even
   * when the configured boolean is unchanged. Carries no secret material.
   */
  credentialRevision: number;
}

/** The non-secret status patch + version produced by a status read. */
interface StatusRead {
  patch: Partial<SessionKeyState>;
  version: string | null;
}

function defaultModelFor(providers: SessionKeyProviderOption[], providerId: string): string {
  const provider = providers.find((p) => p.providerId === providerId);
  if (!provider || provider.models.length === 0) return '';
  return provider.models.find((m) => m.default)?.id ?? provider.models[0].id;
}

export class SessionKeyController {
  private state: SessionKeyState;
  private readonly listeners = new Set<() => void>();
  /** Provider identity generation; bumped on provider switch + dispose. */
  private generation = 0;
  /** Monotonic operation epoch; bumped at every operation start + switch + dispose. */
  private operationEpoch = 0;
  private disposed = false;
  /** The rotation version WITH the exact provider it belongs to (never shared). */
  private version: { providerId: string; version: string } | null = null;
  /** When non-null, the controller is hard-locked to this exact provider. */
  private readonly lockedProviderId: string | null;

  constructor(
    private readonly network: NetworkAdapter,
    private readonly providers: SessionKeyProviderOption[],
    lockedProvider?: SessionKeyLockedProvider
  ) {
    this.lockedProviderId = lockedProvider?.providerId ?? null;
    // Locked mode binds to the EXPLICIT provider; legacy mode keeps providers[0].
    // Provider ordering is NEVER trusted for a locked compact panel.
    const initialProviderId = this.lockedProviderId ?? providers[0]?.providerId ?? '';
    const explicitModel = this.lockedProviderId ? lockedProvider?.modelId : undefined;
    this.state = {
      selectedProviderId: initialProviderId,
      selectedModelId: explicitModel || defaultModelFor(providers, initialProviderId),
      apiKey: '',
      status: 'loading',
      saveState: 'idle',
      revokeState: 'idle',
      testState: 'idle',
      reuseState: 'idle',
      credentialRevision: 0,
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getState = (): SessionKeyState => this.state;

  private setState(patch: Partial<SessionKeyState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  /**
   * Begins a state-affecting operation: bumps the operation epoch, resets the
   * transient busy/result fields, applies the operation's own patch, and returns
   * the new epoch. A later operation bumps the epoch again and supersedes this one.
   */
  private beginOperation(patch: Partial<SessionKeyState>): number {
    this.operationEpoch += 1;
    this.setState({
      saveState: 'idle',
      revokeState: 'idle',
      testState: 'idle',
      reuseState: 'idle',
      testResult: undefined,
      notice: undefined,
      ...patch,
    });
    return this.operationEpoch;
  }

  /**
   * True only when a completion still belongs to the active provider, its
   * generation, AND the current operation epoch.
   */
  private isCurrentOp(epoch: number, generation: number, providerId: string): boolean {
    return (
      !this.disposed &&
      epoch === this.operationEpoch &&
      generation === this.generation &&
      providerId === this.state.selectedProviderId
    );
  }

  /** A status read that could not confirm configured/unconfigured is not a success. */
  private isUnconfirmedStatus(status: StatusRead): boolean {
    return status.patch.status === 'error' || status.patch.status === 'unavailable';
  }

  /** Reads status WITHOUT mutating version/state (caller applies after epoch check). */
  private async readStatus(providerId: string): Promise<StatusRead> {
    const res = await fetchSessionKeyStatus(this.network);
    if (res.ok === false) {
      return { patch: { status: res.status === 503 ? 'unavailable' : 'error', expiresAt: undefined }, version: null };
    }
    const row = res.providers.find((p) => p.providerId === providerId);
    if (row && row.configured) {
      return { patch: { status: 'configured', storageScope: row.storageScope, expiresAt: row.expiresAt }, version: row.version ?? null };
    }
    return { patch: { status: 'not-configured', storageScope: row?.storageScope, expiresAt: undefined }, version: null };
  }

  selectProvider(providerId: string): void {
    // A locked (compact) controller can NEVER drift to another provider.
    if (this.lockedProviderId) return;
    if (!providerId || providerId === this.state.selectedProviderId) return;
    // Invalidate ALL in-flight work (generation + epoch); reset version +
    // transient state; clear any typed key so it cannot leak across providers.
    this.generation += 1;
    this.operationEpoch += 1;
    this.version = null;
    this.setState({
      selectedProviderId: providerId,
      selectedModelId: defaultModelFor(this.providers, providerId),
      apiKey: '',
      status: 'loading',
      storageScope: undefined,
      persistenceError: null,
      expiresAt: undefined,
      saveState: 'idle',
      revokeState: 'idle',
      testState: 'idle',
      reuseState: 'idle',
      testResult: undefined,
      notice: undefined,
    });
    void this.refreshStatus();
  }

  selectModel(modelId: string): void {
    // A locked (compact) controller's model is owned by the parent card.
    if (this.lockedProviderId) return;
    this.setState({ selectedModelId: modelId });
  }

  /**
   * Applies the parent card's currently-selected model to a locked controller.
   * Used when the card changes model WITHIN the same locked provider (no
   * remount). A stale test result is cleared because it belonged to the prior
   * model. Never changes the provider and never triggers a provider call.
   */
  syncLockedModel(modelId: string | undefined): void {
    if (!this.lockedProviderId) return;
    // An empty/absent card model means "provider default" — resolve it for the
    // LOCKED provider (never another provider's default).
    const resolved = modelId || defaultModelFor(this.providers, this.lockedProviderId);
    if (this.state.selectedModelId === resolved) return;
    this.setState({ selectedModelId: resolved, testResult: undefined });
  }

  setApiKey(value: string): void {
    this.setState({ apiKey: value });
  }

  /**
   * Clears the typed key + session-specific transient state WITHOUT touching the
   * server-side stored key. Used when the credential source switches away from
   * session_only (and by the component on unmount).
   */
  clearTypedKey(): void {
    if (!this.state.apiKey && !this.state.testResult && !this.state.notice) return;
    this.setState({ apiKey: '', testResult: undefined, notice: undefined });
  }

  /** Fetches status for the active provider (provider + epoch bound). */
  async refreshStatus(): Promise<void> {
    const generation = this.generation;
    const providerId = this.state.selectedProviderId;
    if (!providerId) return;
    const epoch = this.beginOperation({ status: 'loading' });
    let result: StatusRead;
    try {
      result = await this.readStatus(providerId);
    } catch {
      if (!this.isCurrentOp(epoch, generation, providerId)) return;
      this.setState({ status: 'error', expiresAt: undefined });
      return;
    }
    if (!this.isCurrentOp(epoch, generation, providerId)) return;
    this.version = result.version ? { providerId, version: result.version } : null;
    this.setState({
      ...result.patch,
      credentialRevision: this.state.credentialRevision + 1,
    });
  }

  /** Saves/rotates the active provider's session key. */
  async save(): Promise<void> {
    const generation = this.generation;
    const providerId = this.state.selectedProviderId;
    const apiKey = this.state.apiKey;
    if (!providerId || !apiKey.trim()) return;
    const epoch = this.beginOperation({ saveState: 'saving' });
    const expectedVersion =
      this.version && this.version.providerId === providerId ? this.version.version : undefined;
    let res: Awaited<ReturnType<typeof saveSessionKey>>;
    try {
      res = await saveSessionKey(this.network, providerId, apiKey, expectedVersion);
    } catch {
      if (!this.isCurrentOp(epoch, generation, providerId)) return;
      this.setState({
        saveState: 'idle',
        notice: { kind: 'error', text: 'Could not save the session key. Check the connection and try again.' },
      });
      return;
    }
    // STALE completion: never clear a (possibly newer) key or mutate state.
    if (!this.isCurrentOp(epoch, generation, providerId)) return;
    if (res.ok) {
      let status: StatusRead;
      try {
        status = await this.readStatus(providerId);
      } catch {
        if (!this.isCurrentOp(epoch, generation, providerId)) return;
        this.setState({
          status: 'error',
          saveState: 'idle',
          credentialRevision: this.state.credentialRevision + 1,
          notice: { kind: 'error', text: 'The key was sent, but the session status could not be confirmed. Refresh and try again.' },
        });
        return;
      }
      if (!this.isCurrentOp(epoch, generation, providerId)) return;
      this.version = status.version ? { providerId, version: status.version } : null;
      if (this.isUnconfirmedStatus(status)) {
        this.setState({
          ...status.patch,
          saveState: 'idle',
          credentialRevision: this.state.credentialRevision + 1,
          notice: { kind: 'error', text: 'The key was sent, but the session status could not be confirmed. Refresh and try again.' },
        });
        return;
      }
      this.setState({
        ...status.patch,
        apiKey: '',
        saveState: 'idle',
        credentialRevision: this.state.credentialRevision + 1,
        notice: { kind: 'success', text: 'Session key saved. It is stored only in server memory.' },
      });
      return;
    }
    if (res.code === 'VERSION_CONFLICT') {
      let status: StatusRead;
      try {
        status = await this.readStatus(providerId);
      } catch {
        if (!this.isCurrentOp(epoch, generation, providerId)) return;
        this.setState({
          status: 'error',
          saveState: 'idle',
          notice: { kind: 'error', text: 'The session key changed. Refresh the status and try again.' },
        });
        return;
      }
      if (!this.isCurrentOp(epoch, generation, providerId)) return;
      this.version = status.version ? { providerId, version: status.version } : null;
      this.setState({
        ...status.patch,
        saveState: 'idle',
        credentialRevision: this.state.credentialRevision + 1,
        notice: { kind: 'error', text: 'The session key changed. Refresh the status and try again.' },
      });
      return;
    }
    // A failed (non-conflict) save keeps the typed key for explicit retry.
    this.setState({
      saveState: 'idle',
      notice: { kind: 'error', text: res.message ?? 'Could not save the session key.' },
    });
  }

  /**
   * P2: explicitly reuse a live session key from an EXACT related provider (the
   * OpenAI text/image pair). The server copies within memory; the key never
   * reaches this client. Never automatic; only a user action calls this.
   */
  async reuseFrom(fromProviderId: string): Promise<void> {
    const generation = this.generation;
    const providerId = this.state.selectedProviderId;
    if (!providerId || !fromProviderId || fromProviderId === providerId) return;
    const epoch = this.beginOperation({ reuseState: 'reusing' });
    const expectedVersion =
      this.version && this.version.providerId === providerId ? this.version.version : undefined;
    let res: Awaited<ReturnType<typeof reuseSessionKey>>;
    try {
      res = await reuseSessionKey(this.network, fromProviderId, providerId, expectedVersion);
    } catch {
      if (!this.isCurrentOp(epoch, generation, providerId)) return;
      this.setState({
        reuseState: 'idle',
        notice: { kind: 'error', text: 'Could not reuse the session key. Check the connection and try again.' },
      });
      return;
    }
    if (!this.isCurrentOp(epoch, generation, providerId)) return;
    if (!res.ok) {
      const text =
        res.code === 'SESSION_CREDENTIAL_MISSING'
          ? 'No session key is saved for Text AI OpenAI yet. Save one there first, or enter a key here.'
          : res.code === 'VERSION_CONFLICT'
          ? 'This session key changed. Refresh and try again.'
          : res.message ?? 'Could not reuse the session key.';
      this.setState({ reuseState: 'idle', notice: { kind: 'error', text } });
      return;
    }
    let status: StatusRead;
    try {
      status = await this.readStatus(providerId);
    } catch {
      if (!this.isCurrentOp(epoch, generation, providerId)) return;
      this.setState({
        status: 'error',
        reuseState: 'idle',
        credentialRevision: this.state.credentialRevision + 1,
        notice: {
          kind: 'error',
          text: 'The key was reused, but the session status could not be confirmed. Refresh and try again.',
        },
      });
      return;
    }
    if (!this.isCurrentOp(epoch, generation, providerId)) return;
    this.version = status.version ? { providerId, version: status.version } : null;
    if (this.isUnconfirmedStatus(status)) {
      this.setState({
        ...status.patch,
        reuseState: 'idle',
        credentialRevision: this.state.credentialRevision + 1,
        notice: {
          kind: 'error',
          text: 'The key was reused, but the session status could not be confirmed. Refresh and try again.',
        },
      });
      return;
    }
    this.setState({
      ...status.patch,
      apiKey: '',
      reuseState: 'idle',
      credentialRevision: this.state.credentialRevision + 1,
      notice: { kind: 'success', text: 'Session key reused for this provider. It is stored only in server memory.' },
    });
  }

  /** Revokes the active provider's session key. */
  async revoke(): Promise<void> {
    const generation = this.generation;
    const providerId = this.state.selectedProviderId;
    if (!providerId) return;
    const epoch = this.beginOperation({ revokeState: 'revoking' });
    let res: Awaited<ReturnType<typeof revokeSessionKey>>;
    try {
      res = await revokeSessionKey(this.network, providerId);
    } catch {
      if (!this.isCurrentOp(epoch, generation, providerId)) return;
      this.setState({
        revokeState: 'idle',
        notice: { kind: 'error', text: 'Could not revoke the session key. Check the connection and try again.' },
      });
      return;
    }
    if (!this.isCurrentOp(epoch, generation, providerId)) return;
    // Revoke always clears the typed key + result, and NEVER switches source.
    let status: StatusRead;
    try {
      status = await this.readStatus(providerId);
    } catch {
      if (!this.isCurrentOp(epoch, generation, providerId)) return;
      this.setState({
        status: 'error',
        apiKey: '',
        testResult: undefined,
        revokeState: 'idle',
        ...(res.ok ? { credentialRevision: this.state.credentialRevision + 1 } : {}),
        notice: res.ok
          ? { kind: 'error', text: 'The revoke request completed, but the session status could not be confirmed. Refresh and try again.' }
          : { kind: 'error', text: res.message ?? 'Could not revoke the session key.' },
      });
      return;
    }
    if (!this.isCurrentOp(epoch, generation, providerId)) return;
    this.version = status.version ? { providerId, version: status.version } : null;
    if (this.isUnconfirmedStatus(status)) {
      this.setState({
        ...status.patch,
        apiKey: '',
        testResult: undefined,
        revokeState: 'idle',
        ...(res.ok ? { credentialRevision: this.state.credentialRevision + 1 } : {}),
        notice: res.ok
          ? { kind: 'error', text: 'The revoke request completed, but the session status could not be confirmed. Refresh and try again.' }
          : { kind: 'error', text: res.message ?? 'Could not revoke the session key.' },
      });
      return;
    }
    this.setState({
      ...status.patch,
      apiKey: '',
      testResult: undefined,
      revokeState: 'idle',
      credentialRevision: this.state.credentialRevision + 1,
      notice: res.ok
        ? { kind: 'success', text: 'Session key revoked.' }
        : { kind: 'error', text: res.message ?? 'Could not revoke the session key.' },
    });
  }

  /** Runs an explicit session-credential connection test for the active provider. */
  async test(): Promise<void> {
    const generation = this.generation;
    const provider = this.providers.find((p) => p.providerId === this.state.selectedProviderId);
    if (!provider) return;
    const providerId = provider.providerId;
    const epoch = this.beginOperation({ testState: 'testing' });
    let res: ConnectionTestView;
    try {
      res = await testProviderConnection(this.network, {
        providerId,
        kind: provider.kind,
        modelId: this.state.selectedModelId || undefined,
        credentialSource: 'session_only',
      });
    } catch {
      if (!this.isCurrentOp(epoch, generation, providerId)) return;
      this.setState({
        testState: 'idle',
        testResult: {
          ok: false,
          providerId,
          code: 'NETWORK_ERROR',
          message: 'Connection test could not be completed. Check the connection and try again.',
        },
      });
      return;
    }
    if (!this.isCurrentOp(epoch, generation, providerId)) return;
    this.setState({ testState: 'idle', testResult: res });
  }

  /** Invalidates in-flight work and clears the typed key (unmount safety). */
  dispose(): void {
    this.disposed = true;
    this.generation += 1;
    this.operationEpoch += 1;
    this.state = { ...this.state, apiKey: '', testResult: undefined, notice: undefined, reuseState: 'idle' };
    this.listeners.clear();
  }
}
