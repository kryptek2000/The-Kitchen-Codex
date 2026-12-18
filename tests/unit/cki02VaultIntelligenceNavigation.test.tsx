// @vitest-environment jsdom
/**
 * CKI-02 — Full-page workspace shell integration and preserved entry points.
 *
 * Verifies the real App shell keeps Vault Intelligence as a dedicated main
 * view (not a modal overlay), preserves desktop rail, mobile More and
 * recipe-specific entry points, and returns from the workspace correctly.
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

describe('CKI-02 — Vault Intelligence full-page shell navigation', () => {
  it('opens from the desktop rail inside the existing shell, highlights only itself, and returns cleanly', async () => {
    render(<App />);
    await screen.findByText('Artisan Sourdough Boule');

    fireEvent.click(document.getElementById('nav-vault-intelligence')!);
    await waitFor(() => expect(document.getElementById('vault-intelligence-workspace')).toBeTruthy());

    const workspace = document.getElementById('vault-intelligence-workspace')!;
    expect(workspace.closest('main')).toBe(document.querySelector('main'));
    expect(document.getElementById('obsidian-vault-header')).toBeTruthy();
    expect(document.getElementById('nav-vault-intelligence')?.getAttribute('aria-current')).toBe('page');
    expect(document.getElementById('nav-recipe-vault')?.getAttribute('aria-current')).toBeNull();
    expect(document.getElementById('vi-tab-overview')?.getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById('vi-panel-overview')).toBeTruthy();

    // Navigating to another primary destination closes the workspace and
    // shows the real destination page.
    fireEvent.click(document.getElementById('nav-themes')!);
    await waitFor(() => expect(document.getElementById('vault-intelligence-workspace')).toBeNull());
    expect(document.getElementById('theme-card-obsidian')).toBeTruthy();
    expect(document.getElementById('nav-themes')?.getAttribute('aria-current')).toBe('page');

    // Re-open and use the workspace Back control to return to the Vault gallery.
    fireEvent.click(document.getElementById('nav-recipe-vault')!);
    await screen.findByText('Artisan Sourdough Boule');
    fireEvent.click(document.getElementById('nav-vault-intelligence')!);
    await waitFor(() => expect(document.getElementById('vault-intelligence-workspace')).toBeTruthy());
    fireEvent.click(document.getElementById('vi-back-btn')!);
    await waitFor(() => expect(document.getElementById('vault-intelligence-workspace')).toBeNull());
    expect(document.getElementById('nav-recipe-vault')?.getAttribute('aria-current')).toBe('page');
    expect(screen.getByText('Artisan Sourdough Boule')).toBeTruthy();
  });

  it('opens recipe-specific recovery directly from the recipe detail quick action and returns to the recipe', async () => {
    render(<App />);
    await screen.findByText('Artisan Sourdough Boule');
    const featuredTitle = [...document.querySelectorAll('button')].find(
      (button) => (button.textContent || '').trim() === 'Artisan Sourdough Boule',
    );
    expect(featuredTitle).toBeTruthy();
    fireEvent.click(featuredTitle!);
    await waitFor(() => expect(document.getElementById('recipe-detail-view')).toBeTruthy());

    fireEvent.click(document.getElementById('recipe-detail-vault-intelligence-btn')!);
    await waitFor(() => expect(document.getElementById('vault-intelligence-workspace')).toBeTruthy());
    expect(document.getElementById('vi-tab-recovery')?.getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById('vi-panel-recovery')).toBeTruthy();
    expect(
      document
        .getElementById('vi-recovery-recipe-starter:signature-artisan-sourdough-boule')
        ?.getAttribute('aria-pressed'),
    ).toBe('true');

    fireEvent.click(document.getElementById('vi-back-btn')!);
    await waitFor(() => expect(document.getElementById('vault-intelligence-workspace')).toBeNull());
    expect(document.getElementById('recipe-detail-view')).toBeTruthy();
  });

  it('opens from the narrow-screen More menu and keeps the bottom navigation shell active', async () => {
    render(<App />);
    await screen.findByText('Artisan Sourdough Boule');
    const mobileNav = screen.getByRole('navigation', { name: /mobile primary/i });
    expect(within(mobileNav).getByText('Vault')).toBeTruthy();
    expect(within(mobileNav).getByText('AI Studio')).toBeTruthy();
    expect(within(mobileNav).getByText('SHISO')).toBeTruthy();
    expect(within(mobileNav).getByText('More')).toBeTruthy();

    const moreButton = within(mobileNav).getByText('More').closest('button') as HTMLButtonElement;
    fireEvent.click(moreButton);
    await waitFor(() =>
      expect(document.querySelector('dialog[aria-labelledby="more-dialog-title"]')).toBeTruthy(),
    );
    const dialog = document.querySelector('dialog[aria-labelledby="more-dialog-title"]') as HTMLElement;
    fireEvent.click(within(dialog).getByText('Vault Intelligence').closest('button')!);

    await waitFor(() => expect(document.getElementById('vault-intelligence-workspace')).toBeTruthy());
    expect(document.getElementById('vault-intelligence-workspace')?.closest('main')).toBe(document.querySelector('main'));
    expect(document.querySelector('dialog[aria-labelledby="more-dialog-title"]')).toBeNull();
    const activeMore = within(screen.getByRole('navigation', { name: /mobile primary/i }))
      .getByText('More')
      .closest('button');
    expect(activeMore?.getAttribute('aria-current')).toBe('page');

    fireEvent.click(document.getElementById('vi-back-btn')!);
    await waitFor(() => expect(document.getElementById('vault-intelligence-workspace')).toBeNull());
  });
});
