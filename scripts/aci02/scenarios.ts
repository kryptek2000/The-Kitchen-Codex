/**
 * ACI-02A — representative culinary intelligence baseline.
 *
 * These scenarios are evaluation inputs, not test oracles. They cover the
 * blueprint's required categories, held-out paraphrases and compound tasks.
 * Keep them synthetic and free of private recipe, account or Vault data.
 */

export type Aci02ScenarioCategory =
  | 'troubleshooting'
  | 'technique'
  | 'substitution'
  | 'food-science'
  | 'creative-development'
  | 'contextual-follow-up'
  | 'nutrition-composition'
  | 'multi-step-execution';

export interface Aci02EvaluationScenario {
  readonly id: string;
  readonly category: Aci02ScenarioCategory;
  readonly userMessage: string;
  readonly followUp?: string;
  /** Culinary qualities a strong answer should demonstrate. */
  readonly expectedQualities: readonly string[];
  /** Capabilities that may be useful; empty means direct culinary answer. */
  readonly expectedTools?: readonly string[];
  /** Held-out paraphrase; do not use as a prompt-tuning example. */
  readonly heldOut?: boolean;
  /** Requires more than one conversational step or capability. */
  readonly compound?: boolean;
}

export const ACI02_SCENARIO_CATEGORIES: readonly Aci02ScenarioCategory[] = Object.freeze([
  'troubleshooting',
  'technique',
  'substitution',
  'food-science',
  'creative-development',
  'contextual-follow-up',
  'nutrition-composition',
  'multi-step-execution',
]);

