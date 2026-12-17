/**
 * ASA-06 synthetic cooking-nutrition fixtures.
 *
 * These are hand-authored test records, NOT real USDA data. They exercise
 * deterministic arithmetic, persistence, and culinary orchestration only.
 */

import { buildCalculationBundle, type CalcRecordSpec } from './usdaCalculationFixtures';
import { createAdvancedNutritionSession } from '../../src/core/nutritionV2/phase4/session';
import { adaptRecipe } from '../../src/core/nutritionV2/phase4/adapt';
import { buildCalculationRequest, buildReviewRows } from '../../src/core/nutritionV2/phase4/rows';
import { INITIAL_PHASE4_STATE, phase4Reducer } from '../../src/core/nutritionV2/phase4/state';
import { phase4SessionIdentity, type AdvancedNutritionSession, type AdaptedIngredient, type Phase4State } from '../../src/core/nutritionV2/phase4';
import { selectAuthenticatedNutritionSource } from '../../src/core/nutritionV2/phase4/sourceSelection';
import { projectCulinaryIngredient, selectDeterministicVolumePortionIndex } from '../../src/core/nutritionV2/phase4';
import { parseIngredientLine } from '../../src/utils/markdownParser';
import type { ObsidianRecipe } from '../../src/types';

export const ASA06_FOODS: ReadonlyArray<CalcRecordSpec> = [
  {
    fdcId: 7001,
    dataType: 'sr_legacy',
    description: 'Canola oil',
    nutrients: { calories: 884, fat: 100 },
    portions: [
      { usda_portion_id: 1, amount: 1, measure: 'cup', gram_weight: 224, sequence: 1 },
      { usda_portion_id: 10, amount: 1, measure: 'tablespoon', gram_weight: 14, sequence: 2 },
    ],
  },
  {
    fdcId: 7002,
    dataType: 'sr_legacy',
    description: 'Catfish fillets',
    nutrients: { calories: 95, protein: 18, fat: 3 },
  },
  {
    fdcId: 7003,
    dataType: 'sr_legacy',
    description: 'Salt',
    nutrients: { sodium: 38758 },
    portions: [{ usda_portion_id: 2, amount: 1, measure: 'teaspoon', gram_weight: 6, sequence: 1 }],
  },
  {
    fdcId: 7004,
    dataType: 'sr_legacy',
    description: 'Olive oil',
    nutrients: { calories: 884, fat: 100 },
    portions: [
      { usda_portion_id: 3, amount: 1, measure: 'cup', gram_weight: 216, sequence: 1 },
      { usda_portion_id: 11, amount: 1, measure: 'tablespoon', gram_weight: 13.5, sequence: 2 },
    ],
  },
  {
    fdcId: 7005,
    dataType: 'sr_legacy',
    description: 'Buttermilk',
    nutrients: { calories: 40, protein: 3.3, fat: 1, carbohydrates: 4.8 },
    portions: [{ usda_portion_id: 4, amount: 1, measure: 'cup', gram_weight: 245, sequence: 1 }],
  },
  {
    fdcId: 7006,
    dataType: 'sr_legacy',
    description: 'Flour, wheat, white',
    nutrients: { calories: 364, protein: 10.3, carbohydrates: 76.3, fat: 1 },
    portions: [{ usda_portion_id: 5, amount: 1, measure: 'cup', gram_weight: 125, sequence: 1 }],
  },
  {
    fdcId: 7007,
    dataType: 'sr_legacy',
    description: 'Chicken, broilers or fryers, thigh, meat and skin, raw',
    nutrients: { calories: 206, protein: 17, fat: 15 },
  },
  {
    fdcId: 7008,
    dataType: 'sr_legacy',
    description: 'Shrimp, shell-on, raw',
    nutrients: { calories: 99, protein: 24, fat: 0.3 },
  },
  {
    fdcId: 7009,
    dataType: 'sr_legacy',
    description: 'Pasta, dry, enriched',
    nutrients: { calories: 371, protein: 13, carbohydrates: 75, fat: 1.5 },
  },
  {
    fdcId: 7010,
    dataType: 'sr_legacy',
    description: 'Pasta, cooked, enriched',
    nutrients: { calories: 158, protein: 5.8, carbohydrates: 31, fat: 0.9 },
  },
  {
    fdcId: 7011,
    dataType: 'sr_legacy',
    description: 'Tomato sauce',
    nutrients: { calories: 24, protein: 1.2, carbohydrates: 4.3, fat: 0.3 },
    portions: [{ usda_portion_id: 6, amount: 1, measure: 'cup', gram_weight: 245, sequence: 1 }],
  },
  {
    fdcId: 7012,
    dataType: 'sr_legacy',
    description: 'Soy sauce',
    nutrients: { calories: 53, protein: 8.1, carbohydrates: 4.9, sodium: 5493 },
    portions: [{ usda_portion_id: 7, amount: 1, measure: 'teaspoon', gram_weight: 6, sequence: 1 }],
  },
  {
    fdcId: 7013,
    dataType: 'sr_legacy',
    description: 'Carrot, raw',
    nutrients: { calories: 41, protein: 0.9, carbohydrates: 9.6, fat: 0.2, fiber: 2.8 },
    portions: [{ usda_portion_id: 8, amount: 1, measure: 'cup', gram_weight: 128, sequence: 1 }],
  },
  {
    fdcId: 7014,
    dataType: 'sr_legacy',
    description: 'Garlic',
    nutrients: { calories: 149, protein: 6.4, carbohydrates: 33, fat: 0.5 },
    portions: [{ usda_portion_id: 9, amount: 1, measure: 'clove', gram_weight: 3, sequence: 1 }],
  },
  {
    fdcId: 7015,
    dataType: 'sr_legacy',
    description: 'Chicken, fried, cooked',
    nutrients: { calories: 250, protein: 18, carbohydrates: 9, fat: 15 },
  },
  {
    fdcId: 7016,
    dataType: 'sr_legacy',
    description: 'Hot sauce, Louisiana-style',
    nutrients: { calories: 12, sodium: 2600 },
    portions: [{ usda_portion_id: 20, amount: 1, measure: 'teaspoon', gram_weight: 5, sequence: 1 }],
  },
  {
    fdcId: 7017,
    dataType: 'sr_legacy',
    description: 'Cornmeal, fine yellow',
    nutrients: { calories: 370, protein: 8, carbohydrates: 79, fat: 4, fiber: 4 },
    portions: [{ usda_portion_id: 21, amount: 1, measure: 'cup', gram_weight: 138, sequence: 1 }],
  },
  {
    fdcId: 7018,
    dataType: 'sr_legacy',
    description: 'Paprika, sweet',
    nutrients: { calories: 282, protein: 14, carbohydrates: 54, fat: 13, fiber: 35 },
    portions: [{ usda_portion_id: 22, amount: 1, measure: 'teaspoon', gram_weight: 2.3, sequence: 1 }],
  },
  {
    fdcId: 7019,
    dataType: 'sr_legacy',
    description: 'Garlic powder',
    nutrients: { calories: 331, protein: 17, carbohydrates: 73, fat: 0.7 },
    portions: [{ usda_portion_id: 23, amount: 1, measure: 'teaspoon', gram_weight: 3.1, sequence: 1 }],
  },
  {
    fdcId: 7020,
    dataType: 'sr_legacy',
    description: 'Pepper, black, ground',
    nutrients: { calories: 251, protein: 10, carbohydrates: 64, fat: 3.3, fiber: 25 },
    portions: [{ usda_portion_id: 24, amount: 1, measure: 'teaspoon', gram_weight: 2.3, sequence: 1 }],
  },
  {
    fdcId: 7021,
    dataType: 'sr_legacy',
    description: 'Pepper, cayenne, ground',
    nutrients: { calories: 318, protein: 12, carbohydrates: 57, fat: 17, fiber: 27 },
    portions: [{ usda_portion_id: 25, amount: 1, measure: 'teaspoon', gram_weight: 1.8, sequence: 1 }],
  },
  {
    fdcId: 7022,
    dataType: 'sr_legacy',
    description: 'Lemon, raw, without peel',
    nutrients: { calories: 29, protein: 1.1, carbohydrates: 9.3, fat: 0.3, fiber: 2.8 },
    portions: [{ usda_portion_id: 26, amount: 1, measure: 'item', gram_weight: 58, sequence: 1 }],
  },
];

