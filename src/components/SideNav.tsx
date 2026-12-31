import React from 'react';
import {
  LayoutGrid,
  Table2,
  CalendarDays,
  ShoppingCart,
  Palette,
  BrainCircuit,
  FolderOpen,
  Star,
  Globe2,
  Plus,
} from 'lucide-react';
import { KitchenCodexMark } from './BrandMark';
import { ShisoAvatar } from './ShisoAvatar';
import { VaultSyncStatus } from '../types';
import { describeVaultConnection } from '../core/vaultConnection';

interface SideNavProps {
  activeTab: 'grid' | 'dataview' | 'mealplan' | 'shopping' | 'themes' | 'providers';
  setActiveTab: (tab: 'grid' | 'dataview' | 'mealplan' | 'shopping' | 'themes' | 'providers') => void;
  vaultView?: 'all' | 'favorites';
  setVaultView?: (view: 'all' | 'favorites') => void;
  vaultStatus: VaultSyncStatus;
  /** The recipe count of the single active Recipe Vault. */
  recipeCount: number;
  /** The count of non-recipe vault notes. Labelled as notes, never as recipes. */
  noteCount: number;
  /** Re-authorises a remembered Vault. Invoked from a user gesture. */
  onReconnectVault: () => void;
  onOpenConnectVaultModal: () => void;
  onOpenNewRecipeModal: () => void;
  onOpenRecipeGrabber: () => void;
  onOpenVaultIntelligence: () => void;
  /** Keeps Vault Intelligence visibly active while the full-page workspace is open. */
  vaultIntelligenceActive?: boolean;
  /** Keeps the Recipe Grabber visibly active while its full-page workspace is open. */
  recipeGrabberActive?: boolean;
  legacyRecipeCount?: number;
  onShisoOpen: () => void;
  /** C1.7: opens the full-page SHISO workspace. Falls back to compact chat. */
  onOpenShisoWorkspace?: () => void;
  /** Keeps the underlying primary navigation state truthful while SHISO is open. */
  shisoActive?: boolean;
  onFavorites: () => void;
}

const navItem = (active: boolean) =>
  `flex min-h-[44px] w-full items-center gap-3 whitespace-nowrap rounded-lg border px-3 py-2 text-left text-[15px] font-medium leading-5 transition-colors duration-[140ms] ${
    active
      ? 'border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--accent-subtle,rgba(245,158,11,0.12))] text-[var(--text-primary,#F3F4F6)]'
      : 'border-transparent text-[var(--text-secondary,#9CA3AF)] hover:bg-[var(--bg-elevated,#1E1E1E)] hover:text-[var(--text-primary,#F3F4F6)]'
  }`;

