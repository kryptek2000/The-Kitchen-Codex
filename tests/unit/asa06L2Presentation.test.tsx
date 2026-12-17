// @vitest-environment jsdom
/**
 * ASA-06-L2 presentation checks: mounted card atomic batch owner port,
 * aggregated cooking progress chip, and corrected ChatGPT capability copy.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { AdvancedNutritionCard } from '../../src/components/AdvancedNutritionCard';
import { ShisoModal } from '../../src/components/ShisoModal';
import {
  ShisoEntryProvider,
  useShiso,
  type ShisoEntryPoints,
} from '../../src/application-ui/shisoEntryPoints';
import {
  hydrateAiSelections,
  resetAiSelection,
} from '../../src/application/aiSelection';
import { captureCookingEvidenceFromToolContext } from '../../src/application/shisoCookingEvidence';
import {
  ASA06_SESSION,
  catfishRecipe,
} from '../fixtures/asa06CookingFixtures';
import {
  SHISO_CONVERSATION_STORAGE_VERSION,
  shisoConversationStorageKey,
} from '../../src/application/shisoConversationPersistence';
import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';

const AVAILABLE = {
  available: true,
  reason: null,
  advancedEditingAccess: 'entitled' as const,
};

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => null } as never);
});

afterEach(async () => {
  cleanup();
  delete (window as unknown as { kitchenCodexDesktop?: unknown }).kitchenCodexDesktop;
  await resetAiSelection({ get: async () => null, set: async () => {}, remove: async () => {} } as never, 'text');
});

function memorySettingsWithConversation(key: string, stored: unknown): SettingsAdapter {
  const values = new Map<string, unknown>();
  values.set(shisoConversationStorageKey(key), stored);
  return {
    get: async <T,>(name: string) => values.get(name) as T | undefined,
    set: async (name, value) => { values.set(name, value); },
    remove: async (name) => { values.delete(name); },
  } as unknown as SettingsAdapter;
}

describe('ASA-06-L2 mounted owner batch port', () => {
  it('publishes one coherent batch and rejects an invalid batch without changing the card review', async () => {
    const recipe = catfishRecipe();
    let latestShiso: ShisoEntryPoints | null = null;
    function Probe() {
      latestShiso = useShiso();
      return null;
    }
    render(
      <ShisoEntryProvider>
        <AdvancedNutritionCard
          recipe={recipe}
          session={ASA06_SESSION}
          onEvaluateCookingAdjustments={async () => ({
            ok: false,
            message: 'Not called by this mounted owner batch test.',
            aiAttempted: false,
          })}
          advancedNutritionAiAvailability={AVAILABLE}
        />
        <Probe />
      </ShisoEntryProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /Generate Nutrition|Open Advanced Nutrition/i }));
    await screen.findByTestId('advanced-nutrition-analyze-with-shiso');
    await waitFor(() => {
      expect(latestShiso?.canApplyNutritionCookingBatch).toBe(true);
      expect(latestShiso?.snapshot?.preview).not.toBeNull();
    }, { timeout: 5000 });
    const snapshot = latestShiso!.snapshot!;
    const oil = snapshot.rows.find((row) => /canola oil/i.test(row.original_text))!;
    const catfish = snapshot.rows.find((row) => /catfish/i.test(row.original_text))!;
    const binding = captureCookingEvidenceFromToolContext({
      recipe,
      nutrition: snapshot as never,
    }, [oil.line_ref, catfish.line_ref])!;
    const before = JSON.stringify(snapshot);

    const failed = await latestShiso!.applyNutritionCookingBatch({
      expectedTargetRefs: [oil.line_ref, catfish.line_ref],
      expectedEvidenceBinding: binding,
      proposals: [
        {
          line_ref: oil.line_ref,
          decision: 'retained_percent',
          retention_percent: 10,
          rationale: 'Valid synthetic batch decision.',
        },
        {
          line_ref: catfish.line_ref,
          decision: 'retained_percent',
          retention_percent: 250,
          rationale: 'Invalid synthetic batch decision.',
        },
      ],
    });
    expect(failed.ok).toBe(false);
    expect(failed.applied).toEqual([]);
    expect(JSON.stringify(latestShiso!.snapshot)).toBe(before);

    const applied = await latestShiso!.applyNutritionCookingBatch({
      expectedTargetRefs: [oil.line_ref, catfish.line_ref],
      expectedEvidenceBinding: binding,
      proposals: [
        {
          line_ref: oil.line_ref,
          decision: 'retained_percent',
          retention_percent: 10,
          rationale: 'Valid synthetic batch decision.',
        },
        {
          line_ref: catfish.line_ref,
          decision: 'discarded',
          retention_percent: 0,
          rationale: 'Synthetic discarded decision.',
        },
      ],
    });
    expect(applied.ok).toBe(true);
    expect(applied.applied).toHaveLength(2);
    await waitFor(() => {
      const row = latestShiso?.snapshot?.rows.find((entry) => entry.line_ref === oil.line_ref);
      expect(row?.cooking_adjustment?.consumed_grams).toBeCloseTo(44.8, 6);
    }, { timeout: 5000 });
    const afterCatfish = latestShiso!.snapshot!.rows.find((entry) => entry.line_ref === catfish.line_ref);
    expect(afterCatfish?.cooking_adjustment?.retention_percent).toBe(0);
  });
});

describe('ASA-06-L2 conversation chip aggregation', () => {
  it('renders one aggregated Cooking adjustment chip rather than eight duplicate title-cased chips', async () => {
    const stored = {
      version: SHISO_CONVERSATION_STORAGE_VERSION,
      conversationKey: 'global',
      messages: [
        { role: 'user', text: 'Analyze the nutrition for this recipe.' },
        { role: 'assistant', text: 'The cooking-retention review completed.' },
      ],
      entries: [
        { key: 'u1', role: 'user', text: 'Analyze the nutrition for this recipe.', tools: [] },
        {
          key: 'a1',
          role: 'assistant',
          text: 'The cooking-retention review completed.',
          tools: [
            'set_cooking_adjustment',
            'set_cooking_adjustment',
            'set_cooking_adjustment',
            'set_cooking_adjustment',
            'set_cooking_adjustment',
            'set_cooking_adjustment',
            'set_cooking_adjustment',
            'set_cooking_adjustment',
          ],
        },
      ],
      findings: [],
      nextSeq: 2,
      updatedAt: '2026-12-16T00:00:00.000Z',
    };
    const settings = memorySettingsWithConversation('global', stored);
    const network = {
      post: async () => ({ status: 200, ok: true, data: {} }),
      get: async () => ({ status: 200, ok: true, data: {} }),
      request: async () => ({ status: 200, ok: true, data: {} }),
    } as unknown as NetworkAdapter;
    function Probe() {
      const shiso = useShiso();
      const [open, setOpen] = useState(true);
      useEffect(() => { shiso.open('global'); }, [shiso]);
      return (
        <ShisoModal
          isOpen={open}
          onClose={() => setOpen(false)}
          network={network}
          recipe={null}
          nutritionSession={null}
          nutritionRows={[]}
          nutritionReviewRows={[]}
          nutritionSummary={null}
          nutritionUnsaved={false}
          settings={settings}
          activeConversationKeyOverride="global"
        />
      );
    }
    render(
      <ShisoEntryProvider>
        <Probe />
      </ShisoEntryProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText('The cooking-retention review completed.')).toBeTruthy();
      expect(screen.getByText('Cooking adjustment ×8')).toBeTruthy();
    });
    expect(screen.queryByText('Set Cooking Adjustment')).toBeNull();
    expect(screen.getAllByText(/Cooking adjustment/)).toHaveLength(1);
  });
});