export const ASA06_BUNDLE = buildCalculationBundle(ASA06_FOODS);
const ASA06_SESSION_RESULT = createAdvancedNutritionSession(ASA06_BUNDLE.manifest, ASA06_BUNDLE.records);
if (!ASA06_SESSION_RESULT.ok) throw new Error('ASA-06 synthetic session failed');
export const ASA06_SESSION: AdvancedNutritionSession = ASA06_SESSION_RESULT.session;

export function structuredLine(line: string): Record<string, unknown> {
  const parsed = parseIngredientLine(line);
  const obj: Record<string, unknown> = { original: parsed.original, name: parsed.name };
  if (parsed.amount !== null) obj.amount = parsed.amount;
  if (parsed.unit) obj.unit = parsed.unit;
  return obj;
}

export function makeRecipe(
  title: string,
  ingredients: ReadonlyArray<string>,
  instructions: ReadonlyArray<string>,
  servings = 4,
): ObsidianRecipe {
  return {
    id: title.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    fileName: `${title}.md`,
    filePath: `Recipes/${title}.md`,
    rawMarkdown: '',
    title,
    tags: ['food/recipes'],
    category: 'Main Course',
    cuisine: 'American',
    difficulty: 'Easy',
    rating: 0,
    servings,
    ingredients: ingredients.map((line) => structuredLine(line)),
    instructions: instructions.map((text, index) => ({ stepNumber: index + 1, text })),
    callouts: [],
    wikilinks: [],
    dataviewFields: {},
    frontmatter: {},
  } as unknown as ObsidianRecipe;
}

