import { describe, expect, it } from 'vitest';
import {
  captureShisoTaskEvidence,
  createShisoTaskEvidenceStore,
  renderShisoTaskEvidence,
} from '../../src/application/shisoTaskEvidence';
import type { ShisoObservation } from '../../src/core/shiso/protocol';

function ok(tool: 'get_vault_recipe' | 'get_current_recipe', data: Record<string, unknown>): ShisoObservation {
  return { ok: true, tool, summary: `${tool} fixture`, data } as ShisoObservation;
}

describe('SHISO task evidence — bounded multi-recipe facts', () => {
  it('retains ingredients, quantities, instructions, servings and timing for both recipes', () => {
    const store = createShisoTaskEvidenceStore();
    captureShisoTaskEvidence(store, ok('get_vault_recipe', {
      id: 'salmon',
      title: 'Honey Glazed Salmon',
      file_path: 'Recipes/Main/Honey Glazed Salmon.md',
      servings: 2,
      prepTime: '15 mins',
      cookTime: '20 mins',
      totalTime: '35 mins',
      ingredients: [
        { text: '2 salmon fillets (6 oz each)', name: 'salmon fillets', amount: 2 },
        { text: '3 tbsp honey', name: 'honey', amount: 3, unit: 'tbsp' },
        { text: '1 tbsp soy sauce', name: 'soy sauce', amount: 1, unit: 'tbsp' },
      ],
      instructions: [
        { text: 'Heat the oven to 400°F.' },
        { text: 'Whisk the glaze and brush it over the salmon.' },
        { text: 'Roast until the salmon flakes, about 12 minutes.' },
      ],
      instructions_total: 3,
    }));
    captureShisoTaskEvidence(store, ok('get_vault_recipe', {
      id: 'cucumber',
      title: 'Cucumber Salad with Sesame and Rice Vinegar',
      file_path: 'Recipes/Sides/Cucumber Salad.md',
      servings: 4,
      prepTime: '10 mins',
      totalTime: '10 mins',
      ingredients: [
        { text: '2 cucumbers, thinly sliced', name: 'cucumbers', amount: 2 },
        { text: '1 tbsp rice vinegar', name: 'rice vinegar', amount: 1, unit: 'tbsp' },
        { text: '1 tsp sesame oil', name: 'sesame oil', amount: 1, unit: 'tsp' },
      ],
      instructions: [
        { text: 'Salt the cucumbers and drain for 10 minutes.' },
        { text: 'Toss with rice vinegar and sesame oil.' },
      ],
      instructions_total: 2,
    }));
    const rendered = renderShisoTaskEvidence(store);
    expect(rendered).toContain('Honey Glazed Salmon');
    expect(rendered).toContain('Cucumber Salad with Sesame and Rice Vinegar');
    expect(rendered).toContain('2 salmon fillets (6 oz each)');
    expect(rendered).toContain('3 tbsp honey');
    expect(rendered).toContain('1 tbsp rice vinegar');
    expect(rendered).toContain('Heat the oven to 400°F.');
    expect(rendered).toContain('Salt the cucumbers');
    expect(rendered).toContain('servings: 2');
    expect(rendered).toContain('prep: 15 mins');
    expect(rendered).toContain('Recipes/Sides/Cucumber Salad.md');
    expect(rendered.length).toBeLessThanOrEqual(5000);
  });

  it('merges paged current-recipe instructions without inventing missing pages', () => {
    const store = createShisoTaskEvidenceStore();
    captureShisoTaskEvidence(store, ok('get_current_recipe', {
      title: 'Honey Glazed Salmon',
      servings: 2,
      prep_time: '15 mins',
      ingredients: [{ text: '2 salmon fillets', name: 'salmon fillets', amount: 2 }],
      instructions: [
        { index: 0, text: 'Heat the oven.' },
        { index: 1, text: 'Mix the glaze.' },
      ],
      instructions_total: 3,
      instructions_complete: false,
      next_instruction_offset: 2,
    }));
    captureShisoTaskEvidence(store, ok('get_current_recipe', {
      title: 'Honey Glazed Salmon',
      servings: 2,
      prep_time: '15 mins',
      ingredients: [{ text: '2 salmon fillets', name: 'salmon fillets', amount: 2 }],
      instructions: [{ index: 2, text: 'Roast the salmon.' }],
      instructions_total: 3,
      instructions_complete: true,
    }));
    const rendered = renderShisoTaskEvidence(store);
    expect(rendered).toContain('1. Heat the oven.');
    expect(rendered).toContain('2. Mix the glaze.');
    expect(rendered).toContain('3. Roast the salmon.');
    expect(rendered).not.toContain('invented');
  });

  it('ignores non-recipe and failed observations', () => {
    const store = createShisoTaskEvidenceStore();
    captureShisoTaskEvidence(store, { ok: true, tool: 'search_vault_recipes', summary: 'search', data: { results: [] } } as ShisoObservation);
    captureShisoTaskEvidence(store, { ok: false, tool: 'get_vault_recipe', code: 'record_not_found', message: 'missing' } as ShisoObservation);
    expect(renderShisoTaskEvidence(store)).toBe('');
  });
});