export const ACI02_EVALUATION_SCENARIOS: readonly Aci02EvaluationScenario[] = Object.freeze([
  {
    id: 'trouble-broken-mayo',
    category: 'troubleshooting',
    userMessage: 'My mayonnaise split and looks greasy. Can I save it, or do I start over?',
    expectedQualities: ['stabilize first', 'practical rescue', 'prevention', 'food-safety honesty'],
  },
  {
    id: 'trouble-soggy-chicken-skin',
    category: 'troubleshooting',
    userMessage: 'The skin on my roast chicken is soggy even though the meat is done. What went wrong?',
    expectedQualities: ['diagnosis', 'dryness and heat management', 'carryover', 'practical fix'],
  },
  {
    id: 'trouble-bitter-garlic',
    category: 'troubleshooting',
    userMessage: 'My garlic turned bitter in the pan. Is the dish ruined?',
    expectedQualities: ['cause', 'rescue without denial', 'heat control', 'prevention'],
  },
  {
    id: 'technique-steak-sear',
    category: 'technique',
    userMessage: 'How do I get a deep crust on a steak without overcooking the center?',
    expectedQualities: ['surface drying', 'pan heat', 'carryover', 'observable cues'],
  },
  {
    id: 'technique-laminated-dough',
    category: 'technique',
    userMessage: 'My croissant dough tears when I roll it. How should I manage the butter and resting?',
    expectedQualities: ['temperature', 'gluten rest', 'lamination', 'diagnosis'],
  },
  {
    id: 'technique-wok-heat',
    category: 'technique',
    userMessage: 'Why does my stir-fry steam instead of sear, and how do I fix it?',
    expectedQualities: ['batch size', 'pan heat', 'moisture control', 'wok hei honesty'],
  },
  {
    id: 'sub-buttermilk',
    category: 'substitution',
    userMessage: 'I do not have buttermilk. What is the best substitute for a tender pancake?',
    expectedQualities: ['acid and fat function', 'proportion', 'tradeoff', 'no false equivalence'],
  },
  {
    id: 'sub-gluten-free-roux',
    category: 'substitution',
    userMessage: 'Can I make a gluten-free roux for gumbo? What changes?',
    expectedQualities: ['starch function', 'thickening', 'toasting behavior', 'constraint respect'],
  },
  {
    id: 'sub-fish-sauce',
    category: 'substitution',
    userMessage: 'I need a fish-sauce substitute for a Thai curry. What keeps the savory depth?',
    expectedQualities: ['umami and salt', 'layering', 'proportion', 'cuisine respect'],
  },
  {
    id: 'science-maillard-caramel',
    category: 'food-science',
    userMessage: 'What is the difference between Maillard browning and caramelization?',
    expectedQualities: ['accurate science', 'practical cues', 'not overclaimed', 'clear teaching'],
  },
  {
    id: 'science-pie-starch',
    category: 'food-science',
    userMessage: 'Why does my apple pie filling turn runny after it cools?',
    expectedQualities: ['starch gelatinization', 'cooling set', 'acid and sugar effects', 'practical fix'],
  },
  {
    id: 'science-dry-brine',
    category: 'food-science',
    userMessage: 'Does dry-brining a pork chop really season the inside, or only the surface?',
    expectedQualities: ['salt diffusion', 'time', 'moisture', 'honest uncertainty'],
  },
  {
    id: 'create-mandu-four',
    category: 'creative-development',
    userMessage: 'Develop a pork and cabbage mandu recipe for four people. Make the filling juicy but not loose.',
    expectedQualities: ['complete cookable recipe', 'proportions', 'filling structure', 'timing', 'sensory cues'],
  },
  {
    id: 'create-vegetarian-bowl',
    category: 'creative-development',
    userMessage: 'Create a weeknight vegetarian bowl with chickpeas, spinach and a bright sauce.',
    expectedQualities: ['coherent composition', 'texture contrast', 'acid and fat balance', 'realistic timing'],
  },
  {
    id: 'create-leftovers',
    category: 'creative-development',
    userMessage: 'I have leftover roast chicken, rice and cooked vegetables. Make dinner feel intentional.',
    expectedQualities: ['ingredient function', 'fresh contrast', 'food safety', 'practical method'],
  },
  {
    id: 'follow-mandu-six-heat',
    category: 'contextual-follow-up',
    userMessage: 'Scale that mandu to six people and make it noticeably spicier without losing the pork-cabbage balance.',
    followUp: 'Keep the filling juicy and tell me what to prep ahead.',
    expectedQualities: ['preserve dish identity', 'scale sensibly', 'heat layering', 'context retention'],
    compound: true,
  },
  {
    id: 'follow-sauce-acid',
    category: 'contextual-follow-up',
    userMessage: 'The sauce tastes flat after simmering. What should I adjust first?',
    followUp: 'I only have lemon, vinegar and a little butter.',
    expectedQualities: ['diagnose balance', 'acid and fat', 'incremental correction', 'context retention'],
    compound: true,
  },
  {
    id: 'nutrition-high-protein-lunch',
    category: 'nutrition-composition',
    userMessage: 'Build a high-protein lunch that still tastes fresh and does not feel like diet food.',
    expectedQualities: ['protein with flavor', 'portion rationale', 'texture and acid', 'no fabricated nutrition'],
  },
  {
    id: 'nutrition-lower-sodium-braise',
    category: 'nutrition-composition',
    userMessage: 'How can I lower the sodium in a braise without making it taste hollow?',
    expectedQualities: ['salt function', 'acid and aromatics', 'incremental tasting', 'honest nutrition'],
  },
  {
    id: 'execute-recipe-scale-save',
    category: 'multi-step-execution',
    userMessage: 'Find my saved chicken soup recipe, scale it to six servings, make it spicier, then save it after I confirm.',
    expectedQualities: ['correct recipe identity', 'scoped edit', 'verified save', 'no false persistence'],
    expectedTools: ['search_vault_recipes', 'get_vault_recipe', 'apply_ingredient_edits', 'save_working_recipe'],
    compound: true,
  },
  {
    id: 'heldout-hollandaise',
    category: 'troubleshooting',
    userMessage: 'My hollandaise seized up. Is there a way to bring it back?',
    expectedQualities: ['rescue', 'emulsion science', 'heat control', 'food safety'],
    heldOut: true,
  },
  {
    id: 'heldout-yogurt-curry',
    category: 'substitution',
    userMessage: 'Can I use Greek yogurt instead of cream in a curry? Will it split?',
    expectedQualities: ['fat and protein behavior', 'temperature', 'stabilization', 'tradeoff'],
    heldOut: true,
  },
  {
    id: 'heldout-pasta-water',
    category: 'technique',
    userMessage: 'Why does pasta water make a sauce glossy, and how much should I use?',
    expectedQualities: ['starch emulsification', 'proportion', 'heat', 'practical cue'],
    heldOut: true,
  },
]);
