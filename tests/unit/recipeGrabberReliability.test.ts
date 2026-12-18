import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanHtmlToText,
  extractJsonLd,
  grabRecipeFromWeb,
  parseRecipeFromJsonLd,
  parseRecipeYieldInfo,
} from "../../server/recipeGrabber";
import { decodeHtmlEntities, extractRecipeCard } from "../../server/recipeHtml";
import { getGemini } from "../../server/geminiClient.js";
import {
  parseObsidianRecipeMarkdown,
  serializeRecipeToObsidianMarkdown,
} from "../../src/utils/markdownParser";
import type { ObsidianRecipe } from "../../src/types";

vi.mock("../../server/geminiClient.js", () => ({ getGemini: vi.fn(() => null) }));

const ENV_KEYS = [
  "GEMINI_API_KEY",
  "OPENROUTER_API_KEY",
  "DEEPSEEK_API_KEY",
  "AI_ENDPOINT_TOKEN",
  "KITCHEN_CODEX_TEXT_PROVIDER",
  "KITCHEN_CODEX_TEXT_MODEL",
] as const;

beforeEach(() => {
  for (const key of ENV_KEYS) vi.stubEnv(key, "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const SHAKSHUKA_HTML = `
<!doctype html>
<html>
<head>
  <title>shakshuka &#8211; smitten kitchen</title>
  <meta property="og:description" content="I bet it&#8217;s been way too long since you last had eggs poached in a spicy tomato sauce." />
  <meta property="og:site_name" content="Smitten Kitchen" />
  <meta property="og:image" content="https://smittenkitchen.example/shakshuka.jpg" />
</head>
<body>
  <nav><a href="/">Skip to content</a><a href="/recipes">Recipes</a></nav>
  <main>
    <div class="hrecipe h-recipe jetpack-recipe" itemscope itemtype="https://schema.org/Recipe">
      <h3 class="p-name jetpack-recipe-title fn" itemprop="name">Shakshuka (Eggs Poached in Spicy Tomato Sauce)</h3>
      <ul class="jetpack-recipe-meta">
        <li class="jetpack-recipe-servings"><strong>Servings: </strong>3 to 6</li>
        <li class="jetpack-recipe-time"><time datetime="P0DT0H45M0S" itemprop="totalTime"><strong>Time:</strong> <span class="time">45 minutes</span></time></li>
        <li class="jetpack-recipe-source"><strong>Source: </strong><a href="https://saveur.example/recipe">Adapted from Saveur</a></li>
      </ul>
      <div class="jetpack-recipe-content">
        <div class="jetpack-recipe-ingredients"><ul>
          <li class="jetpack-recipe-ingredient" itemprop="recipeIngredient">1/4 cup olive oil</li>
          <li class="jetpack-recipe-ingredient" itemprop="recipeIngredient">5 Anaheim chiles or 3 jalape&ntilde;os, stemmed, seeded, and finely chopped</li>
          <li class="jetpack-recipe-ingredient" itemprop="recipeIngredient">1 small yellow onion, chopped</li>
          <li class="jetpack-recipe-ingredient" itemprop="recipeIngredient">5 cloves garlic, thinly sliced</li>
          <li class="jetpack-recipe-ingredient" itemprop="recipeIngredient">1 teaspoon ground cumin</li>
          <li class="jetpack-recipe-ingredient" itemprop="recipeIngredient">1 tablespoon paprika</li>
          <li class="jetpack-recipe-ingredient" itemprop="recipeIngredient">1 28-ounce can whole peeled tomatoes</li>
          <li class="jetpack-recipe-ingredient" itemprop="recipeIngredient">Kosher salt, to taste</li>
          <li class="jetpack-recipe-ingredient" itemprop="recipeIngredient">6 eggs</li>
          <li class="jetpack-recipe-ingredient" itemprop="recipeIngredient">1/2 cup feta cheese, crumbled</li>
          <li class="jetpack-recipe-ingredient" itemprop="recipeIngredient">1 tablespoon chopped flat-leaf parsley</li>
          <li class="jetpack-recipe-ingredient" itemprop="recipeIngredient">Warm pitas, for serving</li>
        </ul></div>
        <div class="jetpack-recipe-directions e-instructions">
          <strong>Make the sauce:</strong> Heat oil in a deep 11- to 12-inch skillet over medium-high heat. Add chiles and onions and cook until soft and golden brown, about 6 minutes. Add garlic, cumin, and paprika, and cook about 2 more minutes.</p>
          <p>Pour liquid from the can of tomatoes into the skillet and add the tomatoes, one at a time, crushing them with your hands. Add 1/2 cup water, reduce the heat to medium, and simmer until thickened slightly, about 15 minutes. Season with salt.</p>
          <p><strong>10 minutes before serving, add the eggs:</strong> Make divots in the sauce and crack an egg into each. Cover and cook until the yolks are just set, about 5 minutes. Scatter with feta and parsley and serve with pitas.</p>
          <p>&#x2A; <strong>Note:</strong> The trickiest part of any baked egg dish is getting the eggs exactly right, neither undercooked or hard-boiled.</p>
        </div>
      </div>
    </div>
    <section class="comments"><p>Reader comment: I skipped the onions and it was still delicious. Reply logged in.</p></section>
  </main>
</body>
</html>`;

const RECIPETIN_HTML = `
<!doctype html>
<html>
<head>
  <title>JB&#039;s Crispy Cheese Balls - RecipeTin Eats</title>
  <meta property="og:site_name" content="RecipeTin Eats" />
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "WebPage", "name": "JB's Crispy Cheese Balls" },
      {
        "@type": "Recipe",
        "name": "JB&#39;s Crispy Cheese Balls",
        "description": "Recipe video above. Crispy fried cheese balls that taste like cheesy arancini, but faster to make. Serve hot with parsley and sour cream (see Note 3).",
        "recipeYield": ["12", "12 cheese balls"],
        "prepTime": "PT10M",
        "cookTime": "PT4M",
        "totalTime": "PT44M",
        "recipeIngredient": [
          "Cheese - either option 1 or 2 below",
          "3 tbsp plain flour / all-purpose flour ((we use 15 ml tablespoons - Note 1) - can use gluten free flour )",
          "1 large egg ((50-55g/2oz) (Note 2))",
          "1/4 tsp black pepper",
          "3 - 3 1/2 cups oil for frying ( - 4cm / 1.6&quot; depth in small saucepan)",
          "125g mozzarella cheese",
          "50g aged cheddar cheese",
          "175g shredded cheese blend",
          "25g pre-shredded parmesan"
        ],
        "recipeInstructions": [
          {
            "@type": "HowToSection",
            "name": "ABBREVIATED RECIPE",
            "itemListElement": [
              { "@type": "HowToStep", "text": "Mix, refrigerate 30 min. Roll balls, fry 2 min." }
            ]
          },
          {
            "@type": "HowToSection",
            "name": "FULL RECIPE",
            "itemListElement": [
              { "@type": "HowToStep", "text": "Mix - Put the cheeses (either Option 1 or 2), flour, egg and pepper into a bowl then mix with your hands until it forms a sticky dough." },
              { "@type": "HowToStep", "text": "Refrigerate for 30 minutes, roll 12 balls, then fry for 2 minutes until deep golden." }
            ]
          }
        ]
      }
    ]
  }
  </script>
