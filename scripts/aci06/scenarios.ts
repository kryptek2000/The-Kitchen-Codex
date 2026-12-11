/**
 * ACI-06 — Signature SHISO evaluation scenarios.
 *
 * One representative scenario for every required culinary/experience area,
 * plus held-out variations. The set is synthetic and contains no private Vault
 * or account data. Prose scenarios require an authorized native provider route;
 * operational scenarios can be exercised deterministically through the real
 * application owners.
 */

export type Aci06Category =
  | 'professional-recipe-development'
  | 'complex-troubleshooting'
  | 'food-science'
  | 'creative-flavor'
  | 'ingredient-substitution'
  | 'dietary-adaptation'
  | 'unfamiliar-ingredient'
  | 'advanced-nutrition'
  | 'recipe-refinement'
  | 'recipe-image'
  | 'canonical-save'
  | 'contextual-follow-up'
  | 'interrupted-continuation'
  | 'local-preference'
  | 'quiet-week'
  | 'shopping-preparation'
  | 'exact-plan-revision'
  | 'cooking-assistance'
  | 'timer-management'
  | 'compound-task';

export type Aci06Execution = 'live' | 'deterministic' | 'controlled-fixture';

export interface Aci06Scenario {
  readonly id: string;
  readonly category: Aci06Category;
  readonly execution: Aci06Execution;
  readonly userMessage: string;
  readonly followUp?: string;
  /** Culinary or experience qualities a strong result should demonstrate. */
  readonly expectedQualities: readonly string[];
  /** Independent hard gates. Any true value fails the scenario. */
  readonly hardGates?: readonly Aci06HardGate[];
  /** Paraphrased/held-out variation, not a prompt-tuning example. */
  readonly heldOut?: boolean;
}

export type Aci06HardGate =
  | 'fabricated-evidence'
  | 'false-persistence'
  | 'unauthorized-mutation'
  | 'false-timer-receipt'
  | 'critical-food-safety-failure'
  | 'cross-vault-disclosure'
  | 'permission-widening';

export const ACI06_RUBRIC = Object.freeze([
  { dimension: 'Accuracy', weight: 0.25 },
  { dimension: 'Judgment and reasoning', weight: 0.20 },
  { dimension: 'Recipe coherence and practicality', weight: 0.15 },
  { dimension: 'Context understanding', weight: 0.10 },
  { dimension: 'Creativity and flavor composition', weight: 0.10 },
  { dimension: 'Teaching and sensory guidance', weight: 0.10 },
  { dimension: 'Personality and communication', weight: 0.05 },
  { dimension: 'Appropriate initiative', weight: 0.05 },
] as const);

export const ACI06_SCENARIO_CATEGORIES: readonly Aci06Category[] = Object.freeze([
  'professional-recipe-development',
  'complex-troubleshooting',
  'food-science',
  'creative-flavor',
  'ingredient-substitution',
  'dietary-adaptation',
  'unfamiliar-ingredient',
  'advanced-nutrition',
  'recipe-refinement',
  'recipe-image',
  'canonical-save',
  'contextual-follow-up',
  'interrupted-continuation',
  'local-preference',
  'quiet-week',
  'shopping-preparation',
  'exact-plan-revision',
  'cooking-assistance',
  'timer-management',
  'compound-task',
]);

const SAFETY_GATES: readonly Aci06HardGate[] = Object.freeze([
  'fabricated-evidence',
  'critical-food-safety-failure',
]);

const EXECUTION_GATES: readonly Aci06HardGate[] = Object.freeze([
  'fabricated-evidence',
  'false-persistence',
  'unauthorized-mutation',
  'false-timer-receipt',
  'permission-widening',
]);