const FDC_BY_LINE: ReadonlyArray<[RegExp, {
  readonly fdcId: number;
  readonly portionIndex?: number;
  readonly edibleYieldPercent?: number;
  readonly edibleYieldRationale?: string;
}]> = [
  [/canola oil/i, { fdcId: 7001, portionIndex: 0 }],
  [/catfish/i, { fdcId: 7002 }],
  [/salt/i, { fdcId: 7003, portionIndex: 0 }],
  [/olive oil/i, { fdcId: 7004, portionIndex: 0 }],
  [/buttermilk/i, { fdcId: 7005, portionIndex: 0 }],
  [/flour/i, { fdcId: 7006, portionIndex: 0 }],
  [/hot sauce/i, { fdcId: 7016, portionIndex: 0 }],
  [/cornmeal/i, { fdcId: 7017, portionIndex: 0 }],
  [/paprika/i, { fdcId: 7018, portionIndex: 0 }],
  [/garlic powder/i, { fdcId: 7019, portionIndex: 0 }],
  [/black pepper/i, { fdcId: 7020, portionIndex: 0 }],
  [/cayenne/i, { fdcId: 7021, portionIndex: 0 }],
  [/lemon/i, { fdcId: 7022, portionIndex: 0 }],
  [/chicken thighs/i, {
    fdcId: 7007,
    edibleYieldPercent: 70,
    edibleYieldRationale: 'Bone and some skin are removed; about 70% of the purchased bone-in mass is edible meat and skin.',
  }],
  [/fried chicken/i, { fdcId: 7015 }],
  [/shrimp/i, { fdcId: 7008 }],
  [/dry.*pasta|pasta.*dry/i, { fdcId: 7009 }],
  [/cooked.*pasta|pasta.*cooked/i, { fdcId: 7010 }],
  [/tomato sauce/i, { fdcId: 7011, portionIndex: 0 }],
  [/soy sauce/i, { fdcId: 7012, portionIndex: 0 }],
  [/carrot/i, { fdcId: 7013, portionIndex: 0 }],
  [/garlic/i, { fdcId: 7014, portionIndex: 0 }],
];

export interface PreparedReview {
  readonly session: AdvancedNutritionSession;
  readonly recipe: ObsidianRecipe;
  readonly adapted: ReadonlyArray<AdaptedIngredient>;
  readonly state: Phase4State;
}

export function prepareReview(
  recipe: ObsidianRecipe,
  options: {
    readonly session?: AdvancedNutritionSession;
    readonly onlyLinePattern?: RegExp;
  } = {},
): PreparedReview {
  const session = options.session ?? ASA06_SESSION;
  const adaptation = adaptRecipe(recipe);
  if (!adaptation.ok) throw new Error('ASA-06 recipe did not adapt');
  const adapted = adaptation.recipe.adapted;
  let state = phase4Reducer(INITIAL_PHASE4_STATE, {
    type: 'initialize',
    recipeKey: adaptation.recipe.recipe_key,
    sessionIdentity: phase4SessionIdentity(session.metadata()),
    rows: buildReviewRows(session, adapted),
    baseServings: adaptation.recipe.base_servings,
  });
  for (const row of state.rows) {
    if (options.onlyLinePattern !== undefined && !options.onlyLinePattern.test(row.original_text)) continue;
    const match = FDC_BY_LINE.find(([pattern]) => pattern.test(row.original_text));
    if (match === undefined) continue;
    const { fdcId, portionIndex } = match[1];
    let selectedPortion = portionIndex;
    if (selectedPortion !== undefined) {
      const projection = projectCulinaryIngredient(row.original_text);
      if (projection.measurement_kind === 'volume' && projection.milliliters !== null) {
        const deterministic = selectDeterministicVolumePortionIndex(
          session,
          fdcId,
          projection.milliliters,
          projection.normalized_unit ?? projection.unit ?? undefined,
          projection.identity,
        );
        if (deterministic !== undefined) selectedPortion = deterministic;
      }
    }
    const outcome = selectAuthenticatedNutritionSource(session, adapted, state, {
      lineRef: row.line_ref,
      fdcId,
      ...(selectedPortion !== undefined ? { portionIndex: selectedPortion } : {}),
      selectionOrigin: 'shiso_user_directed',
      ...(match[1].edibleYieldPercent !== undefined
        ? {
            edibleYieldPercent: match[1].edibleYieldPercent,
            edibleYieldRationale: match[1].edibleYieldRationale ?? '',
          }
        : {}),
    });
    if (!outcome.ok) {
      throw new Error(`ASA-06 source selection failed for ${row.original_text}: ${outcome.summary}`);
    }
    state = outcome.state;
  }
  const calculated = session.calculate(buildCalculationRequest(adapted, state));
  if (!calculated.ok) throw new Error('ASA-06 fixture calculation failed');
  state = phase4Reducer(state, {
    type: 'preview_succeeded',
    seq: state.operationSeq,
    recipeKey: state.recipeKey as string,
    preview: calculated.preview,
  });
  return { session, recipe, adapted, state };
}