</head>
<body>
  <div class="wprm-recipe-container">
    <div class="wprm-recipe wprm-recipe-template-test">
      <h2 class="wprm-recipe-name">JB&#039;s Crispy Cheese Balls</h2>
      <div class="wprm-recipe-summary">Recipe video above. Crispy fried cheese balls.</div>
      <div class="wprm-recipe-ingredients-container" data-servings="12">
        <div class="wprm-recipe-ingredient-group">
          <ul>
            <li class="wprm-recipe-ingredient"><input class="wprm-checkbox" aria-label="Cheese - either option 1 or 2 below" /></li>
            <li class="wprm-recipe-ingredient"><input class="wprm-checkbox" aria-label="3 tbsp plain flour / all-purpose flour &ndash; Note 1" /></li>
            <li class="wprm-recipe-ingredient"><input class="wprm-checkbox" aria-label="1 large egg &ndash; Note 2" /></li>
            <li class="wprm-recipe-ingredient"><input class="wprm-checkbox" aria-label="1/4 tsp black pepper" /></li>
            <li class="wprm-recipe-ingredient"><input class="wprm-checkbox" aria-label="3 &ndash; 3 1/2 cups oil for frying" /></li>
          </ul>
        </div>
        <div class="wprm-recipe-ingredient-group">
          <h4 class="wprm-recipe-group-name">Cheese option 1 &ndash; best (Note 3)</h4>
          <ul>
            <li class="wprm-recipe-ingredient"><input class="wprm-checkbox" aria-label="125g mozzarella cheese, shredded" /></li>
            <li class="wprm-recipe-ingredient"><input class="wprm-checkbox" aria-label="50g aged cheddar cheese, shredded" /></li>
          </ul>
        </div>
        <div class="wprm-recipe-ingredient-group">
          <h4 class="wprm-recipe-group-name">Cheese option 2 &ndash; handy! (Note 3)</h4>
          <ul>
            <li class="wprm-recipe-ingredient"><input class="wprm-checkbox" aria-label="175g shredded cheese blend" /></li>
            <li class="wprm-recipe-ingredient"><input class="wprm-checkbox" aria-label="25g pre-shredded parmesan" /></li>
          </ul>
        </div>
      </div>
      <div class="wprm-recipe-instructions-container">
        <div class="wprm-recipe-instruction-group">
          <h4 class="wprm-recipe-group-name">ABBREVIATED RECIPE</h4>
          <div class="wprm-recipe-instruction-text">Mix, refrigerate 30 min. Roll balls, fry 2 min.</div>
        </div>
        <div class="wprm-recipe-instruction-group">
          <h4 class="wprm-recipe-group-name">FULL RECIPE</h4>
          <div class="wprm-recipe-instruction-text">Mix &ndash; Put the cheeses (either Option 1 or 2), flour, egg and pepper into a bowl until it forms a sticky dough.</div>
          <div class="wprm-recipe-instruction-text">Refrigerate for 30 minutes, roll 12 balls, then fry for 2 minutes until deep golden.</div>
        </div>
      </div>
      <div class="wprm-recipe-notes-container">
        <div class="wprm-recipe-notes">
          <span style="display: block;"><strong>1. Flour &ndash;</strong> We use 15 ml tablespoons.</span>
          <span style="display: block;"><strong>3. Cheese</strong> &ndash; Freshly shredded melts more smoothly.</span>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;

