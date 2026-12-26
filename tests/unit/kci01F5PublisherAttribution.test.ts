import { describe, expect, it } from 'vitest';
import { grabRecipeFromWeb, extractPhotographerNames } from '../../server/recipeGrabber';

const BON_APPETIT_HTML = `
<html>
<head>
  <meta name="author" content="Bobby Flay" />
  <meta property="og:site_name" content="Bon Appétit" />
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "Recipe",
    "name": "Perfect Porterhouse Steak",
    "author": [
      { "@type": "Person", "name": "Bobby Flay", "sameAs": "https://www.bonappetit.com/contributor/bobby-flay" },
      { "@type": "Person", "name": "Peden + Munk", "sameAs": "https://www.bonappetit.com/contributor/peden-+ munk" }
    ],
    "recipeIngredient": ["1 Porterhouse steak", "1 tablespoon vegetable oil"],
    "recipeInstructions": [{ "@type": "HowToStep", "text": "Broil the steak." }]
  }
  </script>
</head>
<body>
  <h1>Perfect Porterhouse Steak</h1>
  <p>By Bobby Flay, Peden + Munk</p>
  <p>Photography by Peden + Munk</p>
  <ul><li>1 Porterhouse steak</li><li>1 tablespoon vegetable oil</li></ul>
  <ol><li>Broil the steak.</li></ol>
</body>
</html>
`;

describe('KCI-01-F5 publisher-aware attribution', () => {
  it('does not treat Bon Appétit photographer credits as recipe authorship', async () => {
    const result = await grabRecipeFromWeb({ url: 'https://www.bonappetit.com/recipe/perfect-porterhouse-steak', html: BON_APPETIT_HTML });
    expect(result.author).toBe('Bobby Flay');
    expect(result.authorEvidence).toEqual([{ name: 'Bobby Flay', source: 'json_ld_author' }, { name: 'Bobby Flay', source: 'meta_author' }]);
    expect(result.authorEvidence?.some((entry) => /Peden/i.test(entry.name))).toBe(false);
  });

  it('extracts explicit photography credits from visible text', () => {
    expect(extractPhotographerNames('Recipe by Bobby Flay\nPhotography by Peden + Munk')).toContain('Peden + Munk');
  });
});
it('uses a visible recipe byline while ignoring credits and unrelated cards', async () => {
  const html = `<meta property="og:site_name" content="PBS Food">
    <script type="application/ld+json">{"@type":"Recipe","name":"Italian-American Lasagna",
      "recipeIngredient":["1 cup sauce"],"recipeInstructions":["Bake."]}</script>
    <h1>Italian-American Lasagna</h1><div class="byline">By <a>Lidia Bastianich</a></div>
    <p>Edited by Other Person</p><figure><p>By Photo Credit</p></figure>
    <aside><p>By Unrelated Person</p></aside><h2>Comments</h2><p>By Comment Author</p>`;
  const result = await grabRecipeFromWeb({ html, url: 'https://example.test/lasagna' });
  expect(result.authorEvidence).toEqual([{ name: 'Lidia Bastianich', source: 'visible_byline' }]);
  expect(result.author).toBe('Lidia Bastianich');
});
