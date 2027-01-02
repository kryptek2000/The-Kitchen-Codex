/**
 * NSR-01 — cooking-retention candidate boundary.
 *
 * Incorporated cooking fat in an oven/sauté recipe is not a frying medium.
 * Genuine frying, discarded marinade and coating uncertainty stay unchanged.
 * Synthetic repository fixtures only.
 */
import { describe, expect, it } from 'vitest';

import {
  buildResolvedCookingLineTargets,
  buildUnresolvedCookingRetentionFallbackProposals,
  selectCookingRetentionCandidateTargets,
} from '../../src/application/nutritionAiCooking';
import { makeRecipe, prepareReview } from '../fixtures/asa06CookingFixtures';

function skilletChickenRecipe() {
  return makeRecipe(
    'Skillet Chicken with Cream Sauce',
    [
      '2 tbsp extra-virgin olive oil',
      '600 g chicken thighs',
      '3 garlic cloves',
      '1 tsp salt',
    ],
    [
      'Preheat the oven to 350 degrees F.',
      'Dredge the chicken thighs in blackening spice and sear in a cast iron skillet.',
      'In a saute pan over medium heat, add the olive oil. Add garlic and lightly caramelize, then add the chicken and finish in the oven.',
      'Stir in the pan sauce and serve.',
    ],
  );
}

describe('NSR-01 cooking-retention candidate selection', () => {
  it('does not flag incorporated olive oil in an oven/sauté recipe because of an oven temperature or a dry dredge', () => {
    const prepared = prepareReview(skilletChickenRecipe());
    const targets = buildResolvedCookingLineTargets({
      session: prepared.session,
      adapted: prepared.adapted,
      state: prepared.state,
    });
    expect(targets.some((target) => /olive oil/i.test(target.original_text))).toBe(true);
    expect(selectCookingRetentionCandidateTargets({ recipe: prepared.recipe, targets })).toEqual([]);
    expect(buildUnresolvedCookingRetentionFallbackProposals({ recipe: prepared.recipe, targets })).toEqual([]);
  });

  it('still flags oil for genuine frying and keeps discarded-marinade lines', () => {
    const fried = prepareReview(makeRecipe(
      'Skillet Fried Catfish',
      ['2 cups canola oil', '600 g catfish fillets', '1 tsp salt'],
      ['Heat the oil in a skillet and fry the catfish until crisp and golden.'],
    ));
    const friedTargets = buildResolvedCookingLineTargets({
      session: fried.session,
      adapted: fried.adapted,
      state: fried.state,
    });
    const friedCandidates = selectCookingRetentionCandidateTargets({
      recipe: fried.recipe,
      targets: friedTargets,
    });
    expect(friedCandidates.some((target) => /canola oil/i.test(target.original_text))).toBe(true);

    const marinated = prepareReview(makeRecipe(
      'Buttermilk Soaked Chicken',
      ['1 cup buttermilk', '600 g chicken thighs', '1 tsp salt'],
      ['Marinate the chicken in the buttermilk overnight, then drain and discard the marinade before roasting.'],
    ));
    const marinatedTargets = buildResolvedCookingLineTargets({
      session: marinated.session,
      adapted: marinated.adapted,
      state: marinated.state,
    });
    const marinatedCandidates = selectCookingRetentionCandidateTargets({
      recipe: marinated.recipe,
      targets: marinatedTargets,
    });
    expect(marinatedCandidates.some((target) => /buttermilk/i.test(target.original_text))).toBe(true);
  });
});