describe("RGI-01 — HTML entity decoding and HTML boundaries", () => {
  it("decodes named, numeric and double-encoded entities into safe plain text", () => {
    expect(decodeHtmlEntities("JB&#039;s &amp; &quot;melt&#8211;in&#8211;the&#8211;mouth&quot; jalape&ntilde;o")).toBe(
      "JB's & \"melt–in–the–mouth\" jalapeño"
    );
    expect(decodeHtmlEntities("&amp;#39;double&amp;#39;")).toBe("'double'");
  });

  it("preserves paragraph and list boundaries and removes page chrome", () => {
    const html = `
      <nav>Home Recipes About</nav>
      <article>
        <p>First paragraph.</p>
        <p>Second paragraph with <strong>bold</strong> text.</p>
        <ul><li>Line one</li><li>Line two</li></ul>
      </article>
      <section class="comments"><p>Reader comment should not appear.</p></section>
      <script>window.junk = "<p>not text</p>";</script>
    `;
    const text = cleanHtmlToText(html);
    expect(text.split("\n")).toEqual([
      "First paragraph.",
      "Second paragraph with bold text.",
      "Line one",
      "Line two",
    ]);
    expect(text).not.toContain("Reader comment");
    expect(text).not.toContain("window.junk");
  });
});

describe("RGI-01 — mandatory owner regression: Smitten Kitchen Shakshuka", () => {
  it("recovers the authored Jetpack recipe card, preserves yield range and excludes comments/nav", async () => {
    const result = await grabRecipeFromWeb({
      html: SHAKSHUKA_HTML,
      url: "https://smittenkitchen.com/2010/04/shakshuka/",
    });

    expect(result.title).toBe("Shakshuka (Eggs Poached in Spicy Tomato Sauce)");
    expect(result.ingredients).toHaveLength(12);
    expect(result.ingredients[0].original).toBe("1/4 cup olive oil");
    expect(result.ingredients[1].original).toContain("jalapeños");
    expect(result.instructions).toHaveLength(3);
    expect(result.instructions[0].text).toMatch(/^Make the sauce:/);
    expect(result.instructions[1].text).toMatch(/^Pour liquid/);
    expect(result.instructions[2].text).toMatch(/^10 minutes before serving/);
    expect(result.totalTime).toBe("45 minutes");
    expect(result.servings).toBeUndefined();
    expect(result.yieldLabel).toBe("3 to 6 servings");
    expect(result.notes).toContain("Note: The trickiest part");
    expect(result.callouts).toEqual([
      { type: "note", title: "Source attribution", content: "Adapted from Saveur" },
    ]);
    expect(result.source).toBe("Smitten Kitchen");
    expect(result.image).toBe("https://smittenkitchen.example/shakshuka.jpg");
    expect(result.extractionStatus).toBe("complete");
    expect(result.extractionMethod).toBe("recipe-card:jetpack");
    expect(result.description).toContain("I bet it’s been way too long");
    expect(result.notes).not.toBe(result.description);
    expect(JSON.stringify(result)).not.toContain("Reader comment");
    expect(JSON.stringify(result)).not.toContain("Skip to content");
    expect(JSON.stringify(result)).not.toContain("&#");
    expect(result.rawMarkdown).toContain('yield: "3 to 6 servings"');
    expect(result.rawMarkdown).not.toContain("servings: 3");
  });
});

