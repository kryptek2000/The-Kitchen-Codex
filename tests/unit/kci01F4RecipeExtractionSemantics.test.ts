import { describe, expect, it } from 'vitest';
import { extractRecipeCard } from '../../server/recipeHtml';
import { grabRecipeFromWeb } from '../../server/recipeGrabber';

/**
 * Regression fixture mirrors the real www.gordonramsay.com/gr/recipes/jerk-chicken
 * failure structure: Recipe JSON-LD has sparse ingredient entries and NO
 * recipeInstructions, while the accessible recipe page publishes ingredients
 * and a numbered Method list in semantic HTML containers.
 */
function gordonStylePageHtml(): string {
  const jsonLd = {
    '@context': 'http://schema.org',
    '@type': 'Recipe',
    name: 'Jerk Chicken',
    recipeCategory: 'Chicken',
    image: {
      '@type': 'ImageObject',
      url: 'https://www.example-chef.test/assets/Jerk-Chicken-626.jpg',
    },
    description: 'Warm spiced roast chicken from the published recipe page.',
    prepTime: 'PT70M',
    cookTime: 'PT00H40M',
    totalTime: 'PT1H50M',
    recipeYield: '4',
    author: { '@type': 'Person', name: 'Gordon Ramsay' },
    recipeIngredient: [
      'Chicken legs',
      'Olive oil',
      'Worcestershire sauce',
      'Rice',
      'Thyme sprigs',
      'Scotch bonnet chillies',
    ],
  };
  return `<!doctype html><html><head>
    <title>Jerk Chicken Recipe | Example Chef Recipes</title>
    <meta name="description" content="Warm spiced roast chicken from the published recipe page." />
    <script type="application/ld+json">${JSON.stringify(jsonLd)}</script>
  </head><body>
    <section class="recipe-block-preview pure-g full-width-container clearfix">
      <div class="hero-title-recipe"><h2>Jerk Chicken</h2></div>
      <div class="recipe-container pure-g">
        <aside class="recipe-ingredients pure-u-1 pure-u-md-1-3">
          <h3>Ingredients</h3>
          <ul class="recipe-division">
            <li>4 large chicken legs, skin on, cut into drumsticks and thighs and scored</li>
            <li>Olive oil, for frying</li>
            <li>2 tbsp Worcestershire sauce</li>
            <li>Rice, to serve</li>
          </ul>
          <p><strong>For the marinade</strong></p>
          <ul class="recipe-division">
            <li>1–2 Scotch bonnet chillies, deseeded and finely chopped</li>
            <li>2 garlic cloves, peeled and crushed</li>
            <li>1 tsp ground cinnamon</li>
            <li>Freshly ground black pepper</li>
            <li>Olive oil</li>
          </ul>
        </aside>
        <article class="recipe-instructions pure-u-1 pure-u-md-2-3">
          <div class="cookieconsent-optin-necessary"><script src="//example.test/addthis.js"></script></div>
          <div class="social-share"><div class="addthis_sharing_toolbox"></div></div>
          <h3>Method</h3>
          <p>Serves 4</p>
          <ol class="recipe-division">
            <li><p>Preheat the oven to 220°C/Gas 7.</p></li>
            <li><p>Mix the marinade ingredients and coat the scored chicken. Marinate for at least 1 hour.</p></li>
            <li><p>Sear the chicken in an ovenproof pan until golden, then add the Worcestershire sauce.</p></li>
            <li><p>Cover and roast for 20 minutes until cooked through.</p></li>
            <li><p>Serve hot with rice.</p></li>
          </ol>
          <p><a href="https://example.test/book"><img src="book.jpg" alt="Book" /></a></p>
          <p><em>Gordon Ramsay</em><br><em>Ultimate Cookery Course</em></p>
        </article>
      </div>
    </section>
  </body></html>`;
}

