/**
 * UI-04-F1 — Culinary Studio Measurement Preferences (shared domain rules).
 *
 * A stored preference applies only to NEWLY GENERATED recipes. Existing saved
 * recipes, imported recipes and already-approved working recipes are never
 * silently rewritten. Explicit measurement-system requests in the user's
 * message override the stored preference for that recipe.
 *
 * The provider-bound contracts carry this small enum and a bounded prompt block;
 * there is no second unit-conversion framework here.
 */

export type MeasurementPreference = 'us_customary' | 'metric' | 'none';
export type AppliedMeasurementPreference = Exclude<MeasurementPreference, 'none'>;

export interface MeasurementPreferenceChoice {
  readonly value: MeasurementPreference;
  readonly label: string;
  readonly description: string;
  readonly details: readonly string[];
}

export const MEASUREMENT_PREFERENCE_CHOICES: readonly MeasurementPreferenceChoice[] = Object.freeze([
  Object.freeze({
    value: 'us_customary',
    label: 'US Customary',
    description: 'Use practical US kitchen measurements for newly generated recipes.',
    details: Object.freeze([
      'Pounds and ounces',
      'Cups, teaspoons, tablespoons, fluid ounces',
      'Fahrenheit temperatures',
    ]),
  }),
  Object.freeze({
    value: 'metric',
    label: 'Metric',
    description: 'Use practical metric kitchen measurements for newly generated recipes.',
    details: Object.freeze([
      'Kilograms and grams',
      'Milliliters and liters',
      'Celsius temperatures',
    ]),
  }),
  Object.freeze({
    value: 'none',
    label: 'No preference',
    description: 'Measurements as authored or generated.',
    details: Object.freeze([
      'Measurements as authored or generated',
    ]),
  }),
]);

export function normalizeMeasurementPreference(raw: unknown): MeasurementPreference {
  return raw === 'us_customary' || raw === 'metric' || raw === 'none' ? raw : 'none';
}

export function isAppliedMeasurementPreference(value: unknown): value is AppliedMeasurementPreference {
  return value === 'us_customary' || value === 'metric';
}

export function measurementPreferenceLabel(value: MeasurementPreference): string {
  return MEASUREMENT_PREFERENCE_CHOICES.find((choice) => choice.value === value)?.label ?? 'No preference';
}

const METRIC_CONTEXT = /\b(?:use|using|with|in|prefer|prefers|want|need|give(?:\s+me)?|provide|show|write|express|list|convert(?:\s+it)?\s+(?:to|into)|switch(?:\s+it)?\s+(?:to|into)|make(?:\s+it)?\s+(?:in|with))\b[^.!?\n]{0,60}\b(?:metric|kilograms?|kg|grams?|milliliters?|millilitres?|ml|liters?|litres?|celsius|°\s*c|degrees?\s+c(?:elsius)?)\b|\bmetric\s+(?:measurements?|units?|system)\b|\b(?:measurements?|units?|system)\s+(?:in\s+)?metric\b|\b(?:degrees?\s+celsius|celsius|°\s*c)\b/i;
const US_CONTEXT = /\b(?:use|using|with|in|prefer|prefers|want|need|give(?:\s+me)?|provide|show|write|express|list|convert(?:\s+it)?\s+(?:to|into)|switch(?:\s+it)?\s+(?:to|into)|make(?:\s+it)?\s+(?:in|with))\b[^.!?\n]{0,60}\b(?:us customary|u\.?s\.? customary|imperial|cup|cups|teaspoons?|tablespoons?|tbsp|fluid ounces?|fl\.?\s*oz|pounds?|lbs?|ounces?|oz|fahrenheit|°\s*f|degrees?\s+f(?:ahrenheit)?)\b|\b(?:us customary|u\.?s\.? customary|imperial)\s+(?:measurements?|units?|system)\b|\b(?:measurements?|units?|system)\s+(?:in\s+)?(?:us customary|u\.?s\.? customary|imperial)\b|\b(?:degrees?\s+fahrenheit|fahrenheit|°\s*f)\b/i;
const METRIC_WORD = /\bmetric\b/i;
const US_WORD = /\b(?:us customary|u\.?s\.? customary|imperial)\b/i;