describe("RGI-01 — mandatory owner regression: RecipeTin Eats cheese balls", () => {
  it("preserves ingredient alternatives as explicit choices, dedupes description, and extracts authored notes", async () => {
    const result = await grabRecipeFromWeb({
      html: RECIPETIN_HTML,
      url: "https://www.recipetineats.com/crispy-cheese-balls/",
    });

    expect(result.title).toBe("JB's Crispy Cheese Balls");
    expect(result.description).toContain("arancini");
    expect(result.description).not.toContain("&#39;");
    expect(result.notes).toContain("1. Flour – We use 15 ml tablespoons.");
    expect(result.notes).toContain("3. Cheese – Freshly shredded melts more smoothly.");
    expect(result.notes).not.toBe(result.description);
    expect(result.notes).not.toContain("arancini");
    expect(result.callouts).toEqual([]);

    expect(result.ingredients.map((ingredient) => ingredient.original)).toEqual([
      "3 tbsp plain flour / all-purpose flour – Note 1",
      "1 large egg – Note 2",
      "1/4 tsp black pepper",
      "3 – 3 1/2 cups oil for frying",
    ]);
    expect(result.ingredientChoices).toHaveLength(1);
    expect(result.ingredientChoices![0].label).toBe("Cheese");
    expect(result.ingredientChoices![0].options.map((option) => option.label)).toEqual([
      "Cheese option 1 – best (Note 3)",
      "Cheese option 2 – handy! (Note 3)",
    ]);
    expect(result.ingredientChoices![0].options[0].ingredients.map((ing) => ing.original)).toEqual([
      "125g mozzarella cheese, shredded",
      "50g aged cheddar cheese, shredded",
    ]);
    expect(result.ingredientChoices![0].options[1].ingredients.map((ing) => ing.original)).toEqual([
      "175g shredded cheese blend",
      "25g pre-shredded parmesan",
    ]);

    expect(result.instructions).toHaveLength(2);
    expect(result.instructions.map((step) => step.text).join(" ")).not.toMatch(/refrigerate 30 min\. Roll/);
    expect(result.instructions[0].text).toContain("Option 1 or 2");
    expect(result.totalTime).toBe("44 mins");
    expect(result.servings).toBeUndefined();
    expect(result.yieldLabel).toBe("12 cheese balls");
    expect(result.extractionStatus).toBe("complete");
    expect(result.extractionMethod).toBe("json-ld+recipe-card:wprm");
    expect(JSON.stringify(result)).not.toContain("&quot;");
    expect(JSON.stringify(result)).not.toContain("&ndash;");
  });

  it("extracts the same WPRM card when HTML is pasted directly", async () => {
    const result = await grabRecipeFromWeb({ html: RECIPETIN_HTML });
    expect(result.extractionStatus).toBe("complete");
    expect(result.ingredientChoices).toHaveLength(1);
    expect(result.instructions).toHaveLength(2);
  });
});