describe('KCI-01-F4 shared Recipe Grabber semantic extraction', () => {
  it('completes the real Gordon Ramsay-style JSON-LD-without-instructions page from authored semantic HTML without inventing content', async () => {
    const url = 'https://www.example-chef.test/gr/recipes/jerk-chicken';
    const html = gordonStylePageHtml();
    const card = extractRecipeCard(html);
    expect(card?.kind).toBe('semantic');
    expect(card?.instructions).toHaveLength(5);
    expect(card?.ingredients.length).toBeGreaterThanOrEqual(9);

    const result = await grabRecipeFromWeb({ url, html });
    expect(result.extractionStatus).toBe('complete');
    expect(result.extractionIssues).toEqual([]);
    expect(result.title).toBe('Jerk Chicken');
    expect(result.author).toBe('Gordon Ramsay');
    expect(result.authorEvidence).toEqual([{ name: 'Gordon Ramsay', source: 'json_ld_author' }]);
    expect(result.servings).toBe(4);
    expect(result.prepTime).toBe('1 hr 10 mins');
    expect(result.cookTime).toBe('40 mins');
    expect(result.totalTime).toBe('1 hr 50 mins');
    expect(result.ingredients.map((ingredient) => ingredient.original)).toEqual([
      '4 large chicken legs, skin on, cut into drumsticks and thighs and scored',
      'Olive oil, for frying',
      '2 tbsp Worcestershire sauce',
      'Rice, to serve',
      '1–2 Scotch bonnet chillies, deseeded and finely chopped',
      '2 garlic cloves, peeled and crushed',
      '1 tsp ground cinnamon',
      'Freshly ground black pepper',
      'Olive oil',
    ]);
    expect(result.instructions.map((step) => step.text)).toEqual([
      'Preheat the oven to 220°C/Gas 7.',
      'Mix the marinade ingredients and coat the scored chicken. Marinate for at least 1 hour.',
      'Sear the chicken in an ovenproof pan until golden, then add the Worcestershire sauce.',
      'Cover and roast for 20 minutes until cooked through.',
      'Serve hot with rice.',
    ]);
    expect(result.instructions.some((step) => /©|Ultimate Cookery Course|Book/.test(step.text))).toBe(false);
    expect(result.extractionMethod).toContain('recipe-card:semantic');
    expect(result.sourceUrl).toBe(url);
  });

  it('supports accessible heading-section recipe pages without plugin-specific classes', async () => {
    const html = `<!doctype html><html><head><title>Herb Soup</title></head><body>
      <main>
        <h1>Herb Soup</h1>
        <section>
          <h2>Ingredients</h2>
          <ul>
            <li>2 cups vegetable broth</li>
            <li>1 cup chopped herbs</li>
          </ul>
          <h2>Instructions</h2>
          <ol>
            <li>Warm the broth in a saucepan.</li>
            <li>Stir in the herbs and serve.</li>
          </ol>
        </section>
      </main>
    </body></html>`;
    const result = await grabRecipeFromWeb({ html, url: 'https://example.test/herb-soup' });
    expect(result.extractionStatus).toBe('complete');
    expect(result.title).toBe('Herb Soup');
    expect(result.ingredients.map((ingredient) => ingredient.original)).toEqual([
      '2 cups vegetable broth',
      '1 cup chopped herbs',
    ]);
    expect(result.instructions.map((step) => step.text)).toEqual([
      'Warm the broth in a saucepan.',
      'Stir in the herbs and serve.',
    ]);
    expect(result.extractionMethod).toContain('recipe-card:semantic');
  });

  it('never invents cooking instructions when the semantic method section has no authored steps', async () => {
    const html = `<!doctype html><html><head>
      <script type="application/ld+json">${JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'Recipe',
        name: 'Partial Marinade',
        author: { '@type': 'Person', name: 'Example Chef' },
        recipeIngredient: ['1 cup olive oil', '2 garlic cloves'],
      })}</script>
    </head><body>
      <aside class="recipe-ingredients"><h3>Ingredients</h3><ul><li>1 cup olive oil</li><li>2 garlic cloves</li></ul></aside>
      <article class="recipe-instructions"><h3>Method</h3><p>Serves 4</p><p><em>Example Chef</em></p></article>
    </body></html>`;
    const result = await grabRecipeFromWeb({ html, url: 'https://example.test/partial' });
    expect(result.extractionStatus).toBe('incomplete');
    expect(result.instructions).toEqual([]);
    expect(result.extractionIssues).toContain('No cooking instructions were extracted.');
    expect(result.author).toBe('Example Chef');
    expect(result.rawMarkdown).not.toContain('## 🍳 Instructions');
  });
});
