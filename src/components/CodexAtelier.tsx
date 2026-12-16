import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  BrainCircuit,
  CheckCircle2,
  ChevronDown,
  Image as ImageIcon,
  KeyRound,
  LibraryBig,
  RefreshCw,
  Settings2,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react';
import type { NetworkAdapter } from '../application/adapters/NetworkAdapter';
import type { SettingsAdapter } from '../application/adapters/SettingsAdapter';
import {
  buildAiSelectionRequestOptions,
  getCachedAiSelections,
  hydrateAiSelections,
  type SavedAiSelections,
} from '../application/aiSelection';
import {
  fetchProviderStatusSnapshot,
  type ProviderOperationReadinessView,
} from '../application-ui/providerStatus';
import {
  fetchProviderCatalog,
  type ProviderCatalogView,
} from '../application-ui/providerCatalog';
import {
  fetchSessionKeyStatus,
  type SessionKeyStatusView,
} from '../application-ui/sessionKey';
import {
  resolveImageAssignmentPresentation,
  resolveTextAssignmentPresentation,
  type AssignmentPresentation,
  type AtelierLoadState,
} from '../application-ui/atelierAssignment';
import { ProviderSettings, ProviderStatusError } from '../application-ui/ProviderSettings';
import LivingLibrary from './LivingLibrary';
import { ChatGptSubscriptionPanel } from './ChatGptSubscriptionPanel';
import { getChatGptBridge } from '../platform/desktop/desktopVault';

export type StudioSection = 'assignments' | 'connections' | 'library';
type AssignmentSurface = 'text' | 'image';

const STUDIO_TABS: { id: StudioSection; label: string; description: string }[] = [
  { id: 'assignments', label: 'Assignments', description: 'Effective intelligence and image models' },
  { id: 'library', label: 'Model library', description: 'Discover supported models' },
  { id: 'connections', label: 'Connections', description: 'Credentials, checks and account access' },
];

interface CodexAtelierProps {
  network: NetworkAdapter;
  settings: SettingsAdapter;
  onTextAiRuntimeChanged?: () => void;
}

interface SessionStatusSnapshot {
  ok: boolean;
  status?: number;
  providers?: readonly SessionKeyStatusView[];
  persistence?: { enabled: boolean; error: string | null };
}


function StatusMark({ state }: { state: AssignmentPresentation['readiness'] }) {
  if (state === 'ready') return <CheckCircle2 className="h-4 w-4" aria-hidden="true" />;
  if (state === 'unavailable' || state === 'model_unavailable' || state === 'disconnected') {
    return <TriangleAlert className="h-4 w-4" aria-hidden="true" />;
  }
  if (state === 'loading') return <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />;
  return <ShieldCheck className="h-4 w-4" aria-hidden="true" />;
}