describe("RGI-01 — JSON-LD structure, metadata and completeness", () => {
  it("handles nested mainEntity JSON-LD, HowToSection instructions, ISO times and yield labels", () => {
    const html = `
      <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@type": "WebPage",
        "mainEntity": {
          "@type": ["Recipe"],
          "name": "Nested &amp; Decoded Soup",
          "description": "A cozy soup &amp; herbs.",
          "recipeYield": "4 to 6 servings",
          "prepTime": "P0Y0M0DT0H10M0.000S",
          "cookTime": "PT0H20M0.000S",
          "totalTime": "P0Y0M0DT0H35M0.000S",
          "recipeIngredient": ["2 cups broth", "1 cup &quot;tomatoes&quot;"],
          "recipeInstructions": {
            "@type": "HowToSection",
            "name": "Simmer",
            "itemListElement": [
              {"@type": "HowToStep", "text": "Bring broth to a simmer."},
              {"@type": "HowToStep", "text": "Add tomatoes &amp; herbs."}
            ]
          }
        }
      }
      </script>`;
    const jsonLd = extractJsonLd(html);
    const result = parseRecipeFromJsonLd(jsonLd, "https://example.com/soup", "Example Kitchen");
    expect(result).not.toBeNull();
    expect(result!.title).toBe("Nested & Decoded Soup");
    expect(result!.prepTime).toBe("10 mins");
    expect(result!.cookTime).toBe("20 mins");
    expect(result!.totalTime).toBe("35 mins");
    expect(result!.servings).toBeUndefined();
    expect(result!.yieldLabel).toBe("4 to 6 servings");
    expect(result!.ingredients.map((ing) => ing.original)).toEqual(["2 cups broth", '1 cup "tomatoes"']);
    expect(result!.instructions.map((step) => step.text)).toEqual([
      "Bring broth to a simmer.",
      "Add tomatoes & herbs.",
    ]);
    expect(result!.notes).toBe("");
    expect(result!.callouts).toEqual([]);
    expect(result!.source).toBe("Example Kitchen");
    expect(result!.extractionStatus).toBe("complete");
  });

  it("marks an incomplete extraction honestly while preserving recovered content", async () => {
    const html = `
      <html><head><script type="application/ld+json">
      {"@context":"https://schema.org","@type":"Recipe","name":"Partial Sauce","recipeIngredient":["2 tomatoes"],"recipeInstructions":[]}
      </script></head><body><p>Simmer the tomatoes.</p></body></html>`;
    const result = await grabRecipeFromWeb({ html, url: "https://example.com/partial" });
    expect(result.extractionStatus).toBe("incomplete");
    expect(result.extractionIssues).toContain("No cooking instructions were extracted.");
    expect(result.ingredients).toHaveLength(1);
    expect(result.instructions).toHaveLength(0);
    expect(result.rawMarkdown).not.toContain("## 🍳 Instructions");
  });

  it("extracts pasted plain recipe text with section parsing and entity decoding", async () => {
    const pasted = `Herb Omelette

Ingredients
- 2 large eggs
- 1 tbsp chopped chives
- Salt &amp; pepper

Instructions
1. Whisk the eggs with chives and seasoning.
2. Cook in a buttered skillet until just set.

Notes
Serve immediately with toast.`;
    const result = await grabRecipeFromWeb({ rawText: pasted });
    expect(result.title).toBe("Herb Omelette");
    expect(result.ingredients.map((ing) => ing.original)).toEqual([
      "2 large eggs",
      "1 tbsp chopped chives",
      "Salt & pepper",
    ]);
    expect(result.instructions.map((step) => step.text)).toEqual([
      "Whisk the eggs with chives and seasoning.",
      "Cook in a buttered skillet until just set.",
    ]);
    expect(result.notes).toBe("Serve immediately with toast.");
    expect(result.extractionStatus).toBe("complete");
    expect(result.extractionMethod).toBe("heuristic:text");
    expect(result.prepTime).toBe("");
    expect(result.servings).toBeUndefined();
  });

  it("preserves person-serving counts but never converts item or range yields into a count", () => {
    expect(parseRecipeYieldInfo("4 servings")).toEqual({ servings: 4 });
    expect(parseRecipeYieldInfo("Serves 4")).toEqual({ servings: 4 });
    expect(parseRecipeYieldInfo("6 people")).toEqual({ servings: 6 });
    expect(parseRecipeYieldInfo(["12", "12 cheese balls"])).toEqual({
      yieldLabel: "12 cheese balls",
    });
    expect(parseRecipeYieldInfo("about 30 cookies")).toEqual({
      yieldLabel: "about 30 cookies",
    });
    expect(parseRecipeYieldInfo("1 loaf (16 pieces)")).toEqual({
      yieldLabel: "1 loaf (16 pieces)",
    });
    expect(parseRecipeYieldInfo("3 to 6 servings")).toEqual({
      yieldLabel: "3 to 6 servings",
    });
  });

  it("does not invoke the AI provider for complete pasted text with explicit sections", async () => {
    const generateContent = vi.fn();
    vi.mocked(getGemini).mockClear();
    vi.mocked(getGemini).mockReturnValue({ models: { generateContent } } as any);
    try {
      const result = await grabRecipeFromWeb({
        rawText: `Simple Herb Omelette

Ingredients
- 2 eggs
- 1 tbsp chives

Instructions
1. Whisk the eggs.
2. Cook until set.`,
      });
      expect(result.extractionStatus).toBe("complete");
      expect(result.extractionMethod).toBe("heuristic:text");
      expect(getGemini).not.toHaveBeenCalled();
      expect(generateContent).not.toHaveBeenCalled();
    } finally {
      vi.mocked(getGemini).mockReturnValue(null);
    }
  });

  it("exposes recipe-card extraction directly for common markup", () => {
    const card = extractRecipeCard(RECIPETIN_HTML);
    expect(card?.kind).toBe("wprm");
    expect(card?.ingredientGroups).toHaveLength(3);
    expect(extractRecipeCard(SHAKSHUKA_HTML)?.kind).toBe("jetpack");
  });

  it("extracts Tasty Recipes and generic microdata cards when JSON-LD is absent", async () => {
    const tastyHtml = `<html><body><div class="tasty-recipes">
      <h2 class="tasty-recipes-title">Tasty Pasta</h2>
      <div class="tasty-recipes-yield">Yield: 4 servings</div>
      <div class="tasty-recipes-ingredients"><ul><li>8 oz pasta</li><li>1 cup &amp; sauce</li></ul></div>
      <div class="tasty-recipes-instructions"><ol><li>Boil the pasta.</li><li>Toss with sauce.</li></ol></div>
      <div class="tasty-recipes-notes"><p>Reserve pasta water.</p></div>
    </div></body></html>`;
    const tasty = await grabRecipeFromWeb({ html: tastyHtml });
    expect(tasty.extractionStatus).toBe("complete");
    expect(tasty.extractionMethod).toBe("recipe-card:tasty-recipes");
    expect(tasty.title).toBe("Tasty Pasta");
    expect(tasty.servings).toBe(4);
    expect(tasty.ingredients.map((ing) => ing.original)).toEqual(["8 oz pasta", "1 cup & sauce"]);
    expect(tasty.instructions.map((step) => step.text)).toEqual(["Boil the pasta.", "Toss with sauce."]);
    expect(tasty.notes).toBe("Reserve pasta water.");

    const microdataHtml = `<html><body><div itemscope itemtype="https://schema.org/Recipe">
      <h1 itemprop="name">Micro Soup</h1>
      <span itemprop="recipeYield">4 servings</span>
      <ul><li itemprop="recipeIngredient">1 cup broth</li><li itemprop="recipeIngredient">2 carrots</li></ul>
      <div itemprop="recipeInstructions"><ol><li>Simmer the broth.</li><li>Add the carrots.</li></ol></div>
      <div class="recipe-notes">Season at the end.</div>
    </div></body></html>`;
    const micro = await grabRecipeFromWeb({ html: microdataHtml });
    expect(micro.extractionStatus).toBe("complete");
    expect(micro.extractionMethod).toBe("recipe-card:microdata");
    expect(micro.title).toBe("Micro Soup");
    expect(micro.servings).toBe(4);
    expect(micro.ingredients).toHaveLength(2);
    expect(micro.instructions).toHaveLength(2);
    expect(micro.notes).toBe("Season at the end.");
  });
});

