// @vitest-environment jsdom
/**
 * UI-04-F1 — real App + existing SettingsAdapter authority.
 *
 * Verifies Measurement Preferences are saved through Vault Settings, hydrated
 * on a fresh App instance without reverting to a default, and never require a
 * Vault write or provider/network request.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from '../../src/App';
import { ShisoEntryProvider } from '../../src/application-ui/shisoEntryPoints';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import {
  MEASUREMENT_PREFERENCE_SETTINGS_KEY,
  loadMeasurementPreference,
} from '../../src/application/measurementPreference';
import { resetShisoConversationPersistenceForTests } from '../../src/application/shisoConversationPersistence';
import { resetShisoConversationIndexForTests } from '../../src/application/shisoConversationIndex';

function memorySettings(): { settings: SettingsAdapter; values: Map<string, unknown> } {
  const values = new Map<string, unknown>();
  return {
    values,
    settings: {
      get: async <T = unknown>(key: string) => values.get(key) as T | undefined,
      set: async <T = unknown>(key: string, value: T) => { values.set(key, value); },
      remove: async (key: string) => { values.delete(key); },
    },
  };
}

function idleNetwork(): NetworkAdapter & { calls: string[] } {
  const calls: string[] = [];
  const respond = async (path: string) => {
    calls.push(path);
    return { status: 200, ok: true, data: { ok: true, available: true } };
  };
  return {
    calls,
    post: respond,
    get: respond,
    request: async (request) => respond(request.path),
    getBytes: async () => ({ status: 404, ok: false }),
  } as unknown as NetworkAdapter & { calls: string[] };
}

beforeEach(async () => {
  cleanup();
  resetShisoConversationPersistenceForTests();
  resetShisoConversationIndexForTests();
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('UI-04-F1 Measurement Preferences persistence through the real App', () => {
  it('saves each preference in Vault Settings and restores it after an App restart', async () => {
    const { settings, values } = memorySettings();
    const network = idleNetwork();
    await hydrateAiSelections(settings);

    const mount = () => render(
      <ShisoEntryProvider>
        <App shisoSettingsAdapterOverride={settings} shisoNetworkAdapterOverride={network} />
      </ShisoEntryProvider>,
    );
    const openPreferences = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }, { timeout: 15000 }));
      await screen.findByRole('dialog', { name: /Connect or manage your recipes/i }, { timeout: 15000 });
      fireEvent.click(screen.getByRole('tab', { name: /Preferences/i }));
      await screen.findByRole('radiogroup', { name: 'Measurement Preferences' });
    };
    const closePreferences = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
      // Also click the footer Done control in case the dialog is still mounted.
      if (screen.queryByRole('button', { name: 'Done' }) !== null) {
        fireEvent.click(screen.getByRole('button', { name: 'Done' }));
      }
    };

    const first = mount();
    await openPreferences();

    // Existing behavior before any selection: No preference.
    expect(await loadMeasurementPreference(settings)).toBe('none');
    expect(screen.getByTestId('measurement-preference-none').getAttribute('aria-checked')).toBe('true');

    fireEvent.click(screen.getByTestId('measurement-preference-metric'));
    await waitFor(() => expect(values.get(MEASUREMENT_PREFERENCE_SETTINGS_KEY)).toBe('metric'));
    await screen.findByText(/Measurement preference saved: Metric/i);
    expect(screen.getByTestId('measurement-preference-metric').getAttribute('aria-checked')).toBe('true');
    expect(network.calls).toEqual([]);
    closePreferences();
    first.unmount();

    // Fresh App instance (restart): the saved preference is hydrated and shown
    // in Vault Settings instead of falling back to No preference.
    const second = mount();
    await openPreferences();
    await waitFor(() => expect(screen.getByTestId('measurement-preference-metric').getAttribute('aria-checked')).toBe('true'));
    expect(screen.getByTestId('measurement-preference-none').getAttribute('aria-checked')).toBe('false');

    fireEvent.click(screen.getByTestId('measurement-preference-us_customary'));
    await waitFor(() => expect(values.get(MEASUREMENT_PREFERENCE_SETTINGS_KEY)).toBe('us_customary'));
    await screen.findByText(/Measurement preference saved: US Customary/i);
    closePreferences();
    second.unmount();

    const third = mount();
    await openPreferences();
    await waitFor(() => expect(screen.getByTestId('measurement-preference-us_customary').getAttribute('aria-checked')).toBe('true'));

    // Returning to No preference is persisted too and preserves authored behavior.
    fireEvent.click(screen.getByTestId('measurement-preference-none'));
    await waitFor(() => expect(values.get(MEASUREMENT_PREFERENCE_SETTINGS_KEY)).toBe('none'));
    await screen.findByText(/Measurement preference saved: No preference/i);
    closePreferences();
    third.unmount();

    const fourth = mount();
    await openPreferences();
    await waitFor(() => expect(screen.getByTestId('measurement-preference-none').getAttribute('aria-checked')).toBe('true'));
    expect(values.get(MEASUREMENT_PREFERENCE_SETTINGS_KEY)).toBe('none');
    expect(network.calls).toEqual([]);
  }, 60000);
});
