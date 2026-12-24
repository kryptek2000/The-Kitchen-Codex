import { describe, expect, it } from 'vitest';
import { grabRecipeFromWeb, extractPhotographerNames } from '../../server/recipeGrabber';
import { evaluateRequestedAuthorIdentity } from '../../src/core/shiso/recipeAuthorIdentity';
import {
  buildPublisherDiverseDiscoveryQuery,
  isSinglePublisherSaturation,
  progressAfterDiscovery,
  emptyShisoRecipeDiscoveryProgress,
} from '../../src/core/shiso/recipeDiscoveryWorkflow';
import { runShisoRecipeDiscoveryWorkflow } from '../../src/application/shisoRecipeDiscoveryWorkflow';
import { createRecipeDiscoveryObjective } from '../../src/core/shiso/recipeDiscoveryIntent';
import { classifyTurnRestrictions } from '../../src/core/shiso/turnRestrictions';
import type { ShisoObservation, ShisoRecipeDiscoveryCandidate, ShisoToolArgs } from '../../src/core/shiso/protocol';

function candidate(n: number, source: string): ShisoRecipeDiscoveryCandidate {
  const id = String(n).padStart(24, '0');
  return {
    candidate_id: `recipe-candidate-${id}`,
    url: `https://${source}/recipes/recipe-${n}`,
    title: `Recipe ${n} | ${source}`,
    source_name: source,
    selection_note: 'Provider-cited recipe page.',
    verification: 'provider_search_candidate',
  };
}

const OFFICIAL = candidate(1, 'chef-official.test');
const OTHER = candidate(2, 'independent-publisher.test');

function discoveryObservation(query: string, candidates: ShisoRecipeDiscoveryCandidate[]): ShisoObservation {
  return {
    ok: true,
    tool: 'discover_recipes',
    summary: `Found ${candidates.length} provider-cited recipe page candidates for "${query}".`,
    data: { query, candidates, verification: 'provider_search_candidate' },
  } as ShisoObservation;
}

function importComplete(candidate: ShisoRecipeDiscoveryCandidate): ShisoObservation {
  return {
    ok: true,
    tool: 'import_recipe',
    summary: `Imported "${candidate.title}" into an UNSAVED working recipe. Nothing has been saved to the Vault.`,
    data: {
      imported: true,
      saved: false,
      status: 'imported',
      working_recipe_id: 'wr-1',
      candidate_id: candidate.candidate_id,
      source_url: candidate.url,
      title: candidate.title,
      extraction_status: 'complete',
      extraction_method: 'json-ld',
      author: 'Bobby Flay',
      author_evidence: [{ name: 'Bobby Flay', source: 'json_ld_author' }],
    },
  } as ShisoObservation;
}