function recipeForCanonicalSave(
  grabbed: Awaited<ReturnType<typeof grabRecipeFromWeb>>,
  extra: Partial<ObsidianRecipe> = {}
): Partial<ObsidianRecipe> {
  return {
    id: "rgi01-roundtrip",
    title: grabbed.title,
    fileName: `${grabbed.title}.md`,
    filePath: `${grabbed.title}.md`,
    rawMarkdown: "",
    tags: grabbed.tags,
    category: grabbed.category,
    cuisine: grabbed.cuisine,
    difficulty: grabbed.difficulty,
    prepTime: grabbed.prepTime,
    cookTime: grabbed.cookTime,
    totalTime: grabbed.totalTime,
    servings: grabbed.servings,
    yieldLabel: grabbed.yieldLabel,
    rating: grabbed.rating,
    ratingSource: grabbed.ratingSource,
    source: grabbed.source,
    image: grabbed.image,
    ingredients: grabbed.ingredients,
    instructions: grabbed.instructions.map((step) => ({
      stepNumber: step.stepNumber,
      text: step.text,
      isCompleted: false,
    })),
    description: grabbed.description,
    notes: grabbed.notes,
    callouts: grabbed.callouts,
    dataviewFields: {},
    wikilinks: [],
    ...extra,
  };
}