function AssignmentCard({
  surface,
  assignment,
  expanded,
  onConfigure,
  onManageConnections,
}: {
  surface: AssignmentSurface;
  assignment: AssignmentPresentation;
  expanded: boolean;
  onConfigure: (surface: AssignmentSurface) => void;
  onManageConnections: () => void;
}) {
  const isImage = surface === 'image';
  const Icon = isImage ? ImageIcon : BrainCircuit;
  const title = isImage ? 'The Image Atelier' : 'Culinary Intelligence';
  const description = isImage
    ? 'The image provider used for explicitly approved recipe-image generation.'
    : 'The effective text intelligence powering SHISO conversation.';
  const configLabel = expanded ? 'Close assignment controls' : 'Configure assignment';
  const detailsId = `atelier-${surface}-controls`;

  return (
    <article
      data-assignment-surface={surface}
      aria-labelledby={`atelier-${surface}-title`}
      className="min-w-0 overflow-hidden rounded-xl border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-surface,#141414)]"
    >
      <div className="border-b border-[var(--border-subtle,rgba(255,255,255,0.08))] px-4 py-4 sm:px-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-elevated,#1E1E1E)] text-[var(--accent-text,#F59E0B)]">
              <Icon className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--text-muted,#6B7280)]">
                {isImage ? 'Image generation' : 'Text intelligence'}
              </p>
              <h2 id={`atelier-${surface}-title`} className="mt-1 font-serif text-[21px] leading-tight text-[var(--text-primary,#F3F4F6)] sm:text-[23px]">
                {title}
              </h2>
              <p className="mt-1 max-w-prose text-[12px] leading-relaxed text-[var(--text-secondary,#9CA3AF)]">
                {description}
              </p>
            </div>
          </div>
          <span
            data-assignment-status={surface}
            data-readiness={assignment.readiness}
            className="kc-studio-badge shrink-0"
          >
            <StatusMark state={assignment.readiness} />
            {assignment.readinessLabel}
          </span>
        </div>
      </div>

      <div className="space-y-4 px-4 py-4 sm:px-5">
        <div className="min-w-0">
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--text-muted,#6B7280)]">Effective assignment</p>
          <p data-assignment-provider={surface} className="mt-1 break-words text-[16px] font-semibold leading-snug text-[var(--text-primary,#F3F4F6)]">
            {assignment.providerName}
          </p>
          <p data-assignment-model={surface} className="mt-0.5 break-words text-[13px] font-medium leading-relaxed text-[var(--text-secondary,#9CA3AF)]">
            {assignment.modelName}
          </p>
        </div>

        <p data-assignment-readiness-detail={surface} className="text-[12px] leading-relaxed text-[var(--text-secondary,#9CA3AF)]">
          {assignment.readinessDetail}
        </p>

        <dl className="grid grid-cols-1 gap-x-4 gap-y-3 border-t border-[var(--border-subtle,rgba(255,255,255,0.08))] pt-3 sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--text-muted,#6B7280)]">Selection source</dt>
            <dd data-assignment-selection-source={surface} className="mt-0.5 break-words text-[12px] text-[var(--text-primary,#F3F4F6)]">{assignment.selectionSource}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--text-muted,#6B7280)]">Access</dt>
            <dd data-assignment-credential-source={surface} className="mt-0.5 break-words text-[12px] text-[var(--text-primary,#F3F4F6)]">{assignment.credentialSource}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--text-muted,#6B7280)]">Credential persistence</dt>
            <dd data-assignment-persistence={surface} className="mt-0.5 break-words text-[12px] text-[var(--text-primary,#F3F4F6)]">{assignment.credentialPersistence}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--text-muted,#6B7280)]">Pricing</dt>
            <dd data-assignment-pricing={surface} className="mt-0.5 break-words text-[12px] text-[var(--text-primary,#F3F4F6)]">{assignment.pricing}</dd>
          </div>
        </dl>

        <div className="flex flex-col gap-1 border-t border-[var(--border-subtle,rgba(255,255,255,0.08))] pt-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--text-muted,#6B7280)]">Usage</p>
            <p data-assignment-usage={surface} className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-secondary,#9CA3AF)]">{assignment.usage}</p>
          </div>
          {surface === 'text' && assignment.providerId === 'chatgpt-plan' && (
            <button
              type="button"
              onClick={onManageConnections}
              className="inline-flex min-h-10 shrink-0 items-center gap-1.5 text-left text-[12px] font-semibold text-[var(--accent-text,#F59E0B)] hover:underline focus-visible:underline"
            >
              Manage ChatGPT access <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle,rgba(255,255,255,0.08))] pt-3">
          <button
            type="button"
            data-assignment-configure={surface}
            aria-expanded={expanded}
            aria-controls={detailsId}
            onClick={() => onConfigure(surface)}
            className="kc-studio-button kc-studio-button--primary"
          >
            <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
            {configLabel}
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onManageConnections}
            className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-md border border-[var(--border-subtle,rgba(255,255,255,0.08))] px-3 py-2 text-[12px] font-medium text-[var(--text-primary,#F3F4F6)] transition-colors hover:bg-[var(--bg-elevated,#1E1E1E)]"
          >
            <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
            Connection details
          </button>
        </div>
      </div>
    </article>
  );
}

/**
 * AI Studio — the primary assignment and connection workspace.
 *
 * The summary reads existing effective text readiness, catalog selection truth,
 * and provider-scoped credential status. Opening the surface performs only
 * bounded read-only requests; explicit connection probes remain behind user
 * actions in the existing configuration controls.
 */
export function CodexAtelier({ network, settings, onTextAiRuntimeChanged }: CodexAtelierProps) {
  const [section, setSection] = useState<StudioSection>('assignments');
  const [expandedSurface, setExpandedSurface] = useState<AssignmentSurface | null>(null);
  const [chatGptEnabled, setChatGptEnabled] = useState(false);
  const [savedSelections, setSavedSelections] = useState<SavedAiSelections>(() => getCachedAiSelections());
  const [selectionState, setSelectionState] = useState<AtelierLoadState>('loading');
  const [catalog, setCatalog] = useState<ProviderCatalogView | null>(null);
  const [catalogState, setCatalogState] = useState<AtelierLoadState>('loading');
  const [operationReadiness, setOperationReadiness] = useState<ProviderOperationReadinessView | null>(null);
  const [readinessState, setReadinessState] = useState<AtelierLoadState>('loading');
  const [sessionStatus, setSessionStatus] = useState<SessionStatusSnapshot | null>(null);
  const [selectionVersion, setSelectionVersion] = useState(0);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [selectionError, setSelectionError] = useState(false);
  const requestId = useRef(0);

  useEffect(() => {
    const bridge = getChatGptBridge();
    if (!bridge) return;
    let alive = true;
    void bridge.status().then((status) => {
      if (alive) setChatGptEnabled(Boolean(status?.enabled));
    }).catch(() => {
      if (alive) setChatGptEnabled(false);
    });
    return () => { alive = false; };
  }, []);

  const refresh = useCallback(async () => {
    const id = ++requestId.current;
    setSelectionState('loading');
    setCatalogState('loading');
    setReadinessState('loading');
    setSessionStatus(null);
    setSelectionError(false);

    let selections: SavedAiSelections;
    let selectionOptions;
    try {
      selections = await hydrateAiSelections(settings);
      if (id !== requestId.current) return;
      setSavedSelections(selections);
      setSelectionState('ready');
      selectionOptions = await buildAiSelectionRequestOptions(undefined, selections, 'text');
    } catch {
      if (id !== requestId.current) return;
      setSavedSelections(getCachedAiSelections());
      setSelectionState('error');
      setSelectionError(true);
      setReadinessState('error');
      selectionOptions = undefined;
    }

    const [catalogResult, readinessResult, sessionResult] = await Promise.allSettled([
      fetchProviderCatalog(network),
      selectionOptions
        ? fetchProviderStatusSnapshot(network, 'shisoConversation', selectionOptions)
        : Promise.reject(new Error('Text selection is not hydrated.')),
      fetchSessionKeyStatus(network),
    ]);
    if (id !== requestId.current) return;

    if (catalogResult.status === 'fulfilled') {
      setCatalog(catalogResult.value);
      setCatalogState('ready');
    } else {
      setCatalog(null);
      setCatalogState('error');
    }
    if (readinessResult.status === 'fulfilled' && readinessResult.value.readiness) {
      setOperationReadiness(readinessResult.value.readiness);
      setReadinessState('ready');
    } else {
      setOperationReadiness(null);
      setReadinessState('error');
    }
    if (sessionResult.status === 'fulfilled') {
      const result = sessionResult.value;
      setSessionStatus({
        ok: result.ok,
        status: result.ok ? 200 : ('status' in result ? result.status : undefined),
        ...(result.ok ? { providers: result.providers, persistence: result.persistence } : {}),
      });
    } else {
      setSessionStatus({ ok: false, status: 0 });
    }
  }, [network, settings]);

  useEffect(() => {
    void refresh();
    return () => { requestId.current += 1; };
  }, [refresh, selectionVersion, refreshVersion]);

  const textAssignment = resolveTextAssignmentPresentation({
    loadState: selectionState === 'loading' || readinessState === 'loading' || catalogState === 'loading'
      ? 'loading'
      : selectionState === 'error' || readinessState === 'error' || catalogState === 'error'
        ? 'error'
        : 'ready',
    catalog,
    savedSelection: savedSelections.textAi,
    operationReadiness,
  });
  const imageAssignment = resolveImageAssignmentPresentation({
    loadState: selectionState === 'loading' || catalogState === 'loading'
      ? 'loading'
      : selectionState === 'error' || catalogState === 'error'
        ? 'error'
        : 'ready',
    catalog,
    savedSelection: savedSelections.imageAi,
    sessionStatus,
  });

  const refreshAfterChange = useCallback((kind?: 'text' | 'image') => {
    if (kind) setSelectionVersion((version) => version + 1);
    else setRefreshVersion((version) => version + 1);
  }, []);

  const toggleSurface = (surface: AssignmentSurface) => {
    setExpandedSurface((current) => current === surface ? null : surface);
  };

  const sectionTab = (id: StudioSection, label: string, icon: React.ReactNode) => {
    const active = section === id;
    return (
      <button
        key={id}
        type="button"
        role="tab"
        id={`ai-studio-tab-${id}`}
        aria-selected={active}
        aria-controls={`ai-studio-panel-${id}`}
        tabIndex={active ? 0 : -1}
        data-studio-section={id}
        onClick={() => setSection(id)}
        onKeyDown={(event) => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const currentIndex = STUDIO_TABS.findIndex((tab) => tab.id === section);
          const nextIndex = event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? STUDIO_TABS.length - 1
              : (currentIndex + (event.key === 'ArrowRight' ? 1 : STUDIO_TABS.length - 1)) % STUDIO_TABS.length;
          const next = STUDIO_TABS[nextIndex];
          setSection(next.id);
          document.getElementById(`ai-studio-tab-${next.id}`)?.focus();
        }}
        className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-md border px-3 py-2 text-[12px] font-medium transition-colors focus-visible:outline-none ${active
          ? 'border-[var(--accent-text,#F59E0B)] bg-[var(--accent-subtle,rgba(245,158,11,0.12))] text-[var(--text-primary,#F3F4F6)]'
          : 'border-transparent text-[var(--text-secondary,#9CA3AF)] hover:border-[var(--border-subtle,rgba(255,255,255,0.08))] hover:bg-[var(--bg-elevated,#1E1E1E)] hover:text-[var(--text-primary,#F3F4F6)]'}`}
      >
        {icon}<span>{label}</span>
      </button>
    );
  };

  return (
    <section data-codex-atelier="true" className="kc-vault-surface mx-auto max-w-6xl space-y-5 py-5 sm:space-y-6 sm:py-7">
      <header className="flex flex-col gap-4 border-b border-[var(--border-subtle,rgba(255,255,255,0.08))] pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.18em] text-[var(--text-muted,#6B7280)]">
            <BrainCircuit className="h-4 w-4 text-[var(--accent-text,#F59E0B)]" aria-hidden="true" />
            <span>AI Studio</span>
          </div>
          <h1 className="mt-2 font-serif text-[30px] leading-tight tracking-[-0.025em] text-[var(--text-primary,#F3F4F6)] sm:text-[36px]">
            The Codex Atelier
          </h1>
          <p className="mt-1 max-w-3xl text-[13px] leading-relaxed text-[var(--text-secondary,#9CA3AF)]">
            Two independent assignments, one considered workspace. Provider truth and model authority remain server-owned.
          </p>
        </div>
        <button
          type="button"
          data-studio-refresh="true"
          onClick={() => refreshAfterChange()}
          disabled={catalogState === 'loading' || readinessState === 'loading'}
          className="inline-flex min-h-10 shrink-0 items-center justify-center gap-2 rounded-md border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-surface,#141414)] px-3 py-2 text-[12px] font-medium text-[var(--text-primary,#F3F4F6)] transition-colors hover:bg-[var(--bg-elevated,#1E1E1E)] disabled:cursor-wait disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${(catalogState === 'loading' || readinessState === 'loading') ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh status
        </button>
      </header>

      <nav role="tablist" aria-label="AI Studio sections" className="flex flex-wrap gap-1 border-b border-[var(--border-subtle,rgba(255,255,255,0.08))] pb-2">
        {sectionTab('assignments', 'Assignments', <BrainCircuit className="h-3.5 w-3.5" aria-hidden="true" />)}
        {sectionTab('library', 'Model library', <LibraryBig className="h-3.5 w-3.5" aria-hidden="true" />)}
        {sectionTab('connections', 'Connections', <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />)}
      </nav>

      {selectionError && (
        <div role="status" data-selection-readiness-error="true" className="rounded-md border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-surface,#141414)] px-3 py-2 text-[12px] leading-relaxed text-[var(--text-secondary,#9CA3AF)]">
          Saved assignment preferences could not be read. AI Studio will not describe a default assignment until the read succeeds.
        </div>
      )}

      {section === 'assignments' && (
        <div role="tabpanel" id="ai-studio-panel-assignments" aria-labelledby="ai-studio-tab-assignments" data-studio-panel="assignments" className="space-y-4">
          <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-2">
            <AssignmentCard
              surface="text"
              assignment={textAssignment}
              expanded={expandedSurface === 'text'}
              onConfigure={toggleSurface}
              onManageConnections={() => setSection('connections')}
            />
            <AssignmentCard
              surface="image"
              assignment={imageAssignment}
              expanded={expandedSurface === 'image'}
              onConfigure={toggleSurface}
              onManageConnections={() => setSection('connections')}
            />
          </div>

          {expandedSurface && (
            <section
              id={`atelier-${expandedSurface}-controls`}
              role="region"
              aria-label={`${expandedSurface === 'text' ? 'Culinary Intelligence' : 'The Image Atelier'} assignment controls`}
              data-assignment-controls={expandedSurface}
              className="min-w-0 rounded-xl border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-surface,#141414)] p-3 sm:p-4"
            >
              <ProviderSettings
                network={network}
                settings={settings}
                focus={expandedSurface}
                onTextAiRuntimeChanged={onTextAiRuntimeChanged}
                onSurfaceRuntimeChanged={refreshAfterChange}
                onConnectionTestSettled={refreshAfterChange}
              />
            </section>
          )}

          <p className="flex items-start gap-2 border-l-2 border-[var(--accent-text,#F59E0B)]/50 pl-3 text-[11px] leading-relaxed text-[var(--text-secondary,#9CA3AF)]">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent-text,#F59E0B)]" aria-hidden="true" />
            Assignment preferences remain independent. Opening AI Studio performs no inference or image generation; paid image work keeps its separate quote and confirmation flow.
          </p>
        </div>
      )}

      {section === 'library' && (
        <div role="tabpanel" id="ai-studio-panel-library" aria-labelledby="ai-studio-tab-library" data-studio-panel="library" className="min-w-0">
          <LivingLibrary network={network} />
        </div>
      )}

      {section === 'connections' && (
        <div role="tabpanel" id="ai-studio-panel-connections" aria-labelledby="ai-studio-tab-connections" data-studio-panel="connections" className="space-y-5">
          <header className="max-w-3xl space-y-1">
            <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--text-muted,#6B7280)]">Provider and account access</p>
            <h2 className="font-serif text-[23px] text-[var(--text-primary,#F3F4F6)]">Connections &amp; credentials</h2>
            <p className="text-[12px] leading-relaxed text-[var(--text-secondary,#9CA3AF)]">
              Manage user-selected assignments, provider-scoped credentials, explicit checks and supported native account access. Secrets are never shown again after entry.
            </p>
          </header>
          <ProviderSettings
            network={network}
            settings={settings}
            focus="all"
            onTextAiRuntimeChanged={onTextAiRuntimeChanged}
            onSurfaceRuntimeChanged={refreshAfterChange}
            onConnectionTestSettled={refreshAfterChange}
          />
          <details data-chatgpt-connection-details="true" className="rounded-xl border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-surface,#141414)] px-4 sm:px-5">
            <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 text-[13px] font-semibold text-[var(--text-primary,#F3F4F6)] focus-visible:outline-none">
              <span className="flex items-center gap-2"><KeyRound className="h-4 w-4 text-[var(--accent-text,#F59E0B)]" aria-hidden="true" /> Native ChatGPT subscription</span>
              <ChevronDown className="h-4 w-4 text-[var(--text-secondary,#9CA3AF)]" aria-hidden="true" />
            </summary>
            <div className="border-t border-[var(--border-subtle,rgba(255,255,255,0.08))] py-4">
              {chatGptEnabled
                ? <ChatGptSubscriptionPanel network={network} settings={settings} onTextAiRuntimeChanged={onTextAiRuntimeChanged} onSelectionChanged={() => refreshAfterChange('text')} />
                : <p data-native-chatgpt-unavailable="true" className="text-[12px] leading-relaxed text-[var(--text-secondary,#9CA3AF)]">The native ChatGPT subscription bridge is not available in this runtime. Other supported provider and credential controls remain available above.</p>}
            </div>
          </details>
        </div>
      )}
    </section>
  );
}
