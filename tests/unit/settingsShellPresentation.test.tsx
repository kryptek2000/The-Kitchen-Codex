// @vitest-environment jsdom
/**
 * UD-2D.4 — Settings, Themes, Vault Connections & Shell presentation.
 *
 * Presentation-only regressions for the final design slice. These pin the
 * accessible theme state, the Vault dialog's real four panels, the preserved
 * file inputs and the mobile shell's active destination. No vault, filesystem,
 * provider or persistence behavior is exercised or mocked here.
 */

import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { ThemesView } from '../../src/components/ThemesView';
import { ConnectVaultModal } from '../../src/components/ConnectVaultModal';
import { BottomNav } from '../../src/components/BottomNav';
import { VaultHeader } from '../../src/components/VaultHeader';
import { SideNav } from '../../src/components/SideNav';
import type { ObsidianRecipe, VaultSyncStatus } from '../../src/types';

afterEach(() => cleanup());

function vaultStatus(overrides: Partial<VaultSyncStatus> = {}): VaultSyncStatus {
  return {
    isConnected: false,
    vaultPath: 'My Recipe Vault / Kitchen Codex',
    accessType: 'starter_vault',
    connectionState: 'starter',
    ...overrides,
  } as VaultSyncStatus;
}

function recipe(id: string): ObsidianRecipe {
  return {
    id,
    fileName: `${id}.md`,
    filePath: `Recipes/${id}.md`,
    rawMarkdown: '',
    title: id,
    tags: [],
    ingredients: [],
    instructions: [],
    callouts: [],
    wikilinks: [],
  } as unknown as ObsidianRecipe;
}

function renderVaultModal(status: VaultSyncStatus = vaultStatus(), extra: Record<string, unknown> = {}) {
  const setVaultStatus = vi.fn();
  const setRecipes = vi.fn();
  render(
    <ConnectVaultModal
      isOpen
      onClose={vi.fn()}
      vaultStatus={status}
      setVaultStatus={setVaultStatus}
      recipes={[recipe('Roast Chicken'), recipe('Lentil Soup')]}
      setRecipes={setRecipes}
      setMealPlan={vi.fn()}
      setShoppingCategories={vi.fn()}
      setNotes={vi.fn()}
      signatureImportWritable={false}
      onImportSignatureNine={vi.fn()}
      onDismissSignatureImport={vi.fn()}
      onDirectVaultConnected={vi.fn()}
      {...extra}
    />
  );
  return { setVaultStatus, setRecipes };
}

describe('UD-2D.4 — Themes presentation', () => {
  it('renders all four themes with truthful current-theme state and apply controls', () => {
    const onSelectTheme = vi.fn();
    render(<ThemesView currentTheme="obsidian" onSelectTheme={onSelectTheme} />);

    for (const id of ['obsidian', 'parchment', 'nordic', 'blood-moon']) {
      expect(document.getElementById(`theme-card-${id}`)).toBeTruthy();
      expect(document.getElementById(`apply-theme-${id}-btn`)).toBeTruthy();
    }
    expect((document.getElementById('apply-theme-obsidian-btn') as HTMLButtonElement).getAttribute('aria-pressed')).toBe('true');
    expect((document.getElementById('apply-theme-parchment-btn') as HTMLButtonElement).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByText('ACTIVE')).toBeTruthy();
    expect(screen.getByText('The Blood Moon')).toBeTruthy();
    expect(screen.getByText("Developer's Edition")).toBeTruthy();

    fireEvent.click(screen.getByText('The Blood Moon'));
    expect(onSelectTheme).toHaveBeenCalledWith('blood-moon');
  });

  it('marks the active card with theme accent roles and keeps the brand mark', () => {
    const { container } = render(<ThemesView currentTheme="blood-moon" onSelectTheme={() => {}} />);
    const card = document.getElementById('theme-card-blood-moon')!;
    expect(card.className).toContain('var(--accent)');
    expect(card.className).toContain('var(--accent-subtle)');
    expect(card.className).toMatch(/ring-1/);
    expect(container.querySelectorAll('.kc-brand-mark__body').length).toBeGreaterThan(0);
  });
});

