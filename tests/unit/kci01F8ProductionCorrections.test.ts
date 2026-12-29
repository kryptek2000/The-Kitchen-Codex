import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { grabRecipeFromWeb } from '../../server/recipeGrabber';
import { parseRequestedRecipeAuthor } from '../../src/core/shiso/recipeAuthorIdentity';

const fixture = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'fixtures',
  'pbsItalianAmericanLasagna.html',
);

describe('KCI-01-F8 production-path corrections', () => {
  it('extracts the PBS visible byline when JSON-LD Recipe omits author', async () => {
    const html = readFileSync(fixture, 'utf8');
    const result = await grabRecipeFromWeb({
      url: 'https://www.pbs.org/food/recipes/italian-american-lasagna',
      html,
    });
    expect(result.author).toBe('Lidia Bastianich');
    expect(result.authorEvidence).toEqual(
      expect.arrayContaining([{ name: 'Lidia Bastianich', source: 'visible_byline' }]),
    );
    expect(result.ingredients).toHaveLength(8);
    expect(result.instructions).toHaveLength(6);
    expect(result.extractionStatus).toBe('complete');
    expect(result.instructions[0]?.text).toMatch(/Line a sieve/);
    expect(result.instructions[5]?.text).toMatch(/Uncover the lasagna/);
  });

  it('preserves the exact Lidia dish-and-author request constraint', () => {
    expect(
      parseRequestedRecipeAuthor('Find a recipe for lasagna by Lidia Bastianich online and import it for review')?.display_name,
    ).toBe('Lidia Bastianich');
  });
});
