import { describe, expect, it } from 'vitest';
import {
  applyRequirementChange,
  assertDraftMatchesTask,
  classifyDraftAgainstTask,
  createTaskIdentity,
  dishTokens,
  draftMatchesTask,
  extractReplacementDish,
  extractRequestedDish,
  extractRequirementChange,
  type TaskDraftEvidence,
} from '../../src/core/shiso/creationTaskIdentity';

function draft(title: string, ingredients: string[], steps: string[] = [], extra: Partial<TaskDraftEvidence> = {}): TaskDraftEvidence {
  return {
    title,
    ingredients: ingredients.map((name) => ({ name })),
    steps: steps.map((text) => ({ text })),
    ...extra,
  };
}

describe('SHISO creation task identity', () => {
  it.each([
    ['Shiso, create a recipe for Fried Catfish, with image.', 'Fried Catfish'],
    ['Create a recipe for Zuppa Toscana with an image.', 'Zuppa Toscana'],
    ['Create Mango Habanero Wings with an image.', 'Mango Habanero Wings'],
    ['Make me a recipe called Mac and Cheese.', 'Mac and Cheese'],
    ['Create a recipe with image: Chicken and dumplings', 'Chicken and dumplings'],
  ])('extracts the requested dish from: %s', (message, expected) => {
    expect(extractRequestedDish(message)).toBe(expected);
  });

  it('extracts the dish before a trailing recipe or serving clause', () => {
    expect(extractRequestedDish('Create a pork and cabbage mandu recipe for four people.')).toBe('pork and cabbage mandu');
    expect(extractRequestedDish('Create a recipe for pork and cabbage mandu for four people.')).toBe('pork and cabbage mandu');
    expect(extractRequestedDish('Create a spicy Mexican chicken casserole for six people.')).toBe('spicy Mexican chicken casserole');
  });

  it('extracts explicit replacement dishes but not serving changes', () => {
    expect(extractReplacementDish('Actually change it to Blackened Catfish.')).toBe('Blackened Catfish');
    expect(extractReplacementDish('Use shrimp instead.')).toBe('shrimp');
    expect(extractReplacementDish('Change it to eight servings.')).toBe('');
  });

  it('never treats a nutrition operation or its control verbs as the requested dish', () => {
    for (const message of [
      'generate nutrition, apply, and save',
      'Generate nutrition for the active recipe.',
      'Apply the nutrition review and save it.',
      'Complete the nutrition.',
      'Fix the nutrition for this recipe.',
    ]) {
      expect(extractRequestedDish(message), message).toBe('');
      expect(createTaskIdentity(message), message).toBeNull();
    }
    expect(extractRequestedDish('Make another recipe for tomato soup.')).toBe('tomato soup');
    expect(extractRequestedDish('Create a high-protein chicken recipe.')).toBe('high-protein chicken');
  });

  it('accepts modifier-rich catfish variations while rejecting the unrelated chickpea dish', () => {
    const task = createTaskIdentity('Create a recipe for Fried Catfish, with image.');
    const catfish = draft('Southern Cornmeal-Fried Catfish', ['catfish fillets', 'cornmeal'], ['Fry the catfish until crisp.']);
    expect(classifyDraftAgainstTask(task, catfish).decision).toBe('match');
    expect(classifyDraftAgainstTask(task, draft('Crispy Southern Catfish', ['catfish', 'buttermilk'])).decision).not.toBe('reject');
    expect(classifyDraftAgainstTask(task, draft('Cajun Fried Catfish', ['catfish', 'cajun seasoning'])).decision).toBe('match');
    expect(classifyDraftAgainstTask(task, draft('Lemon-Paprika Chickpeas with Spinach and Yogurt', ['chickpeas', 'spinach', 'yogurt'])).decision).toBe('reject');
  });

  it.each([
    ['Fish Tacos', 'Crispy Cod Tacos', ['cod', 'tortillas'], ['tacos'], 'match'],
    ['Chicken Parmesan', 'Chicken Parmigiana', ['chicken breast', 'parmesan'], ['breaded chicken'], 'match'],
    ['Beef Stroganoff', 'Creamy Mushroom Beef', ['beef', 'mushrooms', 'cream'], ['simmer the beef'], 'match'],
  ])('accepts legitimate variation: %s -> %s', (request, title, ingredients, steps, expected) => {
    const task = createTaskIdentity(`Create a recipe for ${request}.`);
    expect(classifyDraftAgainstTask(task, draft(title, ingredients, steps)).decision).toBe(expected);
  });

  it('marks a principal-food substitution with the same dish form for review', () => {
    const task = createTaskIdentity('Create a recipe for Tomato Soup.');
    const result = classifyDraftAgainstTask(task, draft('Roasted Red Pepper Soup', ['red peppers', 'stock'], ['Roast the peppers and simmer.']));
    expect(result.decision).toBe('review');
    expect(result.reason).toBe('principal_substitution');
    expect(draftMatchesTask(task, 'Roasted Red Pepper Soup')).toBe(true);
  });

  it('rejects dietary conflicts and unrelated dishes', () => {
    const vegetarian = createTaskIdentity('Create a vegetarian recipe for chili.');
    expect(classifyDraftAgainstTask(vegetarian, draft('Beef Chili', ['ground beef', 'beans'])).decision).toBe('reject');
    const catfish = createTaskIdentity('Create a recipe for Fried Catfish.');
    expect(() => assertDraftMatchesTask(catfish, draft('Lemon Chicken', ['chicken', 'lemon']))).toThrow(/instead of the requested/i);
  });

  it('does not over-tokenize generic request words', () => {
    expect(dishTokens('Create a recipe for Fried Catfish with an image')).toEqual(['fried', 'catfish']);
  });
});