describe('UD-2D.4 — Vault connection presentation', () => {
  it('opens as an accessible modal with all four real Vault panels', () => {
    renderVaultModal();
    const dialog = screen.getByRole('dialog', { name: /Connect or manage your recipes/i });
    expect(dialog).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Import Folder \/ Files/i }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: /Live Directory Sync/i })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Paste Markdown/i })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Vault Stats/i })).toBeTruthy();
    expect(document.getElementById('vault-panel-upload')).toBeTruthy();
    expect(document.querySelector('input[webkitdirectory]')).toBeTruthy();
    expect(document.querySelector('input[type="file"][accept]')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy();

    const uploadTab = screen.getByRole('tab', { name: /Import Folder \/ Files/i });
    uploadTab.focus();
    fireEvent.keyDown(uploadTab, { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: /Live Directory Sync/i }).getAttribute('aria-selected')).toBe('true');
  });

  it('persists Measurement Preferences through the existing Vault Settings modal with truthful status', async () => {
    const onMeasurementPreferenceChange = vi.fn(async () => {});
    const { unmount } = render(
      <ConnectVaultModal
        isOpen
        onClose={vi.fn()}
        vaultStatus={vaultStatus()}
        setVaultStatus={vi.fn()}
        recipes={[recipe('Roast Chicken')]}
        setRecipes={vi.fn()}
        setMealPlan={vi.fn()}
        setShoppingCategories={vi.fn()}
        setNotes={vi.fn()}
        measurementPreference="metric"
        onMeasurementPreferenceChange={onMeasurementPreferenceChange}
      />
    );

    fireEvent.click(screen.getByRole('tab', { name: /Preferences/i }));
    const panel = document.getElementById('vault-panel-preferences')!;
    expect(panel).toBeTruthy();
    expect(within(panel).getByRole('heading', { name: 'Measurement Preferences' })).toBeTruthy();
    expect(within(panel).getByRole('radio', { name: /US Customary/i }).getAttribute('aria-checked')).toBe('false');
    expect(within(panel).getByRole('radio', { name: /Metric/i }).getAttribute('aria-checked')).toBe('true');
    expect(within(panel).getByRole('radio', { name: /No preference/i }).getAttribute('aria-checked')).toBe('false');
    expect(panel.textContent).toMatch(/pounds and ounces/i);
    expect(panel.textContent).toMatch(/cups, teaspoons, tablespoons, fluid ounces/i);
    expect(panel.textContent).toMatch(/kilograms and grams/i);
    expect(panel.textContent).toMatch(/milliliters and liters/i);
    expect(panel.textContent).toMatch(/Fahrenheit temperatures/i);
    expect(panel.textContent).toMatch(/Celsius temperatures/i);
    expect(panel.textContent).toMatch(/never rewritten/i);
    expect(panel.textContent).toMatch(/explicit request/i);
    expect(panel.textContent).toMatch(/stay on this device through Vault Settings/i);

    // Selecting the active option is a no-op; selecting a different option
    // saves through the App settings authority and reports the result.
    fireEvent.click(within(panel).getByRole('radio', { name: /Metric/i }));
    expect(onMeasurementPreferenceChange).not.toHaveBeenCalled();
    fireEvent.click(within(panel).getByRole('radio', { name: /US Customary/i }));
    expect(onMeasurementPreferenceChange).toHaveBeenCalledWith('us_customary');
    await waitFor(() => expect(screen.getByText(/Measurement preference saved: US Customary/i)).toBeTruthy());
    expect(screen.getByText(/existing, imported and already-approved recipes are unchanged/i)).toBeTruthy();
    unmount();

    // A rejected save keeps the previous controlled preference and reports
    // honestly that it remains active.
    const failingChange = vi.fn(async () => { throw new Error('quota'); });
    render(
      <ConnectVaultModal
        isOpen
        onClose={vi.fn()}
        vaultStatus={vaultStatus()}
        setVaultStatus={vi.fn()}
        recipes={[]}
        setRecipes={vi.fn()}
        setMealPlan={vi.fn()}
        setShoppingCategories={vi.fn()}
        setNotes={vi.fn()}
        measurementPreference="metric"
        onMeasurementPreferenceChange={failingChange}
      />
    );
    fireEvent.click(screen.getByRole('tab', { name: /Preferences/i }));
    fireEvent.click(screen.getByTestId('measurement-preference-us_customary'));
    await waitFor(() => expect(screen.getByText(/measurement preference could not be saved/i)).toBeTruthy());
    expect(screen.getByTestId('measurement-preference-metric').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('measurement-preference-us_customary').getAttribute('aria-checked')).toBe('false');
  });

  it('switches panels without losing the connection truth or the manage actions', () => {
    renderVaultModal(vaultStatus({ connectionState: 'reauthorization_required', rememberedVaultName: 'My Recipe Vault' }));

    fireEvent.click(screen.getByRole('tab', { name: /Live Directory Sync/i }));
    expect(document.getElementById('vault-panel-direct')).toBeTruthy();
    expect(within(document.getElementById('vault-panel-direct')!).getByText(/needs permission to reopen/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: /Vault Stats/i }));
    expect(document.getElementById('vault-panel-manage')).toBeTruthy();
    expect(screen.getByText('Recipes currently loaded')).toBeTruthy();
    expect(screen.getByText('Signature Nine (optional)')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Connect Writable Vault/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Export Markdown/i })).toBeTruthy();
  });

  it('explains the read-only import boundary and does not offer a false durable save', () => {
    renderVaultModal(
      vaultStatus({ isConnected: true, accessType: 'uploaded_folder', connectionState: 'connected' }),
      { signatureImportOffer: true, signatureImportWritable: false }
    );
    const offer = screen.getByTestId('signature-import-offer');
    expect(offer.textContent).toMatch(/read-only files/i);
    expect(offer.textContent).toMatch(/writable Vault folder/i);
    expect(within(offer).queryByTestId('add-signature-nine')).toBeNull();
    expect(within(offer).getByRole('button', { name: /Connect Writable Vault/i })).toBeTruthy();
  });

  it('does not offer Add 9 when read/write permission is denied or merely prompted', () => {
    const { unmount } = render(
      <ConnectVaultModal
        isOpen
        onClose={vi.fn()}
        vaultStatus={vaultStatus({ isConnected: true, accessType: 'filesystem_api', connectionState: 'connected' })}
        setVaultStatus={vi.fn()}
        recipes={[]}
        setRecipes={vi.fn()}
        setMealPlan={vi.fn()}
        setShoppingCategories={vi.fn()}
        setNotes={vi.fn()}
        signatureImportOffer
        signatureImportWritable={false}
        signatureImportPermission="denied"
        onImportSignatureNine={vi.fn()}
        onDismissSignatureImport={vi.fn()}
        onDirectVaultConnected={vi.fn()}
      />
    );
    let offer = screen.getByTestId('signature-import-offer');
    expect(within(offer).queryByTestId('add-signature-nine')).toBeNull();
    expect(offer.textContent).toMatch(/Write access to this Vault is denied/i);
    unmount();

    render(
      <ConnectVaultModal
        isOpen
        onClose={vi.fn()}
        vaultStatus={vaultStatus({ isConnected: true, accessType: 'filesystem_api', connectionState: 'connected' })}
        setVaultStatus={vi.fn()}
        recipes={[]}
        setRecipes={vi.fn()}
        setMealPlan={vi.fn()}
        setShoppingCategories={vi.fn()}
        setNotes={vi.fn()}
        signatureImportOffer
        signatureImportWritable={false}
        signatureImportPermission="prompt"
        onImportSignatureNine={vi.fn()}
        onDismissSignatureImport={vi.fn()}
        onDirectVaultConnected={vi.fn()}
      />
    );
    offer = screen.getByTestId('signature-import-offer');
    expect(within(offer).queryByTestId('add-signature-nine')).toBeNull();
    expect(offer.textContent).toMatch(/has not granted read\/write access/i);
  });

  it('does not auto-open the optional import offer on reconnect/settings open', () => {
    renderVaultModal(
      vaultStatus({ isConnected: true, accessType: 'filesystem_api', connectionState: 'connected' }),
      { signatureImportOffer: false, signatureImportWritable: true }
    );
    expect(screen.queryByTestId('signature-import-offer')).toBeNull();
  });

  it('does not present the starter library as the user’s connected Vault', () => {
    renderVaultModal();
    expect(screen.getAllByText('Starter library').length).toBeGreaterThan(0);
    expect(screen.queryByText('Local Vault connected')).toBeNull();
  });
});

