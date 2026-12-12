/**
 * The Kitchen Codex — authored purchased mass versus selected edible fraction.
 *
 * A USDA description can name an EDIBLE COMPONENT (`meat and skin`, `meat
 * only`, `peeled`, `pitted`, `shelled`, ...) while the authored line declares a
 * purchased/whole mass with refuse (`2 lb chicken wings, tips removed`). Using
 * the purchased grams directly as edible mass silently inflates the nutrition.
 *
 * This module is a closed, semantic EVIDENCE check, not a food-name blacklist:
 *   - the RECORD must explicitly name an edible fraction;
 *   - the AUTHORED line must explicitly describe a whole/purchased form or a
 *     refuse-removal preparation;
 *   - an authored edible-form declaration (`boneless`, `peeled`, `meat`,
 *     `bones removed`, ...) resolves the basis and is never rejected.
 *
 * It never supplies a yield, never changes the authored line, and never invents
 * a percentage. The caller must either obtain a justified edible-yield
 * assumption or leave the line unresolved.
 */

export const EDIBLE_BASIS_ISSUE_CODE = 'edible_basis_required' as const;

export interface EdibleBasisMismatch {
  readonly required: boolean;
  readonly message: string | null;
  readonly recordIndicators: ReadonlyArray<string>;
  readonly authoredIndicators: ReadonlyArray<string>;
  readonly wholeFormCues: ReadonlyArray<string>;
}

interface IndicatorRule {
  readonly id: string;
  readonly record: RegExp;
  readonly authored: ReadonlyArray<RegExp>;
  readonly label: string;
}

const INDICATORS: ReadonlyArray<IndicatorRule> = Object.freeze([
  {
    id: 'meat_and_skin',
    record: /\bmeat\s+and\s+skin\b/i,
    authored: [/\bmeat\b/i, /\bbones?\s+removed\b/i, /\bskin\s+removed\b/i],
    label: 'meat and skin',
  },
  {
    id: 'meat_only',
    record: /\bmeat\s+only\b/i,
    authored: [/\bmeat\b/i, /\bbones?\s+removed\b/i, /\bskin\s+removed\b/i],
    label: 'meat only',
  },
  {
    id: 'peeled',
    record: /\bpeeled\b/i,
    authored: [/\bpeeled\b/i, /\bpeels?\s+removed\b/i],
    label: 'peeled',
  },
  {
    id: 'pitted',
    record: /\bpitted\b/i,
    authored: [/\bpitted\b/i, /\bpits?\s+removed\b/i],
    label: 'pitted',
  },
  {
    id: 'shelled',
    record: /\bshelled\b/i,
    authored: [/\bshelled\b/i, /\bshells?\s+removed\b/i],
    label: 'shelled',
  },
  {
    id: 'podded',
    record: /\bpodded\b/i,
    authored: [/\bpodded\b/i, /\bpods?\s+removed\b/i],
    label: 'podded',
  },
  {
    id: 'seedless',
    record: /\bseedless\b/i,
    authored: [/\bseedless\b/i, /\bseeds?\s+removed\b/i],
    label: 'seedless',
  },
]);

interface WholeFormRule {
  readonly id: string;
  readonly pattern: RegExp;
  readonly label: string;
}

const WHOLE_FORM_CUES: ReadonlyArray<WholeFormRule> = Object.freeze([
  { id: 'whole', pattern: /\bwhole\b/i, label: 'whole form' },
  { id: 'bone_in', pattern: /\bbone[- ]?in\b|\bwith\s+bones?\b/i, label: 'bone-in' },
  { id: 'skin_on', pattern: /\bskin[- ]?on\b|\bwith\s+skin\b/i, label: 'skin-on' },
  { id: 'shell_on', pattern: /\bshell[- ]?on\b|\bwith\s+shells?\b/i, label: 'shell-on' },
  { id: 'unpeeled', pattern: /\bunpeeled\b/i, label: 'unpeeled' },
  { id: 'unpitted', pattern: /\bunpitted\b/i, label: 'unpitted' },
  { id: 'unshelled', pattern: /\bunshelled\b/i, label: 'unshelled' },
  {
    id: 'refuse_removed',
    pattern: /\b(?:tips?|bones?|skin|shells?|peels?|pits?|seeds?|core|stems?|giblets?|necks?|tails?|fins?|scales?|heads?|feet)\s+(?:removed|trimmed|discarded|cut\s+off)\b/i,
    label: 'refuse removed',
  },
]);

const NO_MISMATCH: EdibleBasisMismatch = Object.freeze({
  required: false,
  message: null,
  recordIndicators: Object.freeze([]),
  authoredIndicators: Object.freeze([]),
  wholeFormCues: Object.freeze([]),
});

/**
 * Returns a mismatch only when BOTH sides supply explicit evidence:
 * the record is an edible fraction and the authored line is a whole/purchased
 * form (or removes a different refuse). An authored declaration of the same
 * edible form is compatible.
 */
export function detectEdibleBasisMismatch(
  authoredText: string,
  recordDescription: string,
): EdibleBasisMismatch {
  const recordIndicators = INDICATORS.filter((rule) => rule.record.test(recordDescription));
  if (recordIndicators.length === 0) return NO_MISMATCH;

  const authoredIndicators = INDICATORS.filter((rule) =>
    recordIndicators.some((recordRule) => recordRule.id === rule.id) &&
    rule.authored.some((pattern) => pattern.test(authoredText))
  );
  if (authoredIndicators.length > 0) return NO_MISMATCH;

  const wholeFormCues = WHOLE_FORM_CUES.filter((rule) => rule.pattern.test(authoredText));
  // `meat and skin` explicitly names a component mixture of a whole part, so it
  // is sufficient evidence by itself. Other edible-fraction descriptions need
  // an authored whole/refuse cue so ordinary direct-mass cuts stay untouched.
  const componentMixture = recordIndicators.some((rule) => rule.id === 'meat_and_skin');
  if (!componentMixture && wholeFormCues.length === 0) return NO_MISMATCH;

  const recordLabels = recordIndicators.map((rule) => rule.label);
  const cueLabels = wholeFormCues.map((rule) => rule.label);
  return Object.freeze({
    required: true,
    message:
      `The selected USDA record is an edible fraction (${recordLabels.join(', ')}) while the authored ` +
      `quantity is a purchased/whole form${cueLabels.length > 0 ? ` (${cueLabels.join(', ')})` : ''}. ` +
      `Supply a justified edible yield or choose a compatible whole-form source before this line can ` +
      `contribute edible nutrition.`,
    recordIndicators: Object.freeze(recordLabels),
    authoredIndicators: Object.freeze([]),
    wholeFormCues: Object.freeze(cueLabels),
  });
}