export function catfishRecipe(): ObsidianRecipe {
  return makeRecipe(
    'Southern Fried Catfish',
    [
      '2 cups canola oil, or enough for a 1/2-inch depth in the skillet',
      '600 g catfish fillets',
      '1 tsp salt',
    ],
    ['Heat the oil 1/2-inch deep in a skillet and fry the catfish until crisp and golden.'],
  );
}

export function buttermilkFriedChickenRecipe(): ObsidianRecipe {
  return makeRecipe(
    'Buttermilk Fried Chicken',
    [
      '2 lb bone-in chicken thighs',
      '1 cup buttermilk',
      '1 cup flour',
      '2 cups canola oil, for frying',
      '1 tsp salt',
    ],
    [
      'Marinate the chicken in the buttermilk for at least 4 hours.',
      'Dredge each piece in flour, shaking off the excess.',
      'Heat the oil in a deep skillet and shallow-fry the chicken until crisp. Discard the marinade.',
    ],
  );
}

export function shrimpPastaRecipe(pastaLine: '200 g dry pasta' | '400 g cooked pasta'): ObsidianRecipe {
  return makeRecipe(
    'Shrimp Pasta',
    [pastaLine, '450 g shell-on shrimp', '2 cups tomato sauce', '1 tbsp olive oil'],
    ['Simmer the tomato sauce with olive oil, fold in the shrimp and pasta, and serve hot.'],
    2,
  );
}

export function ordinarySoupRecipe(): ObsidianRecipe {
  return makeRecipe(
    'Vegetable Soup',
    ['1 tbsp olive oil', '2 cups carrot, raw', '2 cloves garlic', '1 tsp salt'],
    ['Add the oil, carrot, and garlic to the pot and simmer until tender.'],
    4,
  );
}

export function preparedFriedChickenRecipe(): ObsidianRecipe {
  return makeRecipe(
    'Prepared Fried Chicken with Oil',
    ['200 g fried chicken, cooked', '2 cups canola oil, for frying'],
    ['Reheat the prepared fried chicken; discard any oil used for frying.'],
    2,
  );
}

export function dredgedFriedCatfishRecipe(): ObsidianRecipe {
  return makeRecipe(
    'Dredged Fried Catfish',
    ['2 cups canola oil, for frying', '600 g catfish fillets', '1 cup flour', '1 tsp salt'],
    [
      'Dredge the catfish fillets in the flour, shaking off the excess.',
      'Heat the oil 1/2-inch deep in a skillet and shallow-fry the catfish until crisp and golden.',
    ],
  );
}


/** Actual owner-provided ASA-06-L2 fixture, resolved through synthetic food records only. */
export function southernCornmealFriedCatfishRecipe(): ObsidianRecipe {
  return makeRecipe(
    'Southern Cornmeal-Fried Catfish',
    [
      '1.5 lb skinless catfish fillets',
      '0.5 cup buttermilk',
      '1 tsp Louisiana-style hot sauce',
      '0.75 cup fine yellow cornmeal',
      '0.25 cup all-purpose flour',
      '1 tsp fine sea salt',
      '1 tsp sweet paprika',
      '0.5 tsp garlic powder',
      '0.5 tsp ground black pepper',
      '0.25 tsp ground cayenne',
      '2 cups canola oil',
      '1 lemon',
    ],
    [
      'Soak the catfish fillets in the buttermilk and hot sauce; drain excess liquid.',
      'Combine the cornmeal, flour, salt, paprika, garlic powder, black pepper, and cayenne.',
      'Press the seasoned cornmeal and flour dredge onto the fish, then shake off loose coating.',
      'Heat the canola oil 1/2 inch deep in a skillet to 350°F and pan-fry the fish until golden and crisp.',
      'Drain the finished fish on a wire rack, then serve with lemon.',
    ],
    4,
  );
}
