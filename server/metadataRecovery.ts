import dotenv from "dotenv";
import { runWithAiFallback, resolveRoleCandidates } from "./ai/provider.js";
import type { AiJsonSchema, AiProvider } from "./ai/types.js";
import type { SelectionInput } from "./ai/effectiveSelection.js";
import { estimateAlgorithmicNutrition } from "./nutritionEstimator.js";
import { logModelAttempt } from "./providerDiagnostics.js";

dotenv.config();

export interface MetadataRecoveryRequest {
  title?: string;
  rawMarkdown?: string;
  ingredients?: Array<string | { original?: string; amount?: number | null; unit?: string; name?: string }>;
  instructions?: Array<string | { text?: string }>;
  notes?: string;
  existingMetadata?: {
    prepTime?: string;
    cookTime?: string;
    totalTime?: string;
    servings?: number;
    calories?: number | string;
    cuisine?: string;
    category?: string;
    difficulty?: string;
    tags?: string[];
  };
  targetFields?: string[];
}

export interface RecoveredFieldResponse<T = any> {
  value: T;
  confidence: "high" | "medium" | "low";
  source: "instructions_explicit" | "body_parsed" | "culinary_inference";
  explanation: string;
}

export interface MetadataRecoveryResult {
  prepTime?: RecoveredFieldResponse<string>;
  cookTime?: RecoveredFieldResponse<string>;
  totalTime?: RecoveredFieldResponse<string>;
  servings?: RecoveredFieldResponse<number>;
  calories?: RecoveredFieldResponse<number>;
  nutrition?: RecoveredFieldResponse<{
    calories?: number;
    protein?: number;
    carbohydrates?: number;
    fat?: number;
    fiber?: number;
    sodium?: number;
    servings?: number;
    confidenceNote?: string;
  }>;
  category?: RecoveredFieldResponse<string>;
  cuisine?: RecoveredFieldResponse<string>;
  difficulty?: RecoveredFieldResponse<"Easy" | "Medium" | "Hard">;
  suggestedTags?: RecoveredFieldResponse<string[]>;
}

function cleanWikilinks(text: string): string {
  return text
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1");
}

/** Below this per-serving calorie figure, a recovered estimate is not credible. */
const MIN_RECOVERED_CALORIES_PER_SERVING = 20;

const PASSIVE_DURATION_CONTEXT =
  /\b(?:refrigerat\w*|chill\w*|cool\w*|freez\w*|rest\w*|marinat\w*|brine|brining|dry[-\s]?brine|sit|standing|overnight)\b/i;

const ACTIVE_COOKING_CONTEXT =
  /\b(?:bake|baking|roast|roasting|cook|cooking|simmer|boil|fry|frying|saut[eé]|grill|smoke|smoking|braise|steam|broil|poach|sear|blanch|air[-\s]?fry|pressure[-\s]?cook)\b/i;

interface StepDurationSummary {
  readonly activeMinutes: number;
  readonly passiveMinutes: number;
  readonly passiveMentions: number;
  /** Active durations expressed as ranges cannot yield a precise cook time. */
  readonly impreciseActiveMentions: number;
}

/**
 * Extracts durations from instruction text while separating ACTIVE cooking
 * from passive preparation (refrigeration, chilling, resting, brining,
 * marinating, freezing). Passive durations must never be summed into cook time.
 *
 * The parser is deliberately conservative: a clause that contains both an
 * active and a passive verb is treated as passive rather than inflating cook
 * time. Ambiguous durations are omitted, not guessed.
 */
