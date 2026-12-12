import { describe, it, expect } from "vitest";
import {
  buildGeneratedRecipeSchema,
  normalizeGeneratedRecipeDraft,
  sanitizeGeneratedNotes,
  validateGeneratedRecipeDraft,
  MAX_GENERATED_INGREDIENTS,
  MAX_GENERATED_STEPS,
  MAX_GENERATED_INGREDIENT_NAME_LENGTH,
  MAX_GENERATED_INGREDIENT_PREPARATION_LENGTH,
  type GeneratedRecipeDraft,
} from "../../src/schema/generatedRecipe.js";
import {
  SMOKED_CHICKEN_INGREDIENT_NAME,
  SMOKED_CHICKEN_INGREDIENT_PREPARATION,
} from "../fixtures/smokedChicken.js";
import type { AiJsonSchema } from "../../src/core/ai/types.js";

function validDraft(overrides: Record<string, unknown> = {}) {
  return {
    title: "Hearty Chicken & Rice Skillet",
    ingredients: [
      { amount: 2, unit: "cup", name: "chicken broth", preparation: "warm" },
      { name: "salt" },
      "olive oil",
    ],
    steps: ["Heat the oil in a large skillet.", "Add the chicken and sear until golden."],
    ...overrides,
  };
}

describe("GeneratedRecipeDraft — schema + validation (v0.7 Phase 2A)", () => {
  it("schema requires title, ingredients, steps and closes the envelope", () => {
    const s = buildGeneratedRecipeSchema();
    expect(s.type).toBe("object");
    if (s.type === "object") {
      expect(s.required).toEqual(["title", "ingredients", "steps"]);
    }
  });

  it("accepts a valid minimal draft", () => {
    const v = validateGeneratedRecipeDraft(validDraft());
    expect(v.passed).toBe(true);
    expect(v.errors).toEqual([]);
  });

  it("accepts optional metadata and returns a normalized draft", () => {
    const v = validateGeneratedRecipeDraft(validDraft({
      servings: 4,
      prepTime: "15 mins",
      cookTime: "30 mins",
      cuisine: "Mexican",
      tags: ["dinner", "one-pan"],
      difficulty: "Easy",
    }));
    expect(v.passed).toBe(true);
    const d = normalizeGeneratedRecipeDraft(validDraft({
      servings: 4,
      prepTime: "15 mins",
      cookTime: "30 mins",
      cuisine: "Mexican",
      tags: ["dinner", "one-pan"],
      difficulty: "Easy",
    }));
    expect(d.title).toBe("Hearty Chicken & Rice Skillet");
    expect(d.servings).toBe(4);
    expect(d.tags).toEqual(["dinner", "one-pan"]);
    expect(d.cuisine).toBe("Mexican");
  });

  it("rejects unknown/extra properties (no shape drift)", () => {
    const v = validateGeneratedRecipeDraft(validDraft({ sourceUrl: "https://example.com/fake" }));
    expect(v.passed).toBe(false);
    expect(v.errors.some((e) => e.includes("sourceUrl"))).toBe(true);
  });

  it("rejects an unexpected property inside an ingredient object", () => {
    const draft = validDraft({
      ingredients: [{ name: "chicken", secretNote: "must not normalize away" }],
    });
    const v = validateGeneratedRecipeDraft(draft);
    expect(v.passed).toBe(false);
    expect(v.errors.some((e) => e.includes("secretNote") && e.includes("ingredients[0]"))).toBe(true);
    expect(() => normalizeGeneratedRecipeDraft(draft)).toThrow(/secretNote/);
  });

  it("rejects an unexpected property inside a step object", () => {
    const draft = validDraft({
      steps: [{ text: "Cook the rice.", hidden: "must not normalize away" }],
    });
    const v = validateGeneratedRecipeDraft(draft);
    expect(v.passed).toBe(false);
    expect(v.errors.some((e) => e.includes("hidden") && e.includes("steps[0]"))).toBe(true);
    expect(() => normalizeGeneratedRecipeDraft(draft)).toThrow(/hidden/);
  });

  it("preserves every legitimate ingredient and step field", () => {
    const draft = validDraft({
      ingredients: [
        { amount: 2, unit: "cup", name: "rice", preparation: "rinsed", optional: true },
      ],
      steps: [{ text: "Cook the rice.", timerMinutes: 20 }],
    });
    expect(validateGeneratedRecipeDraft(draft).passed).toBe(true);
    expect(normalizeGeneratedRecipeDraft(draft)).toMatchObject({
      ingredients: [{ amount: 2, unit: "cup", name: "rice", preparation: "rinsed", optional: true }],
      steps: [{ text: "Cook the rice.", timerMinutes: 20 }],
    });
  });

  it("preserves the full smoked-chicken ingredient name and preparation (no 80-char truncation)", () => {
    const draft = validDraft({
      ingredients: [{
        amount: 1,
        name: SMOKED_CHICKEN_INGREDIENT_NAME,
        preparation: SMOKED_CHICKEN_INGREDIENT_PREPARATION,
      }],
    });
    expect(SMOKED_CHICKEN_INGREDIENT_NAME.length).toBeGreaterThan(80);
    expect(SMOKED_CHICKEN_INGREDIENT_PREPARATION.length).toBeGreaterThan(80);
    expect(validateGeneratedRecipeDraft(draft).passed).toBe(true);
    const normalized = normalizeGeneratedRecipeDraft(draft);
    expect(normalized.ingredients[0].name).toBe(SMOKED_CHICKEN_INGREDIENT_NAME);
    expect(normalized.ingredients[0].preparation).toBe(SMOKED_CHICKEN_INGREDIENT_PREPARATION);
    // The original defect cut at exactly 80 characters. Prove this regression
    // crosses that boundary: the old truncated prefix must not be the result.
    const legacy80 = SMOKED_CHICKEN_INGREDIENT_NAME.slice(0, 80);
    expect(legacy80).toHaveLength(80);
    expect(normalized.ingredients[0].name).not.toBe(legacy80);
    expect(normalized.ingredients[0].name.slice(0, 80)).toBe(legacy80);
    expect(normalized.ingredients[0].name.length).toBeGreaterThan(80);
  });

  it("explicitly rejects oversized ingredient name/preparation instead of silently cutting them", () => {
    const longName = "x".repeat(MAX_GENERATED_INGREDIENT_NAME_LENGTH + 1);
    const longPreparation = "y".repeat(MAX_GENERATED_INGREDIENT_PREPARATION_LENGTH + 1);
    const byName = validateGeneratedRecipeDraft(validDraft({
      ingredients: [{ name: longName }],
    }));
    expect(byName.passed).toBe(false);
    expect(byName.errors.some((error) => error.includes("ingredients[0].name") && error.includes("exceeds"))).toBe(true);

    const byPreparation = validateGeneratedRecipeDraft(validDraft({
      ingredients: [{ name: "chicken", preparation: longPreparation }],
    }));
    expect(byPreparation.passed).toBe(false);
    expect(byPreparation.errors.some((error) => error.includes("ingredients[0].preparation") && error.includes("exceeds"))).toBe(true);

    expect(() => normalizeGeneratedRecipeDraft(validDraft({
      ingredients: [{ name: longName }],
    }))).toThrow(/ingredients\[0\]\.name exceeds/);
  });

  it("rejects a non-string preparation and a malformed string ingredient shape", () => {
    expect(validateGeneratedRecipeDraft(validDraft({
      ingredients: [{ name: "chicken", preparation: 42 }],
    })).passed).toBe(false);
    expect(validateGeneratedRecipeDraft(validDraft({
      ingredients: ["z".repeat(MAX_GENERATED_INGREDIENT_NAME_LENGTH + 1)],
    })).passed).toBe(false);
  });

  it("rejects missing title", () => {
    expect(validateGeneratedRecipeDraft(validDraft({ title: "" })).passed).toBe(false);
  });

  it("rejects missing ingredients", () => {
    expect(validateGeneratedRecipeDraft(validDraft({ ingredients: [] })).passed).toBe(false);
    expect(validateGeneratedRecipeDraft(validDraft({ ingredients: undefined })).passed).toBe(false);
  });

  it("rejects missing steps", () => {
    expect(validateGeneratedRecipeDraft(validDraft({ steps: [] })).passed).toBe(false);
  });

  it("rejects a malformed ingredient (missing name)", () => {
    const v = validateGeneratedRecipeDraft(validDraft({ ingredients: [{ amount: 1 }] }));
    expect(v.passed).toBe(false);
    expect(v.errors.some((e) => e.includes("name"))).toBe(true);
  });

  it("rejects a malformed step (missing text)", () => {
    const v = validateGeneratedRecipeDraft(validDraft({ steps: [{ timerMinutes: 10 }] }));
    expect(v.passed).toBe(false);
    expect(v.errors.some((e) => e.includes("text"))).toBe(true);
  });

  it("rejects out-of-bounds array sizes and servings", () => {
    expect(validateGeneratedRecipeDraft(validDraft({
      ingredients: Array.from({ length: MAX_GENERATED_INGREDIENTS + 1 }, () => ({ name: "x" })),
    })).passed).toBe(false);
    expect(validateGeneratedRecipeDraft(validDraft({
      steps: Array.from({ length: MAX_GENERATED_STEPS + 1 }, () => ({ text: "x" })),
    })).passed).toBe(false);
    expect(validateGeneratedRecipeDraft(validDraft({ servings: 500 })).passed).toBe(false);
  });

  it("normalize trims, drops empty entries, and never synthesizes missing required fields", () => {
    const d = normalizeGeneratedRecipeDraft(validDraft({
      title: "  Trimmed Title  ",
      ingredients: [{ name: "  chicken  " }, ""],
      steps: [` 1. Boil water. `, " "],
    }));
    expect(d.title).toBe("Trimmed Title");
    expect(d.ingredients.map((i) => i.name)).toEqual(["chicken"]);
    expect(d.steps).toHaveLength(1);
    // Missing required fields are rejected, never fabricated.
    expect(() => normalizeGeneratedRecipeDraft({ ingredients: [{ name: "x" }], steps: ["y"] })).toThrow(/title/i);
  });

  it("normalization never produces a wikilink on an ingredient", () => {
    const d = normalizeGeneratedRecipeDraft(validDraft());
    for (const ing of d.ingredients) {
      const record = ing as unknown as Record<string, unknown>;
      expect(record["wikilink"]).toBeUndefined();
      expect(record["wikilinkTarget"]).toBeUndefined();
    }
  });

  it("buildGeneratedRecipeSchema is a valid AiJsonSchema object", () => {
    const s: AiJsonSchema = buildGeneratedRecipeSchema();
    expect(s.type).toBe("object");
    if (s.type === "object") {
      expect(s.properties["title"]).toBeDefined();
      expect(s.properties["ingredients"]).toBeDefined();
      expect(s.properties["steps"]).toBeDefined();
      expect(s.required).toContain("title");
    }
  });
});

describe("generated recipe notes never carry image-status claims", () => {
  it("removes a stale image-status sentence but keeps culinary notes", () => {
    expect(sanitizeGeneratedNotes("No image is attached. Serve with charred lime."))
      .toBe("Serve with charred lime.");
    expect(sanitizeGeneratedNotes("For extra crunch, broil 2 minutes. The image was saved to the Vault."))
      .toBe("For extra crunch, broil 2 minutes.");
  });

  it("keeps multi-line authored culinary notes intact", () => {
    const notes = "Use a wok for the best char.\nFinish with butter, not oil.";
    expect(sanitizeGeneratedNotes(notes)).toBe(notes);
  });

  it("returns undefined when the note was only image status", () => {
    expect(sanitizeGeneratedNotes("No image is attached.")).toBeUndefined();
    expect(sanitizeGeneratedNotes(undefined)).toBeUndefined();
  });
});