export function SideNav({
  activeTab,
  setActiveTab,
  vaultView = 'all',
  setVaultView,
  vaultStatus,
  recipeCount,
  noteCount,
  onReconnectVault,
  onOpenConnectVaultModal,
  onOpenNewRecipeModal,
  onOpenRecipeGrabber,
  onOpenVaultIntelligence,
  vaultIntelligenceActive = false,
  recipeGrabberActive = false,
  legacyRecipeCount = 0,
  onShisoOpen,
  onOpenShisoWorkspace,
  shisoActive = false,
  onFavorites,
}: SideNavProps) {
  // A remembered Vault that still needs the browser's permission must be
  // surfaced explicitly (UD-2A.2) — never silently replaced by the starter
  // Vault as though it were the user's own data.
  const connectionState = vaultStatus.connectionState ?? (vaultStatus.isConnected ? 'connected' : 'starter');
  const needsReconnect = connectionState === 'reauthorization_required' || connectionState === 'permission_denied';
  const isLiveVault = vaultStatus.isConnected && vaultStatus.accessType === 'filesystem_api';
  const described = describeVaultConnection({
    state: connectionState,
    recipeCount,
    noteCount,
    rememberedVaultName: vaultStatus.rememberedVaultName,
  });
  const statusLine = needsReconnect
    ? described.label
    : vaultStatus.isConnected
      ? `${isLiveVault ? 'Vault linked' : 'Recipes loaded'} · ${recipeCount} ${recipeCount === 1 ? 'recipe' : 'recipes'}${
          noteCount > 0 ? ` · ${noteCount} ${noteCount === 1 ? 'note' : 'notes'}` : ''
        }`
      : `Starter cookbook · ${recipeCount} ${recipeCount === 1 ? 'recipe' : 'recipes'}`;
  const navActive = (condition: boolean) => !vaultIntelligenceActive && !recipeGrabberActive && condition;
  const statusTone = needsReconnect
    ? 'text-[var(--text-primary,#F3F4F6)]'
    : vaultStatus.isConnected
      ? 'text-[var(--accent-text,#F59E0B)]'
      : 'text-[var(--text-secondary,#9CA3AF)]';

  return (
    <aside className="kc-app-rail sticky top-0 hidden h-screen shrink-0 flex-col border-r border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-header,#111111)] lg:flex">
      <div className="flex items-center gap-3 border-b border-[var(--border-subtle,rgba(255,255,255,0.08))] px-4 py-4">
        <KitchenCodexMark size={40} decorative className="shrink-0" />
        <div className="min-w-0">
          <div className="font-serif text-xl font-semibold leading-tight text-[var(--text-primary,#F3F4F6)]">The Kitchen Codex</div>
          <div className="text-[10px] uppercase tracking-[0.18em] text-[var(--text-secondary,#9CA3AF)]">My Recipe Vault</div>
        </div>
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-3" aria-label="Primary">
        <div className="px-3 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-[0.18em] text-[var(--text-secondary,#9CA3AF)]">Library</div>
        <button
          id="nav-recipe-vault"
          aria-current={navActive(activeTab === 'grid' && vaultView === 'all') ? 'page' : undefined}
          className={navItem(navActive(activeTab === 'grid' && vaultView === 'all'))}
          onClick={() => {
            setVaultView?.('all');
            setActiveTab('grid');
          }}
        >
          <LayoutGrid className="h-5 w-5 shrink-0" strokeWidth={1.75} aria-hidden="true" /> My Recipe Vault
        </button>
        <button
          id="nav-favorites"
          aria-current={navActive(vaultView === 'favorites' && activeTab === 'grid') ? 'page' : undefined}
          className={navItem(navActive(vaultView === 'favorites' && activeTab === 'grid'))}
          onClick={() => {
            setVaultView?.('favorites');
            setActiveTab('grid');
          }}
        >
          <Star className="h-5 w-5 shrink-0" strokeWidth={1.75} aria-hidden="true" /> Favorites
        </button>
        <button id="nav-dataview-table" aria-current={navActive(activeTab === 'dataview') ? 'page' : undefined} className={navItem(navActive(activeTab === 'dataview'))} onClick={() => setActiveTab('dataview')}>
          <Table2 className="h-5 w-5 shrink-0" strokeWidth={1.75} aria-hidden="true" /> Recipe Index
        </button>
        <div className="px-3 pb-1 pt-4 text-[10px] font-semibold uppercase tracking-[0.18em] text-[var(--text-secondary,#9CA3AF)]">Kitchen</div>
        <button id="nav-meal-planner" aria-current={navActive(activeTab === 'mealplan') ? 'page' : undefined} className={navItem(navActive(activeTab === 'mealplan'))} onClick={() => setActiveTab('mealplan')}>
          <CalendarDays className="h-5 w-5 shrink-0" strokeWidth={1.75} aria-hidden="true" /> Meal Planner
        </button>
        <button id="nav-shopping-list" aria-current={navActive(activeTab === 'shopping') ? 'page' : undefined} className={navItem(navActive(activeTab === 'shopping'))} onClick={() => setActiveTab('shopping')}>
          <ShoppingCart className="h-5 w-5 shrink-0" strokeWidth={1.75} aria-hidden="true" /> Shopping List
        </button>

        <div className="px-3 pb-1 pt-4 text-[10px] font-semibold uppercase tracking-[0.18em] text-[var(--text-secondary,#9CA3AF)]">AI &amp; Companion</div>
        <button id="nav-ai-studio" aria-current={navActive(activeTab === 'providers') ? 'page' : undefined} className={navItem(navActive(activeTab === 'providers'))} onClick={() => setActiveTab('providers')}>
          <BrainCircuit className="h-5 w-5 shrink-0" strokeWidth={1.75} aria-hidden="true" /> AI Studio
        </button>
        <button
          id="nav-chat-with-shiso"
          onClick={onOpenShisoWorkspace ?? onShisoOpen}
          aria-label="Chat with SHISO"
          aria-current={navActive(shisoActive) ? 'page' : undefined}
          className={navItem(navActive(shisoActive))}
        >
          <ShisoAvatar form="compact" state="idle" className="kc-shiso-nav-avatar" /> Chat with SHISO
        </button>
        <button
          id="nav-vault-intelligence"
          aria-current={vaultIntelligenceActive ? 'page' : undefined}
          className={navItem(vaultIntelligenceActive)}
          onClick={onOpenVaultIntelligence}
        >
          <BrainCircuit className="h-5 w-5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          <span className="min-w-0 flex-1 whitespace-nowrap">Vault Intelligence</span>
          {legacyRecipeCount > 0 && (
            <span className="ml-auto inline-flex h-5 min-w-[22px] shrink-0 items-center justify-center rounded-full bg-[var(--accent,#F59E0B)] px-1.5 text-[10px] font-bold leading-none text-[var(--accent-contrast,#0C0C0C)]">
              {legacyRecipeCount}
            </span>
          )}
        </button>

        <div className="px-3 pb-1 pt-4 text-[10px] font-semibold uppercase tracking-[0.18em] text-[var(--text-secondary,#9CA3AF)]">Tools</div>
        <button id="nav-themes" aria-current={navActive(activeTab === 'themes') ? 'page' : undefined} className={navItem(navActive(activeTab === 'themes'))} onClick={() => setActiveTab('themes')}>
          <Palette className="h-5 w-5 shrink-0" strokeWidth={1.75} aria-hidden="true" /> Themes
        </button>
        <button className={navItem(false)} onClick={onOpenConnectVaultModal}>
          <FolderOpen className="h-5 w-5 shrink-0" strokeWidth={1.75} aria-hidden="true" /> Vault Settings
        </button>
        <button className={navItem(false)} onClick={onOpenNewRecipeModal}>
          <Plus className="h-5 w-5 shrink-0 text-[var(--accent-text,#F59E0B)]" strokeWidth={1.75} aria-hidden="true" /> New Recipe
        </button>
        <button
          id="nav-recipe-grabber"
          aria-current={recipeGrabberActive ? 'page' : undefined}
          className={navItem(recipeGrabberActive)}
          onClick={onOpenRecipeGrabber}
        >
          <Globe2 className="h-5 w-5 shrink-0" strokeWidth={1.75} aria-hidden="true" /> Grab from Web
        </button>
      </nav>

      {/* Vault status. The quantity is always the RECIPE count — the same total
          the header strip and the gallery heading report. A note count is
          reported separately, and only when there are notes, so the two are
          never conflated (UD-2A.2). */}
      <div id="sidenav-vault-status" className="space-y-1 border-t border-[var(--border-subtle,rgba(255,255,255,0.08))] px-3 py-3 text-sm text-[var(--text-secondary,#9CA3AF)]">
        <div id="sidenav-vault-status-line" className={`${statusTone} truncate`} title={described.detail}>
          {statusLine}
        </div>
        {needsReconnect && (
          <>
            <p className="text-[11px] leading-relaxed text-[var(--text-secondary,#9CA3AF)]">{described.detail}</p>
            <button
              id="sidenav-reconnect-vault-btn"
              onClick={onReconnectVault}
              className="min-h-[44px] text-left text-[12px] font-semibold text-[var(--accent-text,#F59E0B)] underline underline-offset-2 hover:text-[var(--text-primary,#F3F4F6)]"
              title={vaultStatus.rememberedVaultName
                ? `“${vaultStatus.rememberedVaultName}” is remembered — click to grant access and reconnect it.`
                : 'Your Vault is remembered — click to grant access and reconnect it.'}
            >
              Reconnect your Vault
            </button>
          </>
        )}
      </div>
    </aside>
  );
}
