// @vitest-environment jsdom
/**
 * CKI-01-F3 — nutrition operation routing through the real Shiso surface.
 *
 * The owner prompt "generate nutrition, apply, and save" is an application
 * nutrition operation. With an active recipe it must enter the existing SHISO
 * capability loop (`/api/shiso/turn`) and never structured recipe generation
 * (`/api/recipes/generate`), even on the create surface.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ShisoEntryProvider, useShiso, type ShisoEntrySource } from '../../src/application-ui/shisoEntryPoints';
import { ShisoModal } from '../../src/components/ShisoModal';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import { recipeIdentityOf } from '../../src/core/shiso/saveAuthorization';
import { parseObsidianRecipeMarkdown } from '../../src/utils/markdownParser';
import type { ObsidianRecipe } from '../../src/types';

const ACTIVE_RECIPE = parseObsidianRecipeMarkdown(`---
title: Dark Chocolate Espresso Lava Cakes
tags:
  - food/recipes
category: Dessert
servings: 4
nutrition:
  calories: 213
  protein: 4.3
  carbohydrates: 52.4
  fat: 1.2
  fiber: 2.2
  sodium: 42
  confidenceNote: Synthetic legacy values recorded per serving for four servings.
---
# Dark Chocolate Espresso Lava Cakes
## Ingredients
- 4 oz dark chocolate
- 4 tbsp butter
- 2 eggs
## Instructions
1. Bake until the centers are set.
`, 'Dark Chocolate Espresso Lava Cakes.md', 'Recipes/Dark Chocolate Espresso Lava Cakes.md');

const savedNutritionRecipe = () => ACTIVE_RECIPE;
const savedNutritionRecipeIdentity = () => recipeIdentityOf(ACTIVE_RECIPE);
const FINAL_REPLY = 'I checked the saved nutrition review for Dark Chocolate Espresso Lava Cakes. Nothing was applied or saved by this read.';

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => null });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function networkFor(): {
  network: NetworkAdapter;
  turns: Array<Record<string, unknown>>;
  counts: { generate: number };
} {
  const turns: Array<Record<string, unknown>> = [];
  const counts = { generate: 0 };
  const network = {
    post: async (path: string, body?: unknown) => {
      if (path === '/api/recipes/generate') {
        counts.generate += 1;
        return {
          status: 200,
          ok: true,
          data: {
            draft: {
              title: 'Wrong Recipe Draft',
              servings: 4,
              ingredients: [{ amount: 1, name: 'wrong ingredient' }],
              steps: [{ text: 'Wrong step.' }],
            },
            provenance: { generated: true, providerId: 'fixture', model: 'fixture-model' },
          },
        };
      }
      if (path === '/api/shiso/turn') {
        const parsed = (body ?? {}) as Record<string, unknown>;
        turns.push(parsed);
        if (parsed['observation'] === undefined) {
          return {
            status: 200,
            ok: true,
            data: {
              ok: true,
              kind: 'tool_request',
              tool: 'get_nutrition_review',
              args: { tool: 'get_nutrition_review', include_ingredients: false },
              model_invocations_used: 1,
              tool_calls_used: 1,
            },
          };
        }
        return {
          status: 200,
          ok: true,
          data: {
            ok: true,
            kind: 'reply',
            text: FINAL_REPLY,
            proposals: [],
            model_invocations_used: 2,
            tool_calls_used: 1,
          },
        };
      }
      return { status: 404, ok: false, data: {} };
    },
    get: async () => ({ status: 404, ok: false, data: {} }),
    request: async () => ({ status: 404, ok: false, data: {} }),
  } as unknown as NetworkAdapter;
  return { network, turns, counts };
}

function Host({
  source,
  network,
  recipe,
}: {
  readonly source: ShisoEntrySource;
  readonly network: NetworkAdapter;
  readonly recipe: ObsidianRecipe;
}) {
  return (
    <ShisoEntryProvider>
      <Inner source={source} network={network} recipe={recipe} />
    </ShisoEntryProvider>
  );
}

function Inner({
  source,
  network,
  recipe,
}: {
  readonly source: ShisoEntrySource;
  readonly network: NetworkAdapter;
  readonly recipe: ObsidianRecipe;
}) {
  const shiso = useShiso();
  return (
    <>
      {!shiso.isOpen && <button onClick={() => shiso.open(source)}>open surface</button>}
      {shiso.isOpen && (
        <ShisoModal
          isOpen={shiso.isOpen}
          onClose={shiso.close}
          network={network}
          recipe={recipe}
          settings={undefined}
          nutritionSession={null}
          nutritionRows={[]}
          nutritionReviewRows={[]}
          nutritionSummary={null}
          nutritionUnsaved={false}
          getSavedNutritionRecipe={savedNutritionRecipe}
          getSavedNutritionRecipeIdentity={savedNutritionRecipeIdentity}
        />
      )}
    </>
  );
}

describe('CKI-01-F3 nutrition operation routing (UI)', () => {
  for (const source of ['create', 'recipe', 'global'] as const) {
    it(`routes the owner phrase to shiso/turn and get_nutrition_review on the ${source} surface`, async () => {
      const { network, turns, counts } = networkFor();
      render(<Host source={source} network={network} recipe={ACTIVE_RECIPE} />);
      fireEvent.click(screen.getByText('open surface'));
      await waitFor(() => expect(screen.getByText('Send')).toBeTruthy());

      fireEvent.change(screen.getByPlaceholderText(/Describe the recipe|Ask Shiso/), {
        target: { value: 'generate nutrition, apply, and save' },
      });
      fireEvent.click(screen.getByText('Send'));

      await screen.findByText(FINAL_REPLY);
      expect(counts.generate).toBe(0);
      expect(turns).toHaveLength(2);
      expect(turns[0]).toMatchObject({
        user_message: 'generate nutrition, apply, and save',
        context: {
          recipe: { title: 'Dark Chocolate Espresso Lava Cakes' },
        },
      });
      const observation = turns[1]!['observation'] as Record<string, unknown>;
      expect(observation).toMatchObject({
        ok: true,
        tool: 'get_nutrition_review',
      });
      const data = observation['data'] as Record<string, unknown>;
      const saved = data['saved_nutrition'] as Record<string, unknown>;
      expect(saved['state']).toBe('legacy');
      expect(saved['totals']).toEqual({
        entire_recipe: {
          calories: 852,
          protein: 17.2,
          carbohydrates: 209.6,
          fat: 4.8,
          fiber: 8.8,
          sodium: 168,
        },
        per_serving: {
          calories: 213,
          protein: 4.3,
          carbohydrates: 52.4,
          fat: 1.2,
          fiber: 2.2,
          sodium: 42,
        },
      });
      expect(screen.queryByText('Wrong Recipe Draft')).toBeNull();
    });
  }
});
