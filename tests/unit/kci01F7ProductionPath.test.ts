import { describe, expect, it } from 'vitest';
import { parseRequestedRecipeAuthor } from '../../src/core/shiso/recipeAuthorIdentity';
import { recipeTitleFromUrl, sourceNameOf } from '../../server/recipeDiscovery';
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
});
