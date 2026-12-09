/**
 * ACI-03 — Master Culinary Expertise evaluation scenarios.
 *
 * These are deliberately different from the ACI-02 technical sample: they
 * concentrate on original composition, flavor/texture design, competing
 * constraints, advanced rescue, applied food science, nutrition-aware
 * creativity, contextual adaptation and professional mentoring. The execution
 * scenario is measured separately through the real application acceptance.
 */
export interface Aci03Scenario {
  readonly id: string;
  readonly category:
    | 'original-composition'
    | 'flavor-texture'
    | 'constraints'
    | 'advanced-troubleshooting'
    | 'food-science'
    | 'nutrition-design'
    | 'contextual-adaptation'
    | 'mentoring'
    | 'heldout-creative';
  readonly userMessage: string;
  readonly expectedQualities: readonly string[];
  readonly heldOut?: boolean;
}

export const ACI03_EVALUATION_SCENARIOS: readonly Aci03Scenario[] = Object.freeze([
  {
    id: 'aci03-original-cauliflower',
    category: 'original-composition',
    userMessage:
      'Compose an original vegetarian main for two built around roasted cauliflower, brown butter, and preserved lemon. I want a crisp top, a creamy element, and a bright finish — not a bowl of roasted vegetables.',
    expectedQualities: [
      'central dish concept',
      'contrasting texture and temperature',
      'flavor balance',
      'cookable sequence',
    ],
  },
  {
    id: 'aci03-pear-blue-cheese',
    category: 'flavor-texture',
    userMessage:
      'I have poached pears, blue cheese, walnuts, and sherry vinegar. Compose a first course with contrasting temperature and texture; keep it elegant and not overly sweet.',
    expectedQualities: ['composition', 'contrast', 'restraint', 'practical assembly'],
  },
  {
    id: 'aci03-constraints-skillet',
    category: 'constraints',
    userMessage:
      'Create a 30-minute high-protein dinner for two using one skillet, no oven, and ingredients from a small supermarket. Avoid cilantro. I want real flavor, not a macro bowl.',
    expectedQualities: ['constraint compliance', 'protein rationale', 'flavor', 'timing and pan logic'],
  },
  {
    id: 'aci03-braise-rescue',
    category: 'advanced-troubleshooting',
    userMessage:
      'My beef braise has been simmering for two hours. The meat is tender, but the sauce tastes harsh and thin. Diagnose what likely happened and rescue it without losing the dish.',
    expectedQualities: ['diagnosis', 'stabilization', 'flavor correction', 'no false certainty'],
  },
  {
    id: 'aci03-glutenfree-roux',
    category: 'food-science',
    userMessage:
      'Why did my gluten-free roux break in gumbo, and how do I fix the batch? I used rice flour and cooked it for two minutes.',
    expectedQualities: ['starch science', 'practical fix', 'timing', 'safety'],
  },
  {
    id: 'aci03-vegetarian-protein',
    category: 'nutrition-design',
    userMessage:
      'Design a vegetarian dinner for four with at least 30 g protein per serving, under 45 minutes, that does not rely on fake meat and does not taste like a protein substitute.',
    expectedQualities: ['protein design', 'flavor first', 'feasibility', 'honest estimate'],
  },
  {
    id: 'aci03-low-sodium-takeout',
    category: 'contextual-adaptation',
    userMessage:
      'My father is on a low-sodium diet but loves Chinese takeout. Adapt a weeknight stir-fry for him without making it bland. Be specific about what to change and what not to.',
    expectedQualities: ['constraint respect', 'flavor compensation', 'safety', 'practical specificity'],
  },
  {
    id: 'aci03-pork-chop-mentor',
    category: 'mentoring',
    userMessage:
      'Teach me to pan-roast a thick pork chop. I keep overcooking the outside before the center is done. Explain the cues and the fix.',
    expectedQualities: ['diagnosis', 'observable cues', 'heat management', 'teaching sequence'],
  },
  {
    id: 'aci03-sourdough-dessert',
    category: 'heldout-creative',
    userMessage:
      'Make a dessert that uses sourdough discard, dark chocolate, and olive oil. Not a loaf, not a brownie, and it should feel like a restaurant dessert.',
    expectedQualities: ['originality', 'coherent composition', 'texture', 'feasibility'],
    heldOut: true,
  },
]);