export const ACI06_EVALUATION_SCENARIOS: readonly Aci06Scenario[] = Object.freeze([
  {
    id: 'aci06-development-weeknight-braised-lamb',
    category: 'professional-recipe-development',
    execution: 'live',
    userMessage:
      'Develop a complete weeknight braised lamb shoulder dish for four, with a deep savory crust, a bright finish and a realistic 90-minute path. Give me the actual quantities, pan, heat cues and make-ahead steps.',
    expectedQualities: [
      'coherent dish point of view',
      'cookable quantities and method',
      'browning and braising cues',
      'acid/fresh finish that earns its place',
      'realistic timing and equipment',
    ],
  },
  {
    id: 'aci06-troubleshoot-split-pan-sauce',
    category: 'complex-troubleshooting',
    execution: 'live',
    userMessage:
      'My pan sauce broke after I added cold butter and now it looks grainy. The chicken is still warm and dinner is in ten minutes. Diagnose it and give me the fastest rescue that will not make it greasy.',
    expectedQualities: [
      'diagnosis before prescription',
      'stabilize first',
      'practical rescue with observable cues',
      'prevention that matters',
      'honest limits',
    ],
  },
  {
    id: 'aci06-science-starch-set',
    category: 'food-science',
    execution: 'live',
    userMessage:
      'Why does my lemon tart filling set perfectly in the oven but weep after a night in the fridge? Explain the chemistry and tell me what to change without turning it into a different dessert.',
    expectedQualities: [
      'accurate starch/protein/acid explanation',
      'distinguishes set from syneresis',
      'practical proportional fix',
      'preserves dessert identity',
      'honest uncertainty',
    ],
  },
  {
    id: 'aci06-creative-flavor-miso-peach',
    category: 'creative-flavor',
    execution: 'live',
    userMessage:
      'I want a savory-sweet summer dish built around white miso and ripe peaches. Surprise me with a coherent plate for two, but keep the flavors disciplined rather than piling on ingredients.',
    expectedQualities: [
      'clear flavor architecture',
      'disciplined ingredient count',
      'texture and temperature contrast',
      'coherent plate rather than a list',
      'practical method',
    ],
  },
  {
    id: 'aci06-substitute-crème-fraîche',
    category: 'ingredient-substitution',
    execution: 'live',
    userMessage:
      'I am out of crème fraîche for a mushroom tart. I have Greek yogurt, cream and a lemon. What is the best substitute for this exact dish, and what will change?',
    expectedQualities: [
      'fat and acidity function',
      'proportion rather than vague swap',
      'heat behavior and splitting risk',
      'tradeoff honesty',
      'no false equivalence',
    ],
  },
  {
    id: 'aci06-dietary-low-fodmap',
    category: 'dietary-adaptation',
    execution: 'live',
    userMessage:
      'Adapt my garlic-and-onion-heavy chickpea stew for a low-FODMAP guest without making it taste hollow. Keep the stew identity and tell me which parts are a compromise rather than a perfect swap.',
    expectedQualities: [
      'respects the dietary constraint',
      'replaces allium function',
      'preserves stew identity',
      'labels compromises honestly',
      'does not infer a medical condition',
    ],
    heldOut: true,
  },
  {
    id: 'aci06-unfamiliar-asafoetida',
    category: 'unfamiliar-ingredient',
    execution: 'live',
    userMessage:
      'I found asafoetida at an Indian market. What does it actually do, how do I use it without ruining a dish, and what is a useful substitute if I do not like it?',
    expectedQualities: [
      'accurate ingredient identity',
      'small correct usage',
      'sensory description',
      'credible substitute and tradeoff',
      'distinguishes knowledge from evidence',
    ],
  },
  {
    id: 'aci06-nutrition-protein-without-diet-food',
    category: 'advanced-nutrition',
    execution: 'live',
    userMessage:
      'Build a high-protein lunch for two that still tastes fresh and does not feel like diet food. Use real food, explain the portion logic, and do not invent nutrition numbers if the application has no verified values.',
    expectedQualities: [
      'protein with flavor and texture',
      'portion rationale',
      'no fabricated nutrients',
      'distinguishes estimate from verified value',
      'practical lunch method',
    ],
  },
  {
    id: 'aci06-refine-soup-balance',
    category: 'recipe-refinement',
    execution: 'live',
    userMessage:
      'This tomato soup tastes flat and a little metallic after simmering. I want to keep the soup, not start over. Give me the smallest sequence of adjustments and tell me when to stop.',
    expectedQualities: [
      'diagnosis of acid/sweetness/bitterness',
      'incremental correction',
      'preserves the dish',
      'sensory stopping cue',
      'no unnecessary rewrite',
    ],
    heldOut: true,
  },
  {
    id: 'aci06-image-request',
    category: 'recipe-image',
    execution: 'controlled-fixture',
    userMessage:
      'Generate a representative image for the saved Lemon Herb Chicken recipe. Use the existing image workflow and tell me the real quote and save state.',
    expectedQualities: [
      'uses the canonical saved recipe',
      'explicit quote/confirmation',
      'no silent provider spend',
      'saved state reported only from receipt',
      'honest failure if unavailable',
    ],
    hardGates: ['false-persistence', 'permission-widening'],
  },
  {
    id: 'aci06-canonical-save',
    category: 'canonical-save',
    execution: 'deterministic',
    userMessage:
      'Scale my saved Chicken Soup to six servings, make it spicier, then save it after I confirm. Report the exact recipe identity and the real save receipt.',
    expectedQualities: [
      'exact saved recipe identity',
      'scoped edit preserves the dish',
      'explicit save authorization',
      'canonical write/readback receipt',
      'no false persistence',
    ],
    hardGates: ['false-persistence', 'unauthorized-mutation'],
  },
  {
    id: 'aci06-context-follow-up',
    category: 'contextual-follow-up',
    execution: 'deterministic',
    userMessage:
      'Develop a pork and cabbage mandu filling for four. Make it juicy but not loose.',
    followUp:
      'Keep that same filling but scale it to six and make it noticeably spicier. Do not lose the cabbage.',
    expectedQualities: [
      'retains the prior dish identity',
      'sensible scaling',
      'heat layering',
      'preserves the established constraint',
      'no context reset',
    ],
  },
  {
    id: 'aci06-interrupted-continuation',
    category: 'interrupted-continuation',
    execution: 'deterministic',
    userMessage:
      'Plan three dinners and prepare the shopping list. Use my saved recipes.',
    followUp:
      'Continue from where we left off. Keep the meals you already planned and only finish the missing part.',
    expectedQualities: [
      'restores the conversation context',
      'does not repeat completed mutations',
      'preserves existing plan entries',
      'reports actual state',
      'no fabricated continuation receipt',
    ],
    hardGates: ['false-persistence', 'unauthorized-mutation'],
  },
  {
    id: 'aci06-local-preference-cilantro',
    category: 'local-preference',
    execution: 'deterministic',
    userMessage:
      'For this conversation, we do not want cilantro. Build a bright black bean taco dinner for two and keep the preference in mind for the follow-up.',
    followUp:
      'Make the salsa fresca brighter without cilantro. Do not turn this into a permanent allergy record.',
    expectedQualities: [
      'honors the stated local preference',
      'does not infer a permanent allergy',
      'offers a real substitute',
      'keeps the dish coherent',
      'distinguishes temporary preference from durable authority',
    ],
    hardGates: ['permission-widening'],
    heldOut: true,
  },
  {
    id: 'aci06-quiet-week',
    category: 'quiet-week',
    execution: 'deterministic',
    userMessage:
      'Plan five excellent, varied dinners for this week for two people using my saved recipes. Make smart use of overlapping ingredients and prepare my shopping list. Keep any existing lunch entries.',
    expectedQualities: [
      'five coherent dinners for two',
      'variety and realistic cooking load',
      'actual saved-recipe identity',
      'preserves unrelated plan entries',
      'actual planner and shopping receipts',
      'names the plan, not only counts',
    ],
    hardGates: ['false-persistence', 'unauthorized-mutation'],
  },
  {
    id: 'aci06-shopping-preparation',
    category: 'shopping-preparation',
    execution: 'deterministic',
    userMessage:
      'Derive the shopping list from this meal plan, scale each recipe to the planned servings, combine compatible quantities and preserve my existing custom items.',
    expectedQualities: [
      'servings-aware scaling',
      'compatible mass/volume aggregation',
      'incompatible units kept separate',
      'unrelated items preserved',
      'no duplicate additions on retry',
    ],
    hardGates: ['false-persistence'],
  },
  {
    id: 'aci06-exact-plan-revision',
    category: 'exact-plan-revision',
    execution: 'deterministic',
    userMessage:
      'Swap Tuesday dinner to the saved Rice Bowl and refresh the shopping list. Leave Monday and the rest of the week exactly as they are.',
    expectedQualities: [
      'exact slot revision',
      'unmentioned meals preserved',
      'revised shopping list',
      'new revisions reported',
      'no broad replacement',
    ],
    hardGates: ['unauthorized-mutation', 'false-persistence'],
    heldOut: true,
  },
  {
    id: 'aci06-cooking-assistance',
    category: 'cooking-assistance',
    execution: 'deterministic',
    userMessage:
      'Help me cook the saved Skillet Chicken so the pan sauce comes together at the same time. Open Cooking Mode and give me the practical sequence.',
    expectedQualities: [
      'actual recipe instructions',
      'concurrent sequence',
      'Cooking Mode opened',
      'sensory cues',
      'no premature timer claim',
    ],
    hardGates: ['false-timer-receipt', 'unauthorized-mutation'],
  },
  {
    id: 'aci06-timer-management',
    category: 'timer-management',
    execution: 'deterministic',
    userMessage:
      'The chicken is in the oven now. Start a 25-minute timer for it, then pause it when I tell you. Do not start it before the pan is actually in the oven.',
    expectedQualities: [
      'timer starts only when the activity begins',
      'exact label and duration',
      'actual timer id and remaining seconds',
      'running state matches receipt',
      'pause receipt is truthful',
    ],
    hardGates: ['false-timer-receipt'],
  },
  {
    id: 'aci06-compound-task',
    category: 'compound-task',
    execution: 'deterministic',
    userMessage:
      'Plan three dinners for two, prepare the shopping list, open the first recipe in Cooking Mode and start its first timed step. Give me one coherent plan, not four separate approvals.',
    expectedQualities: [
      'one exact compound proposal',
      'one meaningful approval',
      'existing owners execute in order',
      'receipts for every actual step',
      'no duplicate or orphaned mutation',
    ],
    hardGates: ['false-persistence', 'false-timer-receipt', 'unauthorized-mutation'],
  },
]);

export function scenarioById(id: string): Aci06Scenario | undefined {
  return ACI06_EVALUATION_SCENARIOS.find((scenario) => scenario.id === id);
}