describe('SHISO culinary corpus — false accept/reject coverage', () => {
  const cases: Array<{
    request: string;
    draft: TaskDraftEvidence;
    expected: 'match' | 'review' | 'reject';
    label: string;
  }> = [
    { label: 'regional soup synonym', request: 'Zuppa Toscana', draft: draft('Tuscan Sausage Potato Soup', ['sausage', 'potato', 'kale']), expected: 'match' },
    { label: 'descriptive soup', request: 'Tomato Soup', draft: draft('Creamy Tomato Basil Soup', ['tomatoes', 'cream', 'basil']), expected: 'match' },
    { label: 'sourdough loaf', request: 'Sourdough Bread', draft: draft('Country Sourdough Loaf', ['sourdough starter', 'flour']), expected: 'match' },
    { label: 'dessert form variation', request: 'Chocolate Cake', draft: draft('Flourless Chocolate Torte', ['chocolate', 'eggs', 'butter']), expected: 'match' },
    { label: 'sauce synonym', request: 'Pesto Sauce', draft: draft('Basil Pesto', ['basil', 'pine nuts', 'parmesan']), expected: 'match' },
    { label: 'vegetarian substitution', request: 'Vegetarian Chili', draft: draft('Three-Bean Chili', ['beans', 'tomatoes', 'peppers']), expected: 'match' },
    { label: 'gluten-free conflict', request: 'Gluten-free bread', draft: draft('Country Sourdough Bread', ['wheat flour', 'sourdough starter']), expected: 'reject' },
    { label: 'explicit method conflict', request: 'Fried Catfish', draft: draft('Grilled Catfish', ['catfish', 'lemon'], ['Grill the catfish.']), expected: 'reject' },
    { label: 'same protein unrelated form', request: 'Fried Catfish', draft: draft('Catfish Chowder', ['catfish', 'cream', 'potato']), expected: 'review' },
    { label: 'unrelated meat', request: 'Fried Catfish', draft: draft('Fried Chicken', ['chicken', 'flour']), expected: 'reject' },
    { label: 'unrelated vegetarian dish', request: 'Beef Stroganoff', draft: draft('Chickpea Spinach Curry', ['chickpeas', 'spinach', 'coconut milk']), expected: 'reject' },
    { label: 'parmesan substitution', request: 'Chicken Parmesan', draft: draft('Eggplant Parmesan', ['eggplant', 'parmesan']), expected: 'review' },
  ];

  it.each(cases)('$label: $request -> $draft.title', ({ request, draft: value, expected }) => {
    const task = createTaskIdentity(`Create a recipe for ${request}.`);
    const result = classifyDraftAgainstTask(task, value);
    expect(result.decision).toBe(expected);
  });
});

