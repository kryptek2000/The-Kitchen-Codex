import { describe, expect, it } from 'vitest';
import { parseRequestedRecipeAuthor } from '../../src/core/shiso/recipeAuthorIdentity';
import { applyPublisherExclusions, recipeTitleFromUrl, sourceNameOf } from '../../server/recipeDiscovery';
import { grabRecipeFromWeb } from '../../server/recipeGrabber';

describe('KCI-01-F7 production-path corrections', () => {
  it('extracts the author from natural dish-and-author phrasing', () => {
    expect(parseRequestedRecipeAuthor('Find a recipe for lasagna by Lidia Bastianich online and import it for review')?.display_name)
      .toBe('Lidia Bastianich');
  });

  it('derives distinct honest titles from URL paths when citations have no title', () => {
    const a = recipeTitleFromUrl('https://www.marthastewart.com/recipe/roast-chicken');
    const b = recipeTitleFromUrl('https://www.marthastewart.com/recipe/lemon-pasta');
    expect(a).toBe('Roast Chicken');
    expect(b).toBe('Lemon Pasta');
    expect(a).not.toBe(b);
    expect(sourceNameOf('https://www.marthastewart.com/recipe/roast-chicken')).toBe('marthastewart.com');
  });

  it('preserves separate instruction paragraphs instead of collapsing the method', async () => {
    const html = `<html><head><script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org', '@type': 'Recipe', name: 'Lasagna',
      author: { '@type': 'Person', name: 'Lidia Bastianich' },
      recipeIngredient: ['1 box lasagna noodles'],
      recipeInstructions: ['Boil the noodles until al dente.', 'Layer noodles with sauce and cheese.', 'Bake until bubbling.'],
    })}</script></head><body><ul><li>1 box lasagna noodles</li></ul><ol><li>Boil the noodles until al dente.</li><li>Layer noodles with sauce and cheese.</li><li>Bake until bubbling.</li></ol></body></html>`;
    const result = await grabRecipeFromWeb({ url: 'https://example.test/lasagna', html });
    expect(result.instructions.map((step) => step.text)).toEqual([
      'Boil the noodles until al dente.',
      'Layer noodles with sauce and cheese.',
      'Bake until bubbling.',
    ]);
  });

  it('removes excluded publishers even when every candidate is excluded', () => {
    const candidates = [
      { candidate_id: 'a', url: 'https://www.foodnetwork.com/recipes/a', title: 'A', source_name: 'foodnetwork.com', verification: 'provider_search_candidate' },
      { candidate_id: 'b', url: 'https://www.foodnetwork.com/recipes/b', title: 'B', source_name: 'foodnetwork.com', verification: 'provider_search_candidate' },
    ] as const;
    expect(applyPublisherExclusions(candidates, ['foodnetwork.com'])).toEqual([]);
    expect(applyPublisherExclusions(candidates, ['other.test'])).toHaveLength(2);
  });

  it('distinguishes visible author byline from photographer/editor credits', async () => {
    const html = `<html><head><script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org', '@type': 'Recipe', name: 'Lasagna',
      author: [{ '@type': 'Person', name: 'Lidia Bastianich' }, { '@type': 'Person', name: 'Photo Person' }, { '@type': 'Person', name: 'Edit Person' }],
      recipeIngredient: ['1 box lasagna noodles'],
      recipeInstructions: ['Boil noodles.', 'Bake.'],
    })}</script></head><body><p>Recipe by Lidia Bastianich</p><p>Photography by Photo Person</p><p>Edited by Edit Person</p><ul><li>1 box lasagna noodles</li></ul><ol><li>Boil noodles.</li><li>Bake.</li></ol></body></html>`;
    const result = await grabRecipeFromWeb({ url: 'https://example.test/lasagna', html });
    const names = result.authorEvidence?.map((entry) => entry.name) ?? [];
    expect(names).toContain('Lidia Bastianich');
    expect(names).not.toContain('Photo Person');
  });

  it('extracts visible byline authorship without JSON-LD and excludes photographer/editor/publisher credits', async () => {
    const html = `<html><head><meta property="og:site_name" content="Example Publisher" /></head><body><h1>Lasagna</h1><p class="byline">By Lidia Bastianich</p><p>Photography by Photo Person</p><p>Edited by Edit Person</p><p>Published by Example Publisher</p><ul><li>1 box lasagna noodles</li></ul><ol><li>Boil noodles.</li><li>Bake.</li></ol></body></html>`;
    const result = await grabRecipeFromWeb({ url: 'https://example.test/lasagna', html });
    expect(result.authorEvidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'Lidia Bastianich', source: 'visible_byline' }),
    ]));
    const names = result.authorEvidence?.map((entry) => entry.name) ?? [];
    expect(names).not.toContain('Photo Person');
    expect(names).not.toContain('Edit Person');
    expect(names).not.toContain('Example Publisher');
  });

  it('preserves paragraph boundaries in free-text HTML recipe extraction', async () => {
    const html = `<html><body><h1>Soup</h1><h2>Ingredients</h2><ul><li>1 carrot</li></ul><h2>Method</h2><p>Peel the carrot.</p><p>Simmer for 20 minutes.</p></body></html>`;
    const result = await grabRecipeFromWeb({ url: 'https://example.test/soup', html });
    expect(result.instructions.map((step) => step.text)).toEqual(['Peel the carrot.', 'Simmer for 20 minutes.']);
  });
});
