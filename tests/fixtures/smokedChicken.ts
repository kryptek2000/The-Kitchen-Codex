/**
 * Disposable smoked-chicken fixture reconstructed from the owner's confirmed
 * Vault Intelligence symptoms. It is intentionally not read from any personal
 * Vault and contains no credentials or provider data.
 *
 * It reproduces:
 *  - a long ingredient name/preparation that previously hit the 80-char cut;
 *  - a baking-sheet instruction that must not classify the dish as Baking;
 *  - four hours of refrigeration plus five minutes of resting;
 *  - 45–60 minutes of active smoking plus 1–3 minutes of broiling;
 *  - a barbecue title/ingredient marker;
 *  - a low-coverage nutrition shape that must not be offered as credible.
 */
export const SMOKED_CHICKEN_INGREDIENT_NAME =
  'whole chicken (about 5 pounds), preferably air-chilled, humanely raised, and patted completely dry';

export const SMOKED_CHICKEN_INGREDIENT_PREPARATION =
  'trimmed of excess fat, patted completely dry, and seasoned evenly under the skin and inside the cavity';

export const SMOKED_CHICKEN_MARKDOWN = `---
title: "Smoked Chicken Dinner"
category:
cuisine:
servings:
---
# Smoked Chicken Dinner

## Ingredients

- 1 whole chicken (about 5 pounds), preferably air-chilled, humanely raised, and patted completely dry
- 1 cup barbecue sauce
- 1 tbsp olive oil

## Instructions

1. Pat the chicken dry and coat it with barbecue sauce and olive oil.
2. Place the chicken on a baking sheet.
3. Refrigerate uncovered for 4 hours to dry-brine.
4. Smoke at 225°F for approximately 45–60 minutes, until the internal temperature reaches 165°F.
5. Broil for 1–3 minutes to crisp the skin.
6. Rest for 5 minutes before carving.
`;

export const SMOKED_CHICKEN_REQUEST = {
  title: 'Smoked Chicken Dinner',
  rawMarkdown: SMOKED_CHICKEN_MARKDOWN,
  ingredients: [
    {
      original: `1 ${SMOKED_CHICKEN_INGREDIENT_NAME}`,
      amount: 1,
      unit: '',
      name: SMOKED_CHICKEN_INGREDIENT_NAME,
    },
    { original: '1 cup barbecue sauce', amount: 1, unit: 'cup', name: 'barbecue sauce' },
    { original: '1 tbsp olive oil', amount: 1, unit: 'tbsp', name: 'olive oil' },
  ],
  instructions: [
    { text: 'Pat the chicken dry and coat it with barbecue sauce and olive oil.' },
    { text: 'Place the chicken on a baking sheet.' },
    { text: 'Refrigerate uncovered for 4 hours to dry-brine.' },
    { text: 'Smoke at 225°F for approximately 45–60 minutes, until the internal temperature reaches 165°F.' },
    { text: 'Broil for 1–3 minutes to crisp the skin.' },
    { text: 'Rest for 5 minutes before carving.' },
  ],
};

/**
 * Low-coverage "Chicken Dinner" shape. The baseline estimator resolved only
 * 1/2 tsp black pepper (3 kcal total) and the UI displayed that total as
 * "3 kcal / serving". It must never be offered as recovered nutrition.
 */
export const CHICKEN_DINNER_LOW_COVERAGE_REQUEST = {
  title: 'Chicken Dinner',
  ingredients: ['1 whole chicken', '1/2 tsp black pepper', '1 tsp salt'],
  instructions: ['Cook the chicken.'],
};