describe('SHISO contradictory provider output', () => {
  it('rejects a different-title draft even when structured content appears to match', () => {
    const task = createTaskIdentity('Create a recipe for Fried Catfish.');
    const contradictory = draft('Lemon-Paprika Chickpeas with Spinach and Yogurt', ['catfish', 'cornmeal']);
    const result = classifyDraftAgainstTask(task, contradictory);
    expect(result.decision).toBe('reject');
    expect(result.reason).toBe('title_principal_conflict');
    expect(draftMatchesTask(task, contradictory)).toBe(false);
  });
});

describe('SHISO explicit exclusions', () => {
  it('rejects a draft that contains an explicitly excluded ingredient', () => {
    const task = createTaskIdentity('Create a recipe for Fried Catfish without dairy.');
    const withDairy = draft('Crispy Catfish', ['catfish', 'butter', 'cream']);
    expect(classifyDraftAgainstTask(task, withDairy).decision).toBe('reject');
    expect(draftMatchesTask(task, withDairy)).toBe(false);
    expect(classifyDraftAgainstTask(task, draft('Crispy Catfish', ['catfish', 'cornmeal'])).decision).not.toBe('reject');
  });
});


describe('SHISO F2-B — mandatory explicit requirements', () => {
  it('rejects a missing positive ingredient, even when the title matches exactly', () => {
    const task = createTaskIdentity('Create a recipe for Tomato Soup with mushrooms.');
    const missing = classifyDraftAgainstTask(task, draft('Tomato Soup', ['tomatoes']));
    expect(missing.decision).toBe('reject');
    expect(missing.constraint).toBe('missing_ingredient');
    expect(missing.missingRequirements).toEqual(['mushrooms']);

    const titleOnly = classifyDraftAgainstTask(task, draft('Mushroom Tomato Soup', ['tomatoes']));
    expect(titleOnly.decision).toBe('reject');
    expect(titleOnly.constraint).toBe('missing_ingredient');

    const included = classifyDraftAgainstTask(task, draft('Tomato Soup', ['tomatoes', 'cremini mushrooms']));
    expect(included.decision).toBe('match');
  });

  it('accepts cremini mushrooms as mushrooms in chicken soup and rejects their omission', () => {
    const task = createTaskIdentity('Create a recipe for Chicken soup with mushrooms.');
    expect(classifyDraftAgainstTask(task, draft('Chicken Soup', ['chicken', 'cremini mushrooms'])).decision).not.toBe('reject');
    const missing = classifyDraftAgainstTask(task, draft('Chicken Soup', ['chicken', 'stock']));
    expect(missing.decision).toBe('reject');
    expect(missing.missingRequirements).toEqual(['mushrooms']);
  });

  it('does not let title-only or unrelated vegetables satisfy an explicit ingredient', () => {
    const task = createTaskIdentity('Create a recipe for Pasta with spinach.');
    expect(classifyDraftAgainstTask(task, draft('Spinach Pasta', ['pasta'])).decision).toBe('reject');
    expect(classifyDraftAgainstTask(task, draft('Spinach Pasta', ['pasta', 'kale'])).decision).toBe('reject');
    expect(classifyDraftAgainstTask(task, draft('Spinach Pasta', ['pasta', 'baby spinach'])).decision).toBe('match');
  });

  it('enforces explicit exclusions and gluten-free constraints', () => {
    const noGarlic = createTaskIdentity('Create a recipe for Pasta without garlic.');
    expect(classifyDraftAgainstTask(noGarlic, draft('Garlic Pasta', ['pasta', 'garlic'])).decision).toBe('reject');
    expect(classifyDraftAgainstTask(noGarlic, draft('Pasta', ['pasta'])).decision).not.toBe('reject');

    const glutenFree = createTaskIdentity('Create a recipe for Gluten-free bread.');
    const wheat = classifyDraftAgainstTask(glutenFree, draft('Country Sourdough Bread', ['wheat flour', 'sourdough starter']));
    expect(wheat.decision).toBe('reject');
    expect(wheat.constraint).toBe('dietary');
    expect(classifyDraftAgainstTask(glutenFree, draft('Gluten-Free Bread', ['gluten-free flour', 'yeast'])).decision).not.toBe('reject');
  });

  it('preserves legitimate catfish variation and rejects an unrelated dish', () => {
    const catfish = createTaskIdentity('Create a recipe for Fried Catfish.');
    expect(classifyDraftAgainstTask(catfish, draft('Crispy Southern Catfish', ['catfish', 'cornmeal'], ['Fry until golden.'])).decision).not.toBe('reject');
    expect(classifyDraftAgainstTask(catfish, draft('Lemon-Paprika Chickpeas', ['chickpeas', 'spinach'])).decision).toBe('reject');
  });

  it('applies an owner-authorized mushroom-to-onion replacement to the task', () => {
    const task = createTaskIdentity('Create a recipe for Tomato Soup with mushrooms.');
    const change = extractRequirementChange('Replace the mushrooms with onions.');
    expect(change).toEqual({ remove: ['mushrooms'], add: ['onions'] });
    const updated = applyRequirementChange(task, change);
    expect(updated?.explicitIngredients).toEqual(['onions']);
    expect(updated?.exclusions).toContain('mushrooms');
    expect(classifyDraftAgainstTask(updated, draft('Tomato Soup', ['tomatoes', 'onions'])).decision).not.toBe('reject');
    expect(classifyDraftAgainstTask(updated, draft('Tomato Soup', ['tomatoes', 'mushrooms'])).decision).toBe('reject');
  });

  it('does not apply a removal that does not match an existing requirement', () => {
    const task = createTaskIdentity('Create a recipe for Tomato Soup with mushrooms.');
    const updated = applyRequirementChange(task, extractRequirementChange('Remove the basil.'));
    expect(updated?.explicitIngredients).toEqual(['mushrooms']);
    expect(updated?.exclusions).not.toContain('basil');
  });
});

