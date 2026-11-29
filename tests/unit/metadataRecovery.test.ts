import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { recoverMetadataAlgorithmically, recoverRecipeMetadata } from "../../server/metadataRecovery.js";
import { mergeRecoveredMetadata } from "../../src/utils/vaultIntelligence.js";
import { ObsidianRecipe, RecoveredRecipeMetadata } from "../../src/types";
import { getGemini } from "../../server/geminiClient.js";
import { MODEL_CONFIG } from "../../server/modelConfig.js";
import { CHICKEN_DINNER_LOW_COVERAGE_REQUEST, SMOKED_CHICKEN_REQUEST } from "../fixtures/smokedChicken.js";

vi.mock("../../server/geminiClient.js", () => ({
  getGemini: vi.fn(() => null),
}));

describe("metadata recovery — zero-fabrication & inference labelling", () => {
  let originalKey: string | undefined;

  beforeEach(() => {
    originalKey = process.env.GEMINI_API_KEY;
    // Force the offline/algorithmic path so tests are hermetic (no network).
    process.env.GEMINI_API_KEY = "MY_GEMINI_API_KEY";
  });

  afterEach(() => {
    if (originalKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalKey;
  });

  it("prefers absence over a fabricated cook time when there is no evidence", () => {
    const result = recoverMetadataAlgorithmically({
      title: "Mystery Dish",
      ingredients: ["1 cup flour", "2 eggs"],
      instructions: ["Mix everything together."],
    });
    expect(result.cookTime).toBeUndefined();
    expect(result.totalTime).toBeUndefined();
  });

  it("prefers absence over a fabricated serving count when none is stated", () => {
    const result = recoverMetadataAlgorithmically({
      title: "Mystery Dish",
      ingredients: ["1 cup flour"],
      instructions: ["Stir."],
    });
    expect(result.servings).toBeUndefined();
  });

  it("marks an explicit instruction duration as high-confidence explicit evidence", () => {
    const result = recoverMetadataAlgorithmically({
      title: "Roast Chicken",
      rawMarkdown: "Prep time: 5 mins",
      ingredients: ["1 whole chicken"],
      instructions: ["Bake for 45 minutes at 400 degrees."],
    });
    expect(result.cookTime?.value).toBe("45 mins");
    expect(result.cookTime?.confidence).toBe("high");
    expect(result.cookTime?.source).toBe("instructions_explicit");
    // totalTime = explicit prep (5 mins) + explicit active cook (45).
    expect(result.prepTime?.value).toBe("5 mins");
    expect(result.totalTime?.value).toBe("50 mins");
    expect(result.totalTime?.source).toBe("culinary_inference");
  });

  it("keeps a clearly-stated yield as a high-confidence serving recovery", () => {
    const result = recoverMetadataAlgorithmically({
      title: "Brownies",
      ingredients: ["2 cups sugar"],
      instructions: ["Bake."],
      rawMarkdown: "---\nservings: 12\n---\n# Brownies",
    });
    expect(result.servings?.value).toBe(12);
    expect(result.servings?.confidence).toBe("high");
  });

  it("does not fabricate cook time, prep time, or a batch yield for a dry rub", () => {
    const result = recoverMetadataAlgorithmically({
      title: "Dry Rub",
      ingredients: ["2 tbsp paprika", "1 tbsp brown sugar"],
      instructions: ["Mix the seasonings."],
    });
    expect(result.cookTime).toBeUndefined();
    expect(result.prepTime).toBeUndefined();
    expect(result.servings).toBeUndefined();
    expect(result.category?.value).toBe("Seasonings & Rubs");
    expect(result.suggestedTags?.confidence).toBe("low");
  });

  it("never overwrites an existing value for a field that was not accepted", () => {
    const recipe: ObsidianRecipe = {
      id: "r1",
      fileName: "r1.md",
      filePath: "Recipes/r1.md",
      rawMarkdown: "---\nprep_time: 15 mins\ncuisine: Italian\n---\n# Curry",
      title: "Coconut Curry",
      tags: ["food/recipes"],
      category: "Main Course",
      cuisine: "Italian",
      prepTime: "15 mins",
      cookTime: "25 mins",
      servings: 4,
      difficulty: "Medium",
      rating: 5,
      ingredients: [{ original: "1 cup coconut milk", name: "coconut milk" }],
      instructions: [{ stepNumber: 1, text: "Simmer." }],
      callouts: [],
      wikilinks: [],
      dataviewFields: {},
      frontmatter: { prep_time: "15 mins", cuisine: "Italian" },
    };

    const recovered: RecoveredRecipeMetadata = {
      cookTime: { value: "40 mins", confidence: "high", source: "instructions_explicit", explanation: "Explicit" },
      cuisine: { value: "Thai", confidence: "high", source: "body_parsed", explanation: "Detected" },
      servings: { value: 6, confidence: "high", source: "body_parsed", explanation: "Stated" },
    };

    // The user only accepts cuisine for merge — pre-existing cookTime and
    // servings must remain untouched.
    const merged = mergeRecoveredMetadata(recipe, recovered, ["cuisine"]);

    expect(merged.cuisine).toBe("Thai");
    expect(merged.cookTime).toBe("25 mins");
    expect(merged.servings).toBe(4);
    // The persisted source (rawMarkdown frontmatter) carries the accepted value
    // only; it never rewrites the unaccepted cook/serving fields.
    expect(merged.rawMarkdown).toContain("cuisine: Thai");
  });

  it("routes to the algorithmic fallback when no API key is configured", async () => {
    const result = await recoverRecipeMetadata({
      title: "Test Recipe",
      ingredients: ["1 cup flour"],
      instructions: ["Mix."],
    });
    expect(result.cookTime).toBeUndefined();
    expect(result.prepTime).toBeUndefined();
    expect(result.suggestedTags?.confidence).toBe("low");
  });
});

describe("metadata recovery — owner smoked-chicken data integrity", () => {
  it("does not classify a baking-sheet chicken as Baking & Breads or add baking/bread tags", () => {
    const result = recoverMetadataAlgorithmically(SMOKED_CHICKEN_REQUEST);
    expect(result.category?.value).not.toBe("Baking & Breads");
    expect(result.category?.value).not.toBe("Seasonings & Rubs");
    expect(result.cuisine?.value).toBe("American BBQ");
    expect(result.suggestedTags?.value).toContain("bbq");
    expect(result.suggestedTags?.value).not.toContain("baking");
    expect(result.suggestedTags?.value).not.toContain("bread");
    expect(result.suggestedTags?.confidence).toBe("low");
  });

  it("omits the imprecise 45–60 / 1–3 minute cook time from the owner's actual sequence", () => {
    const result = recoverMetadataAlgorithmically(SMOKED_CHICKEN_REQUEST);
    // The owner's smoke and broil steps are RANGES. A precise cook time cannot
    // be established, so a high-confidence estimate must be omitted.
    expect(result.cookTime).toBeUndefined();
    expect(result.prepTime).toBeUndefined();
    expect(result.totalTime).toBeUndefined();
  });

  it("never classifies passive refrigeration/resting as cook time", () => {
    const result = recoverMetadataAlgorithmically({
      title: "Smoked Chicken Dinner",
      ingredients: ["1 whole chicken"],
      instructions: [
        "Refrigerate uncovered for 4 hours to dry-brine.",
        "Rest for 20 minutes before carving.",
      ],
    });
    expect(result.cookTime).toBeUndefined();
    expect(result.totalTime).toBeUndefined();
  });

  it("sums only precise ACTIVE cooking while excluding passive durations", () => {
    const result = recoverMetadataAlgorithmically({
      title: "Smoked Chicken Dinner",
      ingredients: ["1 whole chicken"],
      instructions: [
        "Refrigerate uncovered for 4 hours to dry-brine.",
        "Smoke at 225°F for 45 minutes.",
        "Broil for 2 minutes.",
        "Rest for 5 minutes before carving.",
      ],
    });
    expect(result.cookTime?.value).toBe("47 mins");
    expect(result.cookTime?.source).toBe("instructions_explicit");
    expect(result.cookTime?.explanation).toMatch(/Passive durations \(4 hr 5 mins\) were excluded/i);
    expect(result.totalTime).toBeUndefined();
  });

  it("preserves existing authored timing and serving values instead of proposing replacements", () => {
    const result = recoverMetadataAlgorithmically({
      ...SMOKED_CHICKEN_REQUEST,
      existingMetadata: {
        prepTime: "4 hrs",
        cookTime: "4 hrs",
        totalTime: "8 hrs",
        servings: 4,
        category: "Main Course",
        cuisine: "American BBQ",
      },
    });
    expect(result.prepTime).toBeUndefined();
    expect(result.cookTime).toBeUndefined();
    expect(result.totalTime).toBeUndefined();
    expect(result.servings).toBeUndefined();
    expect(result.category).toBeUndefined();
    expect(result.cuisine).toBeUndefined();
  });

  it("does not offer low-coverage or serving-ambiguous nutrition as credible recovered nutrition", () => {
    const result = recoverMetadataAlgorithmically(SMOKED_CHICKEN_REQUEST);
    expect(result.calories).toBeUndefined();
    expect(result.nutrition).toBeUndefined();
  });

  it("suppresses the formerly displayed 3 kcal/serving low-coverage chicken dinner", () => {
    const result = recoverMetadataAlgorithmically(CHICKEN_DINNER_LOW_COVERAGE_REQUEST);
    expect(result.calories).toBeUndefined();
    expect(result.nutrition).toBeUndefined();
  });

  it("reports complete batch nutrition as per-serving calories plus total-batch macros", () => {
    const result = recoverMetadataAlgorithmically({
      title: "Simple Chicken Bowl",
      rawMarkdown: "---\nservings: 4\n---\n# Simple Chicken Bowl",
      ingredients: [
        "1 lb boneless skinless chicken breast",
        "1 tbsp olive oil",
        "1 tsp salt",
      ],
      instructions: ["Cook the chicken in olive oil for 10 minutes."],
    });
    expect(result.calories).toBeDefined();
    expect(result.calories?.confidence).toBe("low");
    expect(result.calories?.value).toBeGreaterThanOrEqual(20);
    expect(result.nutrition?.value?.servings).toBe(4);
    expect(result.nutrition?.value?.calories).toBeGreaterThan(result.calories!.value);
    expect(result.nutrition?.value?.calories).toBe(Math.round(result.calories!.value * 4));
    expect(result.calories?.explanation).toMatch(/kcal per serving/i);
    expect(result.nutrition?.confidence).toBe("low");
  });
});

describe("metadata recovery — provider abstraction parity (direct gemini removed)", () => {
  const modelAwareGemini = (handler: (params: { model: string; config?: any }) => { text?: string } | never) => {
    vi.mocked(getGemini).mockReturnValue({
      models: { generateContent: async (params: any) => handler(params) },
    } as any);
  };

  afterEach(() => {
    vi.mocked(getGemini).mockReturnValue(null);
  });

  it("P1: routes through the provider (primary explicit, temp 0.1, MINIMAL thinking, schema descriptions + required preserved)", async () => {
    const seen: any[] = [];
    modelAwareGemini((p) => {
      seen.push(p);
      return { text: JSON.stringify({ prepTime: { value: "15 mins", confidence: "medium", source: "culinary_inference", explanation: "Estimated prep based on ingredients" } }) };
    });
    try {
      const result = await recoverRecipeMetadata({ title: "T", ingredients: ["1 cup flour"] });
      expect(result.prepTime?.value).toBe("15 mins");
      expect(seen[0].model).toBe(MODEL_CONFIG.metadataRecoveryPrimary);
      expect(seen[0].config.temperature).toBe(0.1);
      expect(seen[0].config.thinkingConfig).toEqual({ thinkingLevel: "MINIMAL" });
      expect(seen[0].config.responseMimeType).toBe("application/json");
      const rs = seen[0].config.responseSchema;
      expect(rs.type).toBe("OBJECT");
      // required fields preserved.
      expect(rs.properties.prepTime.required).toEqual(["value", "confidence", "source", "explanation"]);
      expect(rs.properties.nutrition.properties.value.required).toEqual(["calories", "protein", "carbohydrates", "fat", "fiber", "sodium"]);
      // schema descriptions preserved.
      expect(rs.properties.prepTime.properties.value.description).toContain("Normalized prep time string");
      expect(rs.properties.servings.properties.value.description).toContain("Yield / number of servings");
      expect(rs.properties.suggestedTags.properties.value.description).toContain("Array of Obsidian tags");
      // enums preserved.
      expect(rs.properties.prepTime.properties.confidence.enum).toEqual(["high", "medium", "low"]);
      expect(rs.properties.difficulty.properties.value.enum).toEqual(["Easy", "Medium", "Hard"]);
      // Only the primary model was needed; fallback not called.
      expect(seen.length).toBe(1);
    } finally {
      vi.mocked(getGemini).mockReturnValue(null);
    }
  });

  it("P2: provider primary throws -> explicit fallback model attempted (order preserved)", async () => {
    const seenModels: string[] = [];
    modelAwareGemini((p) => {
      seenModels.push(p.model);
      if (p.model === MODEL_CONFIG.metadataRecoveryPrimary) throw new Error("primary down");
      return { text: JSON.stringify({ category: { value: "Pasta", confidence: "medium", source: "culinary_inference", explanation: "Classified" } }) };
    });
    try {
      const result = await recoverRecipeMetadata({ title: "T", ingredients: ["1 cup flour"] });
      expect(result.category?.value).toBe("Pasta");
      expect(seenModels).toEqual([MODEL_CONFIG.metadataRecoveryPrimary, MODEL_CONFIG.metadataRecoveryFallback]);
    } finally {
      vi.mocked(getGemini).mockReturnValue(null);
    }
  });

  it("P3: provider yields invalid structured output -> algorithmic fallback", async () => {
    modelAwareGemini(() => ({ text: "{ not valid json" }));
    try {
      const result = await recoverRecipeMetadata({ title: "Test Recipe", ingredients: ["1 cup flour"] });
      expect(result.prepTime).toBeUndefined();
      expect(result.suggestedTags?.confidence).toBe("low");
    } finally {
      vi.mocked(getGemini).mockReturnValue(null);
    }
  });

  it("P4: provider unavailable (no key) -> algorithmic fallback with no AI attempt", async () => {
    let aiCalls = 0;
    modelAwareGemini(() => {
      aiCalls++;
      return { text: "{}" };
    });
    vi.mocked(getGemini).mockReturnValue(null);
    const result = await recoverRecipeMetadata({ title: "Test Recipe", ingredients: ["1 cup flour"] });
    expect(result.prepTime).toBeUndefined();
    expect(aiCalls).toBe(0);
  });

  it("P5: both provider models fail -> algorithmic fallback", async () => {
    const seenModels: string[] = [];
    modelAwareGemini((p) => {
      seenModels.push(p.model);
      throw new Error("all metadata recovery models down");
    });
    try {
      const result = await recoverRecipeMetadata({ title: "Test Recipe", ingredients: ["1 cup flour"] });
      expect(result.prepTime).toBeUndefined();
      expect(seenModels).toEqual([MODEL_CONFIG.metadataRecoveryPrimary, MODEL_CONFIG.metadataRecoveryFallback]);
    } finally {
      vi.mocked(getGemini).mockReturnValue(null);
    }
  });

  it("P6: AI output that omits a field is returned zero-fabricated (omission preserved)", async () => {
    modelAwareGemini(() => ({
      text: JSON.stringify({ prepTime: { value: "15 mins", confidence: "medium", source: "culinary_inference", explanation: "est" } }),
    }));
    try {
      const result = await recoverRecipeMetadata({ title: "T", ingredients: ["1 cup flour"] });
      expect(result.prepTime?.value).toBe("15 mins");
      expect(result.cookTime).toBeUndefined();
      expect(result.servings).toBeUndefined();
    } finally {
      vi.mocked(getGemini).mockReturnValue(null);
    }
  });
});