function summarizeStepDurations(steps: readonly string[]): StepDurationSummary {
  let activeMinutes = 0;
  let passiveMinutes = 0;
  let passiveMentions = 0;
  let impreciseActiveMentions = 0;
  for (const step of steps) {
    const segments = step
      .split(/[.;]\s*|,?\s*\bthen\b\s*|\s+\band\b\s+/i)
      .map((segment) => segment.trim())
      .filter(Boolean);
    for (const segment of segments) {
      const hours = segment.match(/(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b/i);
      const minutes = segment.match(/(\d+)\s*(?:minutes?|mins?|min)\b/i);
      const value = hours
        ? Math.round(parseFloat(hours[1]) * 60)
        : minutes
          ? parseInt(minutes[1], 10)
          : null;
      if (value === null || value <= 0) continue;
      const passive = PASSIVE_DURATION_CONTEXT.test(segment);
      const active = ACTIVE_COOKING_CONTEXT.test(segment);
      // "45–60 minutes", "45 to 60 minutes", and "45 minutes to 60 minutes"
      // are ranges. An active range makes the cook duration imprecise; do not
      // turn its upper/lower bound into a high-confidence total.
      const range =
        /\d+(?:\.\d+)?\s*(?:-|–|—|to)\s*\d+(?:\.\d+)?\s*(?:hours?|hrs?|minutes?|mins?|min)\b/i.test(segment) ||
        /\d+\s*(?:hours?|hrs?|minutes?|mins?)\s*(?:-|–|—|to)\s*\d+\s*(?:hours?|hrs?|minutes?|mins?)/i.test(segment);
      if (range) {
        if (passive) {
          passiveMentions += 1;
        } else if (active) {
          impreciseActiveMentions += 1;
        }
        continue;
      }
      if (passive) {
        passiveMinutes += value;
        passiveMentions += 1;
      } else if (active) {
        activeMinutes += value;
      }
    }
  }
  return { activeMinutes, passiveMinutes, passiveMentions, impreciseActiveMentions };
}

function durationToMinutes(value: string, unit: string): number {
  const amount = parseFloat(value);
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  return /^h/i.test(unit) ? Math.round(amount * 60) : Math.round(amount);
}

function findLabelledDuration(text: string, labels: string): number | null {
  const match = text.match(
    new RegExp(`(?:${labels})\\s*[:\\-–]?\\s*(?:for\\s+)?(\\d+(?:\\.\\d+)?)\\s*(hours?|hrs?|minutes?|mins?)`, "i")
  );
  if (!match) return null;
  const minutes = durationToMinutes(match[1], match[2]);
  return minutes > 0 ? minutes : null;
}

function parseTimeString(value: string | undefined): number | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const hours = value.match(/(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b/i);
  const minutes = value.match(/(\d+)\s*(?:minutes?|mins?|min)\b/i);
  if (hours) return Math.round(parseFloat(hours[1]) * 60) + (minutes ? parseInt(minutes[1], 10) : 0);
  if (minutes) return parseInt(minutes[1], 10);
  return null;
}

function formatMinutes(total: number): string {
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  if (total < 60) return `${total} mins`;
  if (minutes > 0) return `${hours} hr ${minutes} mins`;
  return `${hours} ${hours === 1 ? "hr" : "hrs"}`;
}

/**
 * Fallback algorithmic metadata recovery engine for when Gemini is unavailable or rate limited.
 */
export function recoverMetadataAlgorithmically(
  req: MetadataRecoveryRequest
): MetadataRecoveryResult {
  const title = (req.title || "Untitled Recipe").trim();
  const rawMarkdown = req.rawMarkdown || "";

  // Parse ingredient lines. `rawIngs` keeps the authored amount/unit text for
  // nutrition; `classificationIngs` uses the ingredient NAME only so a
  // preparation phrase ("seasoned under the skin") cannot classify the dish.
  const rawIngs: string[] = [];
  const classificationIngs: string[] = [];
  if (req.ingredients && Array.isArray(req.ingredients)) {
    for (const item of req.ingredients) {
      if (typeof item === "string" && item.trim()) {
        const line = cleanWikilinks(item.trim());
        rawIngs.push(line);
        classificationIngs.push(line);
      } else if (item && typeof item === "object") {
        const line = item.original || `${item.amount || ""} ${item.unit || ""} ${item.name || ""}`.trim();
        if (line) rawIngs.push(cleanWikilinks(line));
        const name = typeof item.name === "string" ? item.name.trim() : "";
        if (name) classificationIngs.push(cleanWikilinks(name));
        else if (line) classificationIngs.push(cleanWikilinks(line));
      }
    }
  }

  // Parse instruction lines
  const rawSteps: string[] = [];
  if (req.instructions && Array.isArray(req.instructions)) {
    for (const item of req.instructions) {
      if (typeof item === "string" && item.trim()) rawSteps.push(cleanWikilinks(item.trim()));
      else if (item && typeof item === "object" && item.text) rawSteps.push(cleanWikilinks(item.text.trim()));
    }
  }

  const allText = `${title}\n${rawMarkdown}\n${rawSteps.join("\n")}\n${rawIngs.join("\n")}`.toLowerCase();

  // 1. Timing evidence. Only explicit ACTIVE cooking durations become cook
  // time; passive chilling/resting/marinating never do. There is no
  // ingredient-count prep estimate. Existing authored values are never
  // proposed back to the user as a "recovery".
  type RecoveredText = { value: string; confidence: "high" | "medium" | "low"; source: "instructions_explicit" | "body_parsed" | "culinary_inference"; explanation: string };
  const existing = req.existingMetadata || {};
  const existingPrep = typeof existing.prepTime === "string" && existing.prepTime.trim() ? existing.prepTime.trim() : "";
  const existingCook = typeof existing.cookTime === "string" && existing.cookTime.trim() ? existing.cookTime.trim() : "";
  const existingTotal = typeof existing.totalTime === "string" && existing.totalTime.trim() ? existing.totalTime.trim() : "";
  const existingCategory = typeof existing.category === "string" && existing.category.trim() && !/^general$/i.test(existing.category.trim())
    ? existing.category.trim()
    : "";
  const existingCuisine = typeof existing.cuisine === "string" && existing.cuisine.trim() && !/^general$/i.test(existing.cuisine.trim())
    ? existing.cuisine.trim()
    : "";
  const stepDurations = summarizeStepDurations(rawSteps);
  const explicitPrep =
    findLabelledDuration(rawMarkdown, "prep(?:[\\s_]*time)?") ??
    findLabelledDuration(rawSteps.join("\n"), "prep(?:[\\s_]*time)?");
  const explicitTotal =
    findLabelledDuration(rawMarkdown, "total(?:[\\s_]*time)?") ??
    findLabelledDuration(rawSteps.join("\n"), "total(?:[\\s_]*time)?");

  let cookTime: RecoveredText | undefined;
  if (stepDurations.activeMinutes > 0 && stepDurations.impreciseActiveMentions === 0 && !existingCook) {
    const passiveNote = stepDurations.passiveMentions > 0
      ? ` Passive durations (${formatMinutes(stepDurations.passiveMinutes)}) were excluded because they are not cooking time.`
      : "";
    cookTime = {
      value: formatMinutes(stepDurations.activeMinutes),
      confidence: "high",
      source: "instructions_explicit",
      explanation: `Sum of explicit ACTIVE cooking durations in the instructions (${stepDurations.activeMinutes} mins).${passiveNote}`,
    };
  }

  let prepTime: RecoveredText | undefined;
  if (explicitPrep !== null && !existingPrep) {
    prepTime = {
      value: formatMinutes(explicitPrep),
      confidence: "high",
      source: "body_parsed",
      explanation: "Explicit prep time stated in the recipe text.",
    };
  }

  const prepForTotal = explicitPrep ?? parseTimeString(existingPrep);
  let totalTime: RecoveredText | undefined;
  if (!existingTotal) {
    if (explicitTotal !== null) {
      totalTime = {
        value: formatMinutes(explicitTotal),
        confidence: "high",
        source: "body_parsed",
        explanation: "Explicit total time stated in the recipe text.",
      };
    } else if (prepForTotal !== null && stepDurations.activeMinutes > 0 && stepDurations.impreciseActiveMentions === 0) {
      totalTime = {
        value: formatMinutes(prepForTotal + stepDurations.activeMinutes),
        confidence: "medium",
        source: "culinary_inference",
        explanation: `Sum of explicit prep (${formatMinutes(prepForTotal)}) and active cooking (${formatMinutes(stepDurations.activeMinutes)}); passive durations are excluded.`,
      };
    }
  }

  // Servings — only an explicit yield is evidence. No batch-size guess.
  let estimatedServings: number | undefined;
  let servingsConf: "high" | "medium" | "low" = "medium";
  let servingsExplanation = "";

  const servMatch = allText.match(/(?:serves|servings|yield|yields|makes)\s*[:\-–]?\s*(\d+)/i);
  if (servMatch) {
    estimatedServings = parseInt(servMatch[1], 10);
    servingsConf = "high";
    servingsExplanation = `Extracted from recipe notes: ${servMatch[0]}`;
  }

  // Classification uses the TITLE and INGREDIENTS only. Instruction prose is
  // not evidence of a category: "place on a baking sheet" does not make a
  // chicken recipe Baking & Breads.
  const classificationText = `${title}\n${classificationIngs.join("\n")}`.toLowerCase();
  const titleText = title.toLowerCase();
  const tags: string[] = ["food/recipes"];

  let cuisine: string | undefined;
  if (/\b(?:hawaiian|aloha|poke|luau)\b/.test(classificationText)) {
    cuisine = "Hawaiian";
    tags.push("hawaiian");
  } else if (/\b(?:italian|pasta|parmesan|guanciale|risotto)\b/.test(classificationText)) {
    cuisine = "Italian";
    tags.push("italian");
  } else if (/\b(?:japanese|ramen|miso|matcha|shoyu)\b/.test(classificationText)) {
    cuisine = "Japanese";
    tags.push("japanese");
  } else if (/\b(?:thai|curry|coconut milk|fish sauce)\b/.test(classificationText)) {
    cuisine = "Thai";
    tags.push("thai");
  } else if (/\b(?:mexican|taco|salsa|cilantro)\b/.test(classificationText)) {
    cuisine = "Mexican";
    tags.push("mexican");
  } else if (/\b(?:french|sourdough|boule)\b/.test(classificationText)) {
    cuisine = "French";
    tags.push("french");
  } else if (/\b(?:bbq|barbecue|barbecued|smoked|smoker)\b/.test(classificationText)) {
    cuisine = "American BBQ";
    tags.push("bbq", "american");
  }

  let category: string | undefined;
  if (/\b(?:rub|seasoning|spice blend|dry rub)\b/.test(titleText)) {
    category = "Seasonings & Rubs";
    tags.push("seasoning", "dry-rub");
  } else if (/\b(?:soup|stew|ramen|broth)\b/.test(classificationText)) {
    category = "Soups & Stews";
    tags.push("soup");
  } else if (/\b(?:salad|slaw)\b/.test(classificationText)) {
    category = "Salads & Bowls";
    tags.push("salad");
  } else if (/\b(?:bread|sourdough|boule|baguette|yeast|dough|baking powder|baking soda)\b/.test(classificationText)) {
    category = "Baking & Breads";
    tags.push("baking", "bread");
  } else if (/\b(?:dessert|cake|cookie|chocolate|pie|tart)\b/.test(classificationText)) {
    category = "Dessert";
    tags.push("dessert", "sweet");
  } else if (/\b(?:pasta|spaghetti|carbonara|lasagna|noodle)\b/.test(classificationText)) {
    category = "Pasta";
    tags.push("pasta");
  }

  // Nutrition estimation. The offline estimator returns TOTAL batch values.
  // A recovered calories field is PER-SERVING, so the batch total is divided by
  // an EXPLICIT serving count. Incomplete coverage or implausibly low per-serving
  // values are omitted rather than presented as credible nutrition. Existing
  // authored calories are never re-proposed.
  const existingServings = typeof existing.servings === "number" && Number.isFinite(existing.servings) && existing.servings > 0
    ? Math.floor(existing.servings)
    : undefined;
  const nutritionServings = existingServings ?? estimatedServings;
  const existingCalories = existing.calories !== undefined && existing.calories !== null && String(existing.calories).trim() !== "";
  const nutResult = rawIngs.length > 0 && nutritionServings !== undefined && !existingCalories
    ? estimateAlgorithmicNutrition(title, nutritionServings, rawIngs)
    : undefined;
  const completeNutrition = nutResult?.assessment?.complete === true && nutResult.assessment.trustedBasis === true;
  const perServingCalories = completeNutrition && nutritionServings !== undefined
    ? Math.round(nutResult!.calories / nutritionServings)
    : undefined;
  const nutritionEligible =
    completeNutrition &&
    perServingCalories !== undefined &&
    perServingCalories >= MIN_RECOVERED_CALORIES_PER_SERVING;

  const result: MetadataRecoveryResult = {
    ...(nutritionEligible
      ? {
          calories: {
            value: perServingCalories!,
            confidence: "low" as const,
            source: "culinary_inference" as const,
            explanation:
              `Complete curated-reference batch estimate: ${nutResult!.calories} kcal total across ${nutritionServings} servings ` +
              `(${perServingCalories} kcal per serving). Low confidence; review before applying.`,
          },
          nutrition: {
            value: {
              calories: nutResult!.calories,
              protein: nutResult!.protein,
              carbohydrates: nutResult!.carbohydrates,
              fat: nutResult!.fat,
              fiber: nutResult!.fiber,
              sodium: nutResult!.sodium,
              servings: nutritionServings!,
              confidenceNote: `TOTAL batch nutrition for ${nutritionServings} servings. ${nutResult!.confidenceNote}`,
            },
            confidence: "low" as const,
            source: "culinary_inference" as const,
            explanation: "Total-batch macronutrient breakdown from the complete curated local food reference pass.",
          },
        }
      : {}),
    ...(category !== undefined && !existingCategory
      ? {
          category: {
            value: category,
            confidence: "low" as const,
            source: "culinary_inference" as const,
            explanation: `Suggested category from the recipe title and ingredient names; review before applying.`,
          },
        }
      : {}),
    ...(cuisine !== undefined && !existingCuisine
      ? {
          cuisine: {
            value: cuisine,
            confidence: "low" as const,
            source: "culinary_inference" as const,
            explanation: `Suggested cuisine from the recipe title and ingredient names; review before applying.`,
          },
        }
      : {}),
    ...(!(typeof existing.difficulty === "string" && existing.difficulty.trim())
      ? {
          difficulty: {
            value: rawSteps.length > 6 || classificationText.includes("sourdough") ? "Hard" : rawSteps.length > 3 ? "Medium" : "Easy",
            confidence: "low" as const,
            source: "culinary_inference" as const,
            explanation: `Difficulty inferred from technique complexity and ${rawSteps.length} instruction steps; review before applying.`,
          },
        }
      : {}),
    suggestedTags: {
      value: Array.from(new Set(tags)),
      confidence: "low",
      source: "culinary_inference",
      explanation: "Structural and title/ingredient marker tags suggested for review; not an authoritative category.",
    },
  };

  // Zero-fabrication: only attach timing/serving fields that have evidence and
  // are not already authored. Fields left undefined are not offered.
  if (prepTime) result.prepTime = prepTime;
  if (cookTime) result.cookTime = cookTime;
  if (totalTime) result.totalTime = totalTime;
  if (estimatedServings !== undefined && existingServings === undefined) {
    result.servings = {
      value: estimatedServings,
      confidence: servingsConf,
      source: "culinary_inference",
      explanation: servingsExplanation,
    };
  }

  return result;
}

/** Builds the provider-neutral schema for a single recovered-field envelope. */
function recoveredField(valueSchema: AiJsonSchema): AiJsonSchema {
  return {
    type: "object",
    properties: {
      value: valueSchema,
      confidence: { type: "string", enum: ["high", "medium", "low"] },
      source: { type: "string", enum: ["instructions_explicit", "body_parsed", "culinary_inference"] },
      explanation: { type: "string" },
    },
    required: ["value", "confidence", "source", "explanation"],
  };
}

/**
 * Provider-neutral structured schema for metadata recovery. Mirrors the prior
 * Gemini-native schema exactly, INCLUDING every model-guidance description hint
 * (the Phase 2A `description` extension), field names, types, enums, nested
 * object/array structure, and `required` constraints.
 */
function buildSchema(): AiJsonSchema {
  return {
    type: "object",
    properties: {
      prepTime: recoveredField({ type: "string", description: "Normalized prep time string, e.g., '15 mins'" }),
      cookTime: recoveredField({ type: "string", description: "Normalized cook time string, e.g., '25 mins'" }),
      totalTime: recoveredField({ type: "string", description: "Normalized total time string, e.g., '40 mins'" }),
      servings: recoveredField({ type: "number", description: "Yield / number of servings as an integer" }),
      calories: recoveredField({ type: "number", description: "Estimated total calories for the entire recipe batch" }),
      nutrition: recoveredField({
        type: "object",
        properties: {
          calories: { type: "number" },
          protein: { type: "number" },
          carbohydrates: { type: "number" },
          fat: { type: "number" },
          fiber: { type: "number" },
          sodium: { type: "number" },
          servings: { type: "number" },
          confidenceNote: { type: "string" },
        },
        required: ["calories", "protein", "carbohydrates", "fat", "fiber", "sodium"],
      }),
      category: recoveredField({ type: "string" }),
      cuisine: recoveredField({ type: "string" }),
      difficulty: recoveredField({ type: "string", enum: ["Easy", "Medium", "Hard"] }),
      suggestedTags: recoveredField({
        type: "array",
        items: { type: "string" },
        description: "Array of Obsidian tags, e.g., ['food/recipes', 'hawaiian', 'bbq']",
      }),
    },
  };
}

/**
 * AI structured-output adapter: recipe -> recovered metadata (validated/merged
 * downstream). Routes through the provider abstraction for a single resolved
 * (provider, model) candidate (`provider.generateStructured`) with the same
 * temperature (0.1) and the same MINIMAL thinking config. Candidate resolution
 * and cross-provider fallback are handled by `runWithAiFallback`; a model that
 * throws or returns empty/unparseable output is skipped so the caller can keep
 * the algorithmic fallback.
 */
async function aiRecoverMetadata(
  provider: AiProvider,
  modelName: string,
  req: MetadataRecoveryRequest
): Promise<MetadataRecoveryResult> {
  const title = (req.title || "Culinary Recipe").trim();
  const rawMarkdown = req.rawMarkdown || "";
  const existing = req.existingMetadata || {};

  const prompt = `You are the Obsidian Vault Intelligence AI engine for The Kitchen Codex.
Your task is to analyze an existing or legacy culinary recipe and recover/estimate missing structured metadata.

Recipe Title: ${title}

Existing Frontmatter / Metadata:
- Prep Time: ${existing.prepTime || "MISSING"}
- Cook Time: ${existing.cookTime || "MISSING"}
- Total Time: ${existing.totalTime || "MISSING"}
- Servings: ${existing.servings || "MISSING"}
- Calories: ${existing.calories || "MISSING"}
- Category: ${existing.category || "MISSING"}
- Cuisine: ${existing.cuisine || "MISSING"}
- Difficulty: ${existing.difficulty || "MISSING"}
- Current Tags: ${(existing.tags || []).join(", ") || "MISSING"}

Full Recipe Text / Markdown:
${rawMarkdown.slice(0, 15000)}

Guidelines:
1. Examine the ingredient list, instructions, cooking temperatures, step durations, and notes.
2. For any timing (prep_time, cook_time, total_time):
   - Standardize format into clean strings (e.g. "15 mins", "45 mins", "1 hr 30 mins", "0 mins" for dry rubs/marinades).
   - If cook times are mentioned explicitly in steps (e.g. "bake for 25 minutes"), mark source as "instructions_explicit" and confidence "high".
3. For servings:
   - Provide a sensible integer (e.g. 4 for dinners, 12 for cookies/muffins/rubs, 8 for breads/cakes).
4. For calories and nutrition:
   - Calculate TOTAL nutrition for the entire recipe batch as written (do NOT divide by servings).
5. For category and cuisine:
   - Provide standard culinary categories (e.g., "Main Course", "Seasonings & Rubs", "Baking & Breads", "Soups & Stews", "Salads & Bowls", "Dessert", "Pasta", "Side Dish", "Appetizer").
6. For each recovered field, provide:
   - value
   - confidence ("high", "medium", or "low")
   - source ("instructions_explicit", "body_parsed", or "culinary_inference")
   - explanation (a brief, clear sentence justifying why this value was determined).
7. Return strictly valid JSON adhering to the schema.`;

  return await provider.generateStructured<MetadataRecoveryResult>(prompt, buildSchema(), {
    model: modelName,
    temperature: 0.1,
    providerOptions: { thinkingConfig: { thinkingLevel: "MINIMAL" } },
  });
}

/**
 * Recovers missing metadata for a recipe using a resilient, provider-neutral
 * fallback chain resolved per role: Gemini (primary -> fallback) -> OpenRouter
 * (when configured) -> DeepSeek (when configured) -> Algorithmic Fallback. The
 * capability selector only admits structured-output-capable candidates, so a
 * provider that cannot honor the `AiJsonSchema` contract is never executed.
 * Zero-fabrication and evidence-labelling are preserved by the algorithmic
 * fallback on total provider failure.
 */
export async function recoverRecipeMetadata(
  req: MetadataRecoveryRequest,
  userSelection?: SelectionInput
): Promise<MetadataRecoveryResult> {
  try {
    const { result } = await runWithAiFallback<MetadataRecoveryResult>({
      candidates: resolveRoleCandidates("metadataRecovery", undefined, userSelection),
      requiredCapabilities: ["structuredOutput"],
      run: (candidate) => aiRecoverMetadata(candidate.provider, candidate.model, req),
    });
    return result;
  } catch (err: any) {
    const model = typeof err?.model === "string" ? err.model : "<unknown>";
    logModelAttempt("metadataRecovery", model, err);
    console.info("[MetadataRecovery] No capable AI provider succeeded. Executing algorithmic metadata recovery.");
    return recoverMetadataAlgorithmically(req);
  }
}