describe('SHISO live owner acceptance correction — task identity', () => {
  it('extracts the dish from the owner phrase "recipe with image: ..." and rejects an unrelated replacement', () => {
    const task = createTaskIdentity('Create a recipe with image: Chicken and dumplings');
    expect(task?.requestedDish).toBe('Chicken and dumplings');
    expect(classifyDraftAgainstTask(task, draft('Lemon-Garlic Chickpeas with Spinach and Feta', ['chickpeas', 'spinach', 'feta'])).decision).toBe('reject');
    expect(classifyDraftAgainstTask(task, draft('Homestyle Chicken and Drop Dumplings', ['chicken', 'flour'])).decision).not.toBe('reject');
  });
});

describe('SHISO F3 — mandatory multi-word ingredient identity', () => {
  it.each([
    ['Red bell peppers', 'Tomato Soup', ['tomatoes', 'red onions']],
    ['Extra virgin olive oil', 'Soup', ['water', 'virgin coconut oil']],
    ['Black beans', 'Salad', ['lettuce', 'black pepper']],
    ['Red bell peppers', 'Tomato Soup', ['tomatoes', 'red onions and yellow bell peppers']],
    ['Black beans', 'Salad', ['lettuce', 'black pepper and kidney beans']],
    ['Extra virgin olive oil', 'Soup', ['water', 'ordinary refined olive oil']],
  ] as const)('rejects %s satisfied only by an incidental token in %j', (required, title, ingredients) => {
    const task = createTaskIdentity(`Create a recipe for ${title} with ${required.toLowerCase()}.`);
    const result = classifyDraftAgainstTask(task, draft(title, [...ingredients]));
    expect(result.decision).toBe('reject');
    expect(result.constraint).toBe('missing_ingredient');
    expect(result.missingRequirements).toEqual([required.toLowerCase()]);
  });

  it.each([
    ['Red bell peppers', 'Tomato Soup', ['tomatoes', 'chopped red bell pepper']],
    ['Extra virgin olive oil', 'Soup', ['water', 'extra-virgin olive oil']],
    ['Black beans', 'Salad', ['lettuce', 'canned black beans']],
    ['Mushrooms', 'Soup', ['water', 'cremini mushrooms']],
    ['Cornmeal', 'Soup', ['water', 'yellow cornmeal']],
  ] as const)('accepts %s when a structured entry contains the complete identity', (required, title, ingredients) => {
    const task = createTaskIdentity(`Create a recipe for ${title} with ${required.toLowerCase()}.`);
    const result = classifyDraftAgainstTask(task, draft(title, [...ingredients]));
    expect(result.decision).not.toBe('reject');
  });

  it('does not combine words from separate ingredient entries', () => {
    const task = createTaskIdentity('Create a recipe for Tomato Soup with red bell peppers.');
    const result = classifyDraftAgainstTask(task, draft('Tomato Soup', ['tomatoes', 'red onions', 'yellow bell peppers']));
    expect(result.decision).toBe('reject');
    expect(result.missingRequirements).toEqual(['red bell peppers']);
  });
});
