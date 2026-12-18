import { describe, expect, it } from "vitest";
import { load as yamlLoad } from "js-yaml";
import {
  extractJsonLd,
  generateMarkdown,
  parseRecipeFromJsonLd,
} from "../../server/recipeGrabber";
import { parseObsidianRecipeMarkdown } from "../../src/utils/markdownParser";

describe("RGI-01-F2 — JSON-LD wrapper delimiters", () => {
  const recipe = {
    "@context": "https://schema.org",
    "@type": "Recipe",
    name: 'Wrapped "Recipe"',
    recipeIngredient: ["1 cup broth"],
    recipeInstructions: ["Simmer until warm."],
  };
  const json = JSON.stringify(recipe, null, 2);

  const cases: Array<[string, string]> = [
    ["plain JSON", json],
    ["standard HTML comment close -->", `<!--\n${json}\n-->`],
    ["alternate HTML comment close --!>", `<!--\n${json}\n--!>`],
    ["CDATA wrapper", `<![CDATA[\n${json}\n]]>`],
    ["compact alternate comment", `<!--${json}--!>`],
  ];

  for (const [name, wrapped] of cases) {
    it(`extracts valid JSON-LD from ${name}`, () => {
      const html = `<script type="application/ld+json">${wrapped}</script>`;
      const blocks = extractJsonLd(html);
      const found = blocks.find((block) => block["@type"] === "Recipe");
      expect(found?.name).toBe('Wrapped "Recipe"');
      const parsed = parseRecipeFromJsonLd(blocks, "https://example.com/wrapped");
      expect(parsed?.title).toBe('Wrapped "Recipe"');
      expect(parsed?.ingredients.map((ingredient) => ingredient.original)).toEqual(["1 cup broth"]);
      expect(parsed?.instructions.map((step) => step.text)).toEqual(["Simmer until warm."]);
    });
  }

  it("preserves standard and alternate comment extraction across multiple scripts", () => {
    const html = `
      <script type="application/ld+json"><!-- ${JSON.stringify({ "@type": "WebPage", name: "Wrapper Page" })} --></script>
      <script type="application/ld+json"><!-- ${JSON.stringify(recipe)} --!></script>
      <script type="application/ld+json"><![CDATA[${JSON.stringify({ ...recipe, name: "CDATA Copy" })}]]></script>
    `;
    const blocks = extractJsonLd(html);
    const names = blocks.filter((block) => block["@type"] === "Recipe").map((block) => block.name);
    expect(names).toContain('Wrapped "Recipe"');
    expect(names).toContain("CDATA Copy");
  });
});

describe("RGI-01-F2 — safe YAML scalar serialization", () => {
  it("round-trips quotes, backslashes, control characters and adjacent frontmatter strings", () => {
    const trickyDash = 'Dish "A" \\ B\n---\ninjected: true\x01\x07\x1f';
    const markdown = generateMarkdown({
      title: trickyDash,
      description: "Description",
      cuisine: 'Thai "street" \\ food\nsecond line',
      category: 'Main: "Course" # comment',
      difficulty: "Medium",
      prepTime: '10 "mins" \\ prep',
      cookTime: "5\nmins\t",
      totalTime: "15 mins\x00end",
      servings: 4,
      yieldLabel: '3 to 6 "servings" \\ note\nsecond\x1f',
      calories: '120 "kcal" \\ approx',
      rating: 4.5,
      ratingSource: "imported",
      source: 'Chef "A" \\ B\nC',
      image: 'https://example.com/photo.jpg?x="1"&y=\\2',
      tags: ["food/recipes", 'quote"tag', "line\ntag", "back\\slash"],
      ingredients: [{ original: "1 cup broth", name: "broth" }],
      instructions: [{ stepNumber: 1, text: "Simmer until warm." }],
      callouts: [],
      notes: "",
    });

    const frontmatterMatch = markdown.match(/^---\n([\s\S]*?)\n---\n/);
    expect(frontmatterMatch).not.toBeNull();
    const parsed = yamlLoad(frontmatterMatch![1]) as Record<string, any>;

    expect(parsed.title).toBe(trickyDash);
    expect(parsed.cuisine).toBe('Thai "street" \\ food\nsecond line');
    expect(parsed.category).toBe('Main: "Course" # comment');
    expect(parsed.prep_time).toBe('10 "mins" \\ prep');
    expect(parsed.cook_time).toBe("5\nmins\t");
    expect(parsed.total_time).toBe("15 mins\x00end");
    expect(parsed.yield).toBe('3 to 6 "servings" \\ note\nsecond\x1f');
    expect(parsed.calories).toBe('120 "kcal" \\ approx');
    expect(parsed.source).toBe('Chef "A" \\ B\nC');
    expect(parsed.image).toBe('https://example.com/photo.jpg?x="1"&y=\\2');
    expect(parsed.tags).toEqual(["food/recipes", 'quote"tag', "line\ntag", "back\\slash"]);
    expect(parsed.rating).toBe(4.5);
    expect(parsed.rating_source).toBe("imported");
    // A descriptive yield label is authoritative (F1), so no numeric servings
    // key is emitted alongside it even if a caller passes one.
    expect(parsed.servings).toBeUndefined();
    expect(parsed.injected).toBeUndefined();

    // The generated heading/frontmatter remains parseable by the canonical
    // Markdown reader without treating injected lines as frontmatter keys.
    const reopened = parseObsidianRecipeMarkdown(
      markdown,
      "tricky.md",
      "tricky.md"
    );
    expect(reopened).not.toBeNull();
    expect(reopened!.title).toBe(trickyDash);
    expect(reopened!.yieldLabel).toBe('3 to 6 "servings" \\ note\nsecond\x1f');
    expect(reopened!.source).toBe('Chef "A" \\ B\nC');
    expect(reopened!.cuisine).toBe('Thai "street" \\ food\nsecond line');
    expect(reopened!.category).toBe('Main: "Course" # comment');
    expect(reopened!.frontmatter?.prep_time).toBe('10 "mins" \\ prep');
    expect(reopened!.frontmatter?.cook_time).toBe("5\nmins\t");
    expect(reopened!.frontmatter?.total_time).toBe("15 mins\x00end");
    expect(reopened!.ingredients.map((ingredient) => ingredient.original)).toEqual(["1 cup broth"]);
    expect(reopened!.instructions.map((step) => step.text)).toEqual(["Simmer until warm."]);
    expect(reopened!.frontmatter?.injected).toBeUndefined();
  });
});