describe('UD-2D.4 — mobile shell', () => {
  it('exposes the current destination and keeps all four bottom destinations', () => {
    render(<BottomNav activeTab="providers" onVault={vi.fn()} onStudio={vi.fn()} onShiso={vi.fn()} onMore={vi.fn()} />);
    expect(screen.getByRole('navigation', { name: 'Mobile primary' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Vault/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /AI Studio/i }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('button', { name: /SHISO/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /More/i }).getAttribute('aria-haspopup')).toBe('dialog');
  });
});
describe('UD-2D.4 — Vault status truthfulness', () => {
  const headerProps = {
    activeTab: 'grid' as const,
    setActiveTab: () => {},
    searchQuery: '',
    setSearchQuery: () => {},
    isFilterOpen: false,
    setIsFilterOpen: () => {},
    activeFilterCount: 0,
    onOpenConnectVaultModal: () => {},
    onOpenNewRecipeModal: () => {},
    onOpenRecipeGrabber: () => {},
    onOpenVaultIntelligence: () => {},
    onOpenAskMyKitchen: () => {},
    onRefreshVault: () => {},
    recipeCount: 2,
    noteCount: 0,
    onReconnectVault: () => {},
  };

  it('distinguishes imported recipes from a live two-way Vault in the header', () => {
    const { unmount } = render(
      <VaultHeader {...headerProps} vaultStatus={vaultStatus({ isConnected: true, accessType: 'uploaded_folder' })} />
    );
    expect(screen.getByText('Recipes Loaded')).toBeTruthy();
    expect(screen.queryByText('Vault Linked')).toBeNull();
    unmount();

    render(
      <VaultHeader {...headerProps} vaultStatus={vaultStatus({ isConnected: true, accessType: 'filesystem_api' })} />
    );
    expect(screen.getByText('Vault Linked')).toBeTruthy();
  });

  it('keeps a remembered Vault explicitly reconnectable rather than calling it a starter Vault', () => {
    render(
      <VaultHeader
        {...headerProps}
        vaultStatus={vaultStatus({
          isConnected: false,
          accessType: 'starter_vault',
          connectionState: 'reauthorization_required',
          rememberedVaultName: 'My Recipe Vault',
        })}
      />
    );
    expect(screen.getByText('Reconnect Vault')).toBeTruthy();
    expect(screen.queryByText('Starter vault · 2 sample recipes')).toBeNull();
  });

  it('keeps the sidebar count separated from imported-vs-live status', () => {
    const sideProps = {
      activeTab: 'grid' as const,
      setActiveTab: () => {},
      noteCount: 0,
      onReconnectVault: () => {},
      onOpenConnectVaultModal: () => {},
      onOpenNewRecipeModal: () => {},
      onOpenAskMyKitchen: () => {},
      onOpenRecipeGrabber: () => {},
      onOpenVaultIntelligence: () => {},
      onShisoOpen: () => {},
      onFavorites: () => {},
      recipeCount: 2,
    };
    const { unmount } = render(
      <SideNav {...sideProps} vaultStatus={vaultStatus({ isConnected: true, accessType: 'uploaded_folder' })} />
    );
    expect(document.getElementById('sidenav-vault-status-line')!.textContent).toBe('Recipes loaded · 2 recipes');
    unmount();
    render(
      <SideNav {...sideProps} vaultStatus={vaultStatus({ isConnected: true, accessType: 'filesystem_api' })} />
    );
    expect(document.getElementById('sidenav-vault-status-line')!.textContent).toBe('Vault linked · 2 recipes');
  });
});