/**
 * Recognizes an explicit request for a measurement system in the owner's
 * message. Returns null for ordinary prompts (including incidental recipe unit
 * mentions without a system request) and for ambiguous requests naming both.
 */
export function parseExplicitMeasurementPreference(message: string): AppliedMeasurementPreference | null {
  const raw = String(message ?? '').replace(/\s+/g, ' ').trim();
  if (!raw) return null;
  const text = raw.replace(
    /\b(?:not|no|without|instead\s+of|rather\s+than)\s+(?:the\s+|any\s+)?(?:metric|us\s+customary|u\.?s\.?\s+customary|imperial|cups?|teaspoons?|tablespoons?|tbsp|fluid\s+ounces?|pounds?|lbs?|ounces?|oz|kilograms?|kg|grams?|milliliters?|millilitres?|ml|liters?|litres?|celsius|fahrenheit|°\s*[cf]|degrees?\s+[cf](?:elsius|ahrenheit)?)\b[^.!?;\n]{0,32}/gi,
    ' ',
  );
  const metric = METRIC_WORD.test(text) || METRIC_CONTEXT.test(text);
  const us = US_WORD.test(text) || US_CONTEXT.test(text);
  if (metric && !us) return 'metric';
  if (us && !metric) return 'us_customary';
  return null;
}

export interface GenerationMeasurementPreferenceInput {
  readonly stored: MeasurementPreference;
  readonly requestText: string;
  /** True when refining an already-existing draft/recipe; preserve its units unless explicitly requested otherwise. */
  readonly isRefinement: boolean;
}

/**
 * Effective measurement preference for one provider-bound generation request.
 * Explicit user requests win; stored preference applies to new recipes only;
 * refinements keep the existing units unless the user explicitly asks to change.
 */
export function resolveGenerationMeasurementPreference(
  input: GenerationMeasurementPreferenceInput,
): AppliedMeasurementPreference | null {
  const explicit = parseExplicitMeasurementPreference(input.requestText);
  if (explicit !== null) return explicit;
  if (input.isRefinement) return null;
  const stored = normalizeMeasurementPreference(input.stored);
  return isAppliedMeasurementPreference(stored) ? stored : null;
}

export function measurementPreferencePromptBlock(preference: AppliedMeasurementPreference): string {
  if (preference === 'metric') {
    return [
      'MEASUREMENT PREFERENCE — METRIC (trusted application preference):',
      '- Write ALL ingredient quantities, cooking instructions and temperature references in metric measurements: kilograms and grams for mass; milliliters and liters for volume; Celsius temperatures (for example 180°C).',
      '- Use practical culinary quantities and common units. Avoid false precision and unnecessary decimal places (for example, write 200 g rather than 198.45 g).',
      '- Keep natural count or common household measures when they are the practical way to buy or cook an ingredient (for example 2 eggs, 1 onion, 2 cloves garlic).',
      '- Never invent weight-to-volume or volume-to-weight conversions from guessed density. Convert a quantity only when the ingredient and standard culinary usage make the equivalent practical and accurate.',
      '- Apply this preference only to newly generated recipe content. Never convert or rewrite an existing Vault recipe, imported recipe, already-approved working recipe or existing unsaved working draft unless the user explicitly requests a conversion for that recipe; follow any explicit system request instead.',
    ].join('\n');
  }
  return [
    'MEASUREMENT PREFERENCE — US CUSTOMARY (trusted application preference):',
    '- Write ALL ingredient quantities, cooking instructions and temperature references in US customary measurements: pounds and ounces for mass; cups, teaspoons, tablespoons and fluid ounces for volume; Fahrenheit temperatures (for example 350°F).',
    '- Use practical culinary quantities and common units. Avoid false precision and unnecessary decimal places.',
    '- Keep natural count or common household measures when they are the practical way to buy or cook an ingredient (for example 2 eggs, 1 onion, 2 cloves garlic).',
    '- Never invent weight-to-volume or volume-to-weight conversions from guessed density. Convert a quantity only when the ingredient and standard culinary usage make the equivalent practical and accurate.',
    '- Apply this preference only to newly generated recipe content. Never convert or rewrite an existing Vault recipe, imported recipe, already-approved working recipe or existing unsaved working draft unless the user explicitly requests a conversion for that recipe; follow any explicit system request instead.',
  ].join('\n');
}
