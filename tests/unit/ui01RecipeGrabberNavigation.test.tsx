// @vitest-environment jsdom
/**
 * UI-01 — Full-page Recipe Grabber shell integration and entry points.
 *
 * Verifies the workspace replaces the legacy overlay inside <main>, the
 * desktop rail and mobile More navigation reflect the active destination,
 * every existing shell entry point still opens it, and alternate workspace /
 * shell navigation closes it cleanly.
 */

import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import App from '../../src/App';

afterEach(() => {
  cleanup();
  window.localStorage?.clear();
  window.history.replaceState(null, '', '#/');
});

async function renderApp() {
  render(<App />);
  await screen.findByText('Artisan Sourdough Boule');
}

describe('UI-01 — Recipe Grabber full-page shell navigation', () => {
  it('opens from the desktop rail inside the existing main shell and returns via Back to Vault', async () => {
    await renderApp();
    fireEvent.click(document.getElementById('nav-recipe-grabber')!);
    await waitFor(() => expect(document.getElementById('recipe-grabber-workspace')).toBeTruthy());

    const workspace = document.getElementById('recipe-grabber-workspace')!;
    expect(workspace.closest('main')).toBe(document.querySelector('main'));
    expect(document.getElementById('recipe-grabber-modal')).toBeNull();
    expect(document.getElementById('obsidian-vault-header')).toBeTruthy();
    expect(document.getElementById('nav-recipe-grabber')?.getAttribute('aria-current')).toBe('page');
    expect(document.getElementById('nav-recipe-vault')?.getAttribute('aria-current')).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Recipe Grabber' })).toBeTruthy();
    expect(document.querySelectorAll('.kc-rg-step')[0]?.getAttribute('aria-current')).toBe('step');

    fireEvent.click(document.getElementById('rg-back-btn')!);
    await waitFor(() => expect(document.getElementById('recipe-grabber-workspace')).toBeNull());
    expect(screen.getByText('Artisan Sourdough Boule')).toBeTruthy();
    expect(document.getElementById('nav-recipe-vault')?.getAttribute('aria-current')).toBe('page');

    // Re-open and leave by navigating to another primary destination.
    fireEvent.click(document.getElementById('nav-recipe-grabber')!);
    await waitFor(() => expect(document.getElementById('recipe-grabber-workspace')).toBeTruthy());
    fireEvent.click(document.getElementById('nav-themes')!);
    await waitFor(() => expect(document.getElementById('recipe-grabber-workspace')).toBeNull());
    expect(document.getElementById('theme-card-obsidian')).toBeTruthy();
    expect(document.getElementById('nav-themes')?.getAttribute('aria-current')).toBe('page');
  });

  it('opens from the narrow-screen More menu and keeps the bottom navigation truthful', async () => {
    await renderApp();
    const mobileNav = screen.getByRole('navigation', { name: /mobile primary/i });
    fireEvent.click(within(mobileNav).getByText('More').closest('button')!);
    await waitFor(() =>
      expect(document.querySelector('dialog[aria-labelledby="more-dialog-title"]')).toBeTruthy(),
    );
    const dialog = document.querySelector('dialog[aria-labelledby="more-dialog-title"]') as HTMLElement;
    fireEvent.click(within(dialog).getByText('Grab from Web').closest('button')!);
    await waitFor(() => expect(document.getElementById('recipe-grabber-workspace')).toBeTruthy());

    expect(document.querySelector('dialog[aria-labelledby="more-dialog-title"]')).toBeNull();
    expect(document.getElementById('recipe-grabber-workspace')?.closest('main')).toBe(document.querySelector('main'));
    const currentMobile = screen.getByRole('navigation', { name: /mobile primary/i });
    const moreButton = within(currentMobile).getByText('More').closest('button');
    expect(moreButton?.getAttribute('aria-current')).toBe('page');
    expect(within(currentMobile).getByText('Vault').closest('button')?.getAttribute('aria-current')).toBeNull();

    fireEvent.click(within(currentMobile).getByText('Vault').closest('button')!);
    await waitFor(() => expect(document.getElementById('recipe-grabber-workspace')).toBeNull());
    expect(screen.getByText('Artisan Sourdough Boule')).toBeTruthy();
  });

  it('preserves Connect Vault Web Grab entry and mutual exclusion with Vault Intelligence', async () => {
    await renderApp();

    // Vault Intelligence and Grabber never stack as full-page routes.
    fireEvent.click(document.getElementById('nav-vault-intelligence')!);
    await waitFor(() => expect(document.getElementById('vault-intelligence-workspace')).toBeTruthy());
    fireEvent.click(document.getElementById('nav-recipe-grabber')!);
    await waitFor(() => expect(document.getElementById('recipe-grabber-workspace')).toBeTruthy());
    expect(document.getElementById('vault-intelligence-workspace')).toBeNull();
    fireEvent.click(document.getElementById('nav-vault-intelligence')!);
    await waitFor(() => expect(document.getElementById('vault-intelligence-workspace')).toBeTruthy());
    expect(document.getElementById('recipe-grabber-workspace')).toBeNull();
    fireEvent.click(document.getElementById('vi-back-btn')!);
    await waitFor(() => expect(document.getElementById('vault-intelligence-workspace')).toBeNull());

    // Connect Vault modal keeps its Grab from Web handoff.
    fireEvent.click(document.getElementById('connect-vault-chip')!);
    await waitFor(() =>
      expect(document.getElementById('connect-vault-modal-overlay')).toBeTruthy(),
    );
    const overlay = document.getElementById('connect-vault-modal-overlay') as HTMLElement;
    const grabButton = within(overlay)
      .getAllByText('Grab from Web')
      .map((node) => node.closest('button'))
      .find(Boolean) as HTMLButtonElement;
    expect(grabButton).toBeTruthy();
    fireEvent.click(grabButton);
    await waitFor(() => expect(document.getElementById('recipe-grabber-workspace')).toBeTruthy());
    expect(document.getElementById('connect-vault-modal-overlay')).toBeNull();
    expect(document.getElementById('recipe-grabber-workspace')?.closest('main')).toBe(document.querySelector('main'));
  });

  it('keeps empty-state Grab Recipe from Web wired to the same full-page workspace', async () => {
    await renderApp();
    // Search to a no-match result state, then use its preserved import action.
    const search = document.getElementById('recipe-search-input') as HTMLInputElement | null;
    expect(search).toBeTruthy();
    fireEvent.change(search!, { target: { value: 'no-such-recipe-xyz' } });
    await waitFor(() => expect(screen.getByText('No matching recipes found')).toBeTruthy());
    const grabButton = screen.getByText('Grab Recipe from Web').closest('button') as HTMLButtonElement;
    fireEvent.click(grabButton);
    await waitFor(() => expect(document.getElementById('recipe-grabber-workspace')).toBeTruthy());
    expect(document.getElementById('recipe-grabber-workspace')?.closest('main')).toBe(document.querySelector('main'));
  });
});
