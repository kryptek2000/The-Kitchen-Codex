/**
 * NUT-INTEL-01 — product acceptance corpus.
 *
 * These are ordinary recipe-language probes that exercise the authorized
 * intelligence mission: preparation descriptors, household/count measures,
 * alternatives, raw/cooked state, containers, brands, qualitative amounts and
 * genuinely insufficient information.
 *
 * No expected FDC id or nutrient value is invented here. It is a measurement
 * corpus; identity correctness is taken only from checked-in identity fixtures.
 */

import type { Ai6aCorpusLine } from './advancedNutritionAi6aIntelligenceCorpus';

export interface NutIntelProductLine extends Ai6aCorpusLine {
  readonly productFocus: string;
}

const line = (
  text: string,
  productFocus: string,
  families: Ai6aCorpusLine['families'],
): NutIntelProductLine => ({
  line: text,
  source: 'supplemental',
  focus: productFocus,
  families,
  identity: undefined,
  productFocus,
});

export const NUT_INTEL_PRODUCT_CORPUS: ReadonlyArray<NutIntelProductLine> = Object.freeze([
  line('1 cup sliced strawberries', 'volume_preparation', ['explicit_volume', 'produce', 'preparation_wording']),
  line('1/2 cup toasted pecans', 'volume_preparation', ['explicit_volume', 'produce', 'preparation_wording']),
  line('1/4 cup honey (or brown sugar)', 'alternatives', ['explicit_volume', 'sauces_condiments', 'alternatives']),
  line('1 medium onion', 'count_size', ['count', 'produce', 'preparation_wording']),
  line('2 cloves garlic', 'count', ['count', 'count_noun_specific', 'produce']),
  line('2 tablespoons melted butter', 'volume_state', ['explicit_volume', 'cheeses_dairy', 'preparation_wording']),
  line('1 cup cooked rice', 'cooked_state', ['explicit_volume', 'grains_pasta', 'raw_vs_cooked']),
  line('1 cup raw rice', 'raw_state', ['explicit_volume', 'grains_pasta', 'raw_vs_cooked']),
  line('1 can (400 g) drained black beans', 'container_known_mass', ['secondary_parenthetical_mass', 'container_package', 'canned_drained_packed']),
  line('1 can drained black beans', 'container_unknown_mass', ['explicit_volume', 'container_package', 'canned_drained_packed']),
  line('Salt to taste', 'qualitative_amounts', ['qualitative_amounts', 'spices_seasonings']),
  line('Optional garnish', 'qualitative_amounts', ['qualitative_amounts']),
  line('1 tbsp Mrs. Dash', 'branded_no_match', ['branded_commercial', 'spices_seasonings']),
  line('1 handful fresh spinach', 'insufficient_household', ['produce', 'qualitative_amounts']),
  line('1 cup loosely packed fresh basil', 'estimated_household_volume', ['explicit_volume', 'produce', 'preparation_wording']),
]);