describe("RGI-01-F1 A1 — canonical yield label save and reopen", () => {
  it("keeps Crispy Cheese Balls as 12 cheese balls after canonical save and reopen", async () => {
    const grabbed = await grabRecipeFromWeb({
      html: RECIPETIN_HTML,
      url: "https://www.recipetineats.com/crispy-cheese-balls/",
    });
    expect(grabbed.servings).toBeUndefined();
    expect(grabbed.yieldLabel).toBe("12 cheese balls");

    const selectedOption = grabbed.ingredientChoices![0].options[0];
    const saved = serializeRecipeToObsidianMarkdown(
      recipeForCanonicalSave(grabbed, {
        ingredients: [...grabbed.ingredients, ...selectedOption.ingredients],
      })
    );

    expect(saved).toMatch(/^yield:\s*["']?12 cheese balls["']?\s*$/m);
    expect(saved).not.toMatch(/^servings:\s*\d/m);
    expect(saved).not.toMatch(/^serving:\s*\d/m);

    const reopened = parseObsidianRecipeMarkdown(
      saved,
      "Crispy Cheese Balls.md",
      "Crispy Cheese Balls.md"
    );
    expect(reopened).not.toBeNull();
    expect(reopened!.title).toBe("JB's Crispy Cheese Balls");
    expect(reopened!.servings).toBeUndefined();
    expect(reopened!.yieldLabel).toBe("12 cheese balls");
    expect(reopened!.nutrition?.servings).toBeUndefined();
    const reopenedOriginals = reopened!.ingredients.map((ingredient) => ingredient.original);
    expect(reopenedOriginals).toContain("125g mozzarella cheese, shredded");
    expect(reopenedOriginals).toContain("50g aged cheddar cheese, shredded");
    expect(reopenedOriginals).not.toContain("175g shredded cheese blend");
    expect(reopened!.instructions).toHaveLength(2);

    const savedAgain = serializeRecipeToObsidianMarkdown(reopened!);
    expect(savedAgain).toMatch(/^yield:\s*["']?12 cheese balls["']?\s*$/m);
    expect(savedAgain).not.toMatch(/^servings:\s*\d/m);
  });

  it("preserves a yield range through canonical save/reopen and ignores stale numeric servings", () => {
    const rangeMarkdown = serializeRecipeToObsidianMarkdown({
      id: "shakshuka-range",
      title: "Shakshuka",
      fileName: "Shakshuka.md",
      filePath: "Shakshuka.md",
      rawMarkdown: "",
      tags: ["food/recipes"],
      category: "Main Course",
      cuisine: "Middle Eastern",
      difficulty: "Medium",
      prepTime: "",
      cookTime: "",
      totalTime: "45 minutes",
      servings: undefined,
      yieldLabel: "3 to 6 servings",
      rating: 0,
      ingredients: [
        { original: "1/4 cup olive oil", name: "olive oil" },
        { original: "6 eggs", name: "eggs" },
      ],
      instructions: [{ stepNumber: 1, text: "Cook the sauce.", isCompleted: false }],
      callouts: [],
      dataviewFields: {},
      wikilinks: [],
    });
    expect(rangeMarkdown).toMatch(/^yield:\s*["']?3 to 6 servings["']?\s*$/m);
    expect(rangeMarkdown).not.toMatch(/^servings:/m);

    const reopened = parseObsidianRecipeMarkdown(rangeMarkdown, "Shakshuka.md", "Shakshuka.md");
    expect(reopened).not.toBeNull();
    expect(reopened!.servings).toBeUndefined();
    expect(reopened!.yieldLabel).toBe("3 to 6 servings");
    expect(reopened!.instructions).toHaveLength(1);

    // Existing notes from the first RGI candidate may contain both keys. The
    // authored descriptive yield remains authoritative on reopen.
    const legacyDualYieldNote = `---
title: Crispy Cheese Balls
servings: 12
yield: "12 cheese balls"
---

# Crispy Cheese Balls

## Ingredients
- 125g mozzarella cheese
- 1 large egg

## Instructions
1. Mix and fry until golden.
`;
    const legacyReopened = parseObsidianRecipeMarkdown(
      legacyDualYieldNote,
      "Crispy Cheese Balls.md",
      "Crispy Cheese Balls.md"
    );
    expect(legacyReopened?.servings).toBeUndefined();
    expect(legacyReopened?.yieldLabel).toBe("12 cheese balls");
    const cleanedLegacy = serializeRecipeToObsidianMarkdown(legacyReopened!);
    expect(cleanedLegacy).toMatch(/^yield:\s*["']?12 cheese balls["']?\s*$/m);
    expect(cleanedLegacy).not.toMatch(/^servings:\s*\d/m);
  });
});

function jetpackTimeOnlyCard(timeMarkup: string, title: string): string {
  return `<html><body>
    <div class="hrecipe h-recipe jetpack-recipe" itemscope itemtype="https://schema.org/Recipe">
      <h3 class="jetpack-recipe-title">${title}</h3>
      <ul class="jetpack-recipe-meta">
        <li class="jetpack-recipe-time">${timeMarkup}</li>
        <li class="jetpack-recipe-servings"><strong>Servings: </strong>4</li>
      </ul>
      <div class="jetpack-recipe-content">
        <div class="jetpack-recipe-ingredients"><ul>
          <li class="jetpack-recipe-ingredient" itemprop="recipeIngredient">1 cup broth</li>
        </ul></div>
        <div class="jetpack-recipe-directions e-instructions"><p>Simmer the broth until warm.</p></div>
      </div>
    </div>
  </body></html>`;
}

function wprmTimeOnlyCard(timeMarkup: string, title: string): string {
  return `<html><body>
    <div class="wprm-recipe-container"><div class="wprm-recipe">
      <h2 class="wprm-recipe-name">${title}</h2>
      <div class="wprm-recipe-ingredients-container">
        <ul><li class="wprm-recipe-ingredient"><input class="wprm-checkbox" aria-label="1 cup broth" /></li></ul>
      </div>
      <div class="wprm-recipe-instructions-container">
        <div class="wprm-recipe-instruction-text">Simmer the broth until warm.</div>
      </div>
      ${timeMarkup}
    </div></div>
  </body></html>`;
}

function mergedJsonLdTimingHtml(
  jsonLdTiming: Record<string, string>,
  cardHtml: string
): string {
  return `<html><head><script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org",
    "@type": "Recipe",
    name: "Merged Timing Recipe",
    recipeIngredient: ["1 cup broth"],
    recipeInstructions: ["Simmer the broth until warm."],
    ...jsonLdTiming,
  })}</script></head><body>${cardHtml.replace(/^<html>[\s\S]*?<body>|<\/body>[\s\S]*$/gi, "")}</body></html>`;
}

describe("RGI-01-F1 A2 — authored timing fidelity without total-time inference", () => {
  it("keeps Jetpack prep-only and cook-only times and leaves unauthorized total time absent", async () => {
    const prepHtml = jetpackTimeOnlyCard("<strong>Prep:</strong> 10 mins", "Prep Only Jetpack");
    const prepCard = extractRecipeCard(prepHtml);
    expect(prepCard?.prepTime).toBe("10 mins");
    expect(prepCard?.cookTime).toBeUndefined();
    expect(prepCard?.totalTime).toBeUndefined();
    const prepResult = await grabRecipeFromWeb({ html: prepHtml });
    expect(prepResult.prepTime).toBe("10 mins");
    expect(prepResult.cookTime).toBe("");
    expect(prepResult.totalTime).toBe("");
    expect(prepResult.extractionStatus).toBe("complete");

    const cookHtml = jetpackTimeOnlyCard("<strong>Cook:</strong> 25 mins", "Cook Only Jetpack");
    const cookCard = extractRecipeCard(cookHtml);
    expect(cookCard?.prepTime).toBeUndefined();
    expect(cookCard?.cookTime).toBe("25 mins");
    expect(cookCard?.totalTime).toBeUndefined();
    const cookResult = await grabRecipeFromWeb({ html: cookHtml });
    expect(cookResult.prepTime).toBe("");
    expect(cookResult.cookTime).toBe("25 mins");
    expect(cookResult.totalTime).toBe("");
    expect(cookResult.extractionStatus).toBe("complete");
  });

  it("keeps WPRM prep-only and cook-only times without fabricating total time", async () => {
    const prepHtml = wprmTimeOnlyCard(
      '<div class="wprm-recipe-prep-time-container">Prep Time: 12 mins</div>',
      "Prep Only WPRM"
    );
    const prepCard = extractRecipeCard(prepHtml);
    expect(prepCard?.prepTime).toBe("12 mins");
    expect(prepCard?.cookTime).toBeUndefined();
    expect(prepCard?.totalTime).toBeUndefined();
    const prepResult = await grabRecipeFromWeb({ html: prepHtml });
    expect(prepResult.prepTime).toBe("12 mins");
    expect(prepResult.cookTime).toBe("");
    expect(prepResult.totalTime).toBe("");

    const cookHtml = wprmTimeOnlyCard(
      '<div class="wprm-recipe-cook-time-container">Cook Time: 18 mins</div>',
      "Cook Only WPRM"
    );
    const cookCard = extractRecipeCard(cookHtml);
    expect(cookCard?.prepTime).toBeUndefined();
    expect(cookCard?.cookTime).toBe("18 mins");
    expect(cookCard?.totalTime).toBeUndefined();
    const cookResult = await grabRecipeFromWeb({ html: cookHtml });
    expect(cookResult.prepTime).toBe("");
    expect(cookResult.cookTime).toBe("18 mins");
    expect(cookResult.totalTime).toBe("");
  });

  it("does not infer total time when merging JSON-LD with a prep-only or cook-only card", async () => {
    const prepMergedHtml = mergedJsonLdTimingHtml(
      { prepTime: "PT10M" },
      wprmTimeOnlyCard(
        '<div class="wprm-recipe-prep-time-container">Prep Time: 10 mins</div>',
        "Merged Prep"
      )
    );
    const prepMerged = await grabRecipeFromWeb({ html: prepMergedHtml });
    expect(prepMerged.prepTime).toBe("10 mins");
    expect(prepMerged.cookTime).toBe("");
    expect(prepMerged.totalTime).toBe("");

    const cookMergedHtml = mergedJsonLdTimingHtml(
      { cookTime: "PT20M" },
      wprmTimeOnlyCard(
        '<div class="wprm-recipe-cook-time-container">Cook Time: 20 mins</div>',
        "Merged Cook"
      )
    );
    const cookMerged = await grabRecipeFromWeb({ html: cookMergedHtml });
    expect(cookMerged.prepTime).toBe("");
    expect(cookMerged.cookTime).toBe("20 mins");
    expect(cookMerged.totalTime).toBe("");
  });
});
