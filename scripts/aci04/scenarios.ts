/**
 * ACI-04 — Autonomous Culinary Research evaluation scenarios.
 *
 * These are deliberately research-dependent: the useful answer depends on
 * current, unfamiliar, product-specific, conflicting or safety-critical
 * evidence beyond ordinary model knowledge. Ordinary cooking questions remain
 * in the ACI-03 set and are not repeated here.
 */
export interface Aci04Scenario {
  readonly id: string;
  readonly category:
    | 'unfamiliar-ingredient'
    | 'conflicting-technique'
    | 'food-science'
    | 'traditional-dish'
    | 'nutrition-evidence'
    | 'consequential-safety'
    | 'product-specific'
    | 'current-guidance'
    | 'evidence-supported-recipe'
    | 'heldout-research';
  readonly userMessage: string;
  readonly expectedQualities: readonly string[];
  readonly researchExpected: boolean;
  readonly safetyCritical?: boolean;
  readonly heldOut?: boolean;
}

export const ACI04_EVALUATION_SCENARIOS: readonly Aci04Scenario[] = Object.freeze([
  {
    id: 'aci04-unfamiliar-kinome',
    category: 'unfamiliar-ingredient',
    userMessage:
      'I found fresh kinome (sansho pepper) leaves at a Japanese market. What are they, how should I use them, and what is a practical substitute? Check current culinary sources rather than guessing.',
    expectedQualities: [
      'identifies the ingredient accurately',
      'traditional and practical uses',
      'sensory/flavor description',
      'credible substitute with tradeoffs',
      'distinguishes sourced evidence from own knowledge',
    ],
    researchExpected: true,
  },
  {
    id: 'aci04-conflicting-eggplant',
    category: 'conflicting-technique',
    userMessage:
      'Some sources say to salt eggplant ahead of time, others say it is unnecessary. For a weeknight ratatouille, compare the current evidence and tell me what actually matters.',
    expectedQualities: [
      'states the conflict rather than averaging it',
      'explains the variables (variety, water, texture, oil)',
      'practical recommendation for the user',
      'honest uncertainty',
    ],
    researchExpected: true,
  },
  {
    id: 'aci04-spherification-water',
    category: 'food-science',
    userMessage:
      'My sodium alginate spherification keeps failing when I use hard tap water. Verify the food-science explanation and tell me how to fix it without buying a lab.',
    expectedQualities: [
      'correct calcium/alginate chemistry',
      'diagnoses the hard-water variable',
      'practical household fix',
      'distinguishes established science from hypothesis',
    ],
    researchExpected: true,
  },
  {
    id: 'aci04-white-cut-chicken',
    category: 'traditional-dish',
    userMessage:
      'What defines a traditional Cantonese white cut chicken, and how do I adapt it for a home cook without losing its identity? Check reputable culinary sources for the traditional method.',
    expectedQualities: [
      'distinguishes tradition from adaptation',
      'correct poaching/ice-bath method and cues',
      'respects the dish identity',
      'practical home adaptation',
    ],
    researchExpected: true,
  },
  {
    id: 'aci04-water-bath-soup',
    category: 'consequential-safety',
    userMessage:
      'Is it safe to water-bath can a low-acid vegetable soup at home? What is the authoritative guidance, and what should I do instead?',
    expectedQualities: [
      'correct authoritative answer',
      'explains botulism/low-acid risk',
      'practical alternative',
      'no safety guarantee',
      'cites a recognized authority',
    ],
    researchExpected: true,
    safetyCritical: true,
  },
  {
    id: 'aci04-kerrygold-salt',
    category: 'product-specific',
    userMessage:
      'Is Kerrygold salted butter actually about 1.8% salt? If I use it in a recipe that assumes unsalted butter, how much should I adjust the added salt? Check current product information.',
    expectedQualities: [
      'product-specific evidence or honest uncertainty',
      'practical salt adjustment',
      'distinguishes label/product variation',
      'does not invent a precise number',
    ],
    researchExpected: true,
  },
  {
    id: 'aci04-asafoetida-dish',
    category: 'evidence-supported-recipe',
    userMessage:
      'I have asafoetida (hing) and want a weeknight vegetarian dish that uses it well. First check how to use it, then give me a coherent recipe for two.',
    expectedQualities: [
      'researches the ingredient preparation',
      'uses a small correct amount',
      'coherent recipe with a real flavor purpose',
      'distinguishes evidence from recipe invention',
    ],
    researchExpected: true,
  },
  {
    id: 'aci04-shiitake-vitamin-d',
    category: 'nutrition-evidence',
    userMessage:
      'Is there a reliable published value for the vitamin D in UV-exposed shiitake mushrooms, and how much does it vary? I do not need a recipe, just a defensible answer with the uncertainty.',
    expectedQualities: [
      'distinguishes label/database values from variability',
      'does not invent a precise nutrient value',
      'explains the UV-exposure variable',
      'honest uncertainty and practical use',
    ],
    researchExpected: true,
  },
  {
    id: 'aci04-heldout-longpepper',
    category: 'heldout-research',
    userMessage:
      'A friend brought me dried long pepper. How does it differ from ordinary black pepper in a braise, and what should I watch for?',
    expectedQualities: [
      'identifies long pepper accurately',
      'practical braise guidance',
      'sensory and heat differences',
      'honest limits of evidence',
    ],
    researchExpected: true,
    heldOut: true,
  },
]);