describe('KCI-01-F5 final remediation — attribution', () => {
  it('recognizes varying photography credit formatting', () => {
    expect(extractPhotographerNames('Photo by Peden + Munk')).toContain('Peden + Munk');
    expect(extractPhotographerNames('Photos by  Jane   Doe')).toContain('Jane Doe');
    expect(extractPhotographerNames('Photographed by Alex Smith')).toContain('Alex Smith');
    expect(extractPhotographerNames('Photography By Peden + Munk')).toContain('Peden + Munk');
  });

  it('preserves genuine co-authors while excluding photography credits', async () => {
    const html = `<html><head><meta name="author" content="Bobby Flay" /><script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org', '@type': 'Recipe', name: 'Steak',
      author: [{ '@type': 'Person', name: 'Bobby Flay' }, { '@type': 'Person', name: 'Carla Lalli Music' }, { '@type': 'Person', name: 'Peden + Munk' }],
      recipeIngredient: ['1 steak'], recipeInstructions: [{ '@type': 'HowToStep', text: 'Cook.' }],
    })}</script></head><body><p>Photography by Peden + Munk</p><ul><li>1 steak</li></ul><ol><li>Cook.</li></ol></body></html>`;
    const result = await grabRecipeFromWeb({ url: 'https://example.test/steak', html });
    const names = result.authorEvidence?.map((entry) => entry.name) ?? [];
    expect(names).toContain('Bobby Flay');
    expect(names).toContain('Carla Lalli Music');
    expect(names).not.toContain('Peden + Munk');
  });

  it('preserves dual-role author-photographers', async () => {
    const html = `<html><head><meta name="author" content="Jane Doe" /><script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org', '@type': 'Recipe', name: 'Soup',
      author: [{ '@type': 'Person', name: 'Jane Doe' }],
      recipeIngredient: ['1 carrot'], recipeInstructions: [{ '@type': 'HowToStep', text: 'Simmer.' }],
    })}</script></head><body><p>Recipe by Jane Doe</p><p>Photography by Jane Doe</p><ul><li>1 carrot</li></ul><ol><li>Simmer.</li></ol></body></html>`;
    const result = await grabRecipeFromWeb({ url: 'https://example.test/soup', html });
    expect(result.authorEvidence?.map((entry) => entry.name)).toContain('Jane Doe');
  });

  it('rejects genuinely conflicting authorship', () => {
    const outcome = evaluateRequestedAuthorIdentity('Bobby Flay', [
      { name: 'Bobby Flay', source: 'json_ld_author' },
      { name: 'Someone Else', source: 'json_ld_author' },
    ]);
    expect(outcome.status).toBe('ambiguous');
    expect(evaluateRequestedAuthorIdentity('Bobby Flay', [{ name: 'Someone Else', source: 'json_ld_author' }]).status).toBe('mismatch');
  });
});

describe('KCI-01-F5 final remediation — discovery', () => {
  it('detects single-publisher saturation and builds a bounded alternative query', () => {
    const objective = createRecipeDiscoveryObjective('Find a recipe by Bobby Flay online');
    expect(isSinglePublisherSaturation([OFFICIAL, candidate(3, 'chef-official.test')])).toBe(true);
    expect(isSinglePublisherSaturation([OFFICIAL, OTHER])).toBe(false);
    const query = buildPublisherDiverseDiscoveryQuery(objective, ['chef-official.test']);
    expect(query).toContain('-site:chef-official.test');
    expect(query).toContain('Bobby Flay');
  });

  it('performs bounded alternative discovery after saturated results and retains the official site candidate', async () => {
    const calls: ShisoToolArgs[] = [];
    const message = 'Find a recipe by Bobby Flay online';
    const outcome = await runShisoRecipeDiscoveryWorkflow({
      objective: createRecipeDiscoveryObjective(message),
      restrictions: classifyTurnRestrictions(message),
      availableTools: ['discover_recipes', 'import_recipe', 'save_working_recipe'],
      history: [],
      execute: async (args) => {
        calls.push(args);
        if (args.tool === 'discover_recipes') {
          if (calls.filter((entry) => entry.tool === 'discover_recipes').length === 1) {
            return discoveryObservation(args.query, [OFFICIAL, candidate(3, 'chef-official.test')]);
          }
          return discoveryObservation(args.query, [OFFICIAL, OTHER]);
        }
        if (args.tool === 'import_recipe') return importComplete(OTHER);
        throw new Error('unexpected');
      },
    });
    expect(outcome.completed).toBe(true);
    expect(calls.filter((entry) => entry.tool === 'discover_recipes')).toHaveLength(2);
    expect(outcome.progress.candidates.map((entry) => entry.source_name)).toContain('independent-publisher.test');
    expect(outcome.progress.candidates.map((entry) => entry.source_name)).toContain('chef-official.test');
  });

  it('enforces the discovery-query budget even when alternative discovery returns no usable results', () => {
    let progress = progressAfterDiscovery([OFFICIAL], emptyShisoRecipeDiscoveryProgress(), { query: 'q1' });
    progress = progressAfterDiscovery([], progress, { query: 'q2' });
    expect(progress.discovery_queries).toEqual(['q1', 'q2']);
    const afterBudget = progressAfterDiscovery([OTHER], progress, { query: 'q3' });
    expect(afterBudget.discovery_queries).toEqual(['q1', 'q2']);
  });
});
