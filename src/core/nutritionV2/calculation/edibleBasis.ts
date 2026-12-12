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
  /** Exact included/excluded component conflict, when that is the reason. */
  readonly componentConflict: string | null;
  /**
   * A record component that the authored line explicitly EXCLUDES. A yield may
   * discard material present in the purchased ingredient, but it must never
   * introduce this component. Present only for that non-resolvable direction.
   */
  readonly compositionConflict: string | null;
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

type ComponentFact = 'included' | 'excluded' | 'unknown';

const BONE_EXCLUDED = /\bboneless\b|\bbones?\s+(?:removed|trimmed|discarded|cut\s+off)\b/i;
const BONE_INCLUDED = /\bbone[- ]?in\b|\bwith\s+bones?\b|\bbones?\s+in\b/i;
const SKIN_EXCLUDED = /\bskinless\b|\bskin\s+(?:removed|trimmed|discarded|cut\s+off)\b/i;
const SKIN_INCLUDED = /\bskin[- ]?on\b|\bwith\s+skin\b|\bskin\s+on\b/i;

function authoredComponent(text: string, included: RegExp, excluded: RegExp): ComponentFact {
  const saysIncluded = included.test(text);
  const saysExcluded = excluded.test(text);
  if (saysIncluded && saysExcluded) return 'unknown';
  if (saysExcluded) return 'excluded';
  if (saysIncluded) return 'included';
  return 'unknown';
}

interface MeatComponentEvaluation {
  readonly status: 'compatible' | 'incompatible' | 'unknown';
  readonly conflict: string | null;
  /** Non-null only when the record INCLUDES a component the author excludes. */
  readonly compositionConflict: string | null;
}

/**
 * Evaluates the authored bone/skin basis against the record's included
 * components. `recordHasSkin` is true for `meat and skin`, false for
 * `meat only`; both records exclude bone.
 */
function evaluateMeatComponents(text: string, recordHasSkin: boolean): MeatComponentEvaluation {
  const bone = authoredComponent(text, BONE_INCLUDED, BONE_EXCLUDED);
  const skin = authoredComponent(text, SKIN_INCLUDED, SKIN_EXCLUDED);
  if (bone === 'included') {
    // The purchased mass includes bone; an edible yield may discard it.
    return {
      status: 'incompatible',
      conflict: 'the record excludes bone but the authored line is bone-in',
      compositionConflict: null,
    };
  }
  if (recordHasSkin && skin === 'excluded') {
    // The record contains skin; a yield cannot add a component the author
    // explicitly excluded.
    return {
      status: 'incompatible',
      conflict: 'the record includes skin but the authored line is skinless',
      compositionConflict: 'the record includes skin but the authored line is skinless',
    };
  }
  if (!recordHasSkin && skin === 'included') {
    // The purchased mass includes skin; an edible yield may discard it.
    return {
      status: 'incompatible',
      conflict: 'the record excludes skin but the authored line is skin-on',
      compositionConflict: null,
    };
  }
  if (recordHasSkin) {
    // The record contains no bone. An explicit boneless authored mass is the
    // compatible edible meat-and-skin basis; skin-on (or unstated skin) agrees.
    return bone === 'excluded'
      ? { status: 'compatible', conflict: null, compositionConflict: null }
      : { status: 'unknown', conflict: null, compositionConflict: null };
  }
  // meat-only record: any explicit bone or skin exclusion is compatible.
  return bone === 'excluded' || skin === 'excluded'
    ? { status: 'compatible', conflict: null, compositionConflict: null }
    : { status: 'unknown', conflict: null, compositionConflict: null };
}

const NO_MISMATCH: EdibleBasisMismatch = Object.freeze({
  required: false,
  message: null,
  recordIndicators: Object.freeze([]),
  authoredIndicators: Object.freeze([]),
  wholeFormCues: Object.freeze([]),
  componentConflict: null,
  compositionConflict: null,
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

  const recordHasMeatAndSkin = recordIndicators.some((rule) => rule.id === 'meat_and_skin');
  const recordHasMeatOnly = recordIndicators.some((rule) => rule.id === 'meat_only');
  const component = recordHasMeatAndSkin || recordHasMeatOnly
    ? evaluateMeatComponents(authoredText, recordHasMeatAndSkin)
    : null;
  if (component?.status === 'compatible') return NO_MISMATCH;
  if (component?.status === 'incompatible') {
    const recordLabels = recordIndicators.map((rule) => rule.label);
    return Object.freeze({
      required: true,
      message:
        `The selected USDA record (${recordLabels.join(', ')}) has an incompatible included component: ` +
        `${component.conflict}. Choose a compatible source or supply a justified edible yield before this ` +
        `line can contribute edible nutrition.`,
      recordIndicators: Object.freeze(recordLabels),
      authoredIndicators: Object.freeze([]),
      wholeFormCues: Object.freeze([]),
      componentConflict: component.conflict,
      compositionConflict: component.compositionConflict,
    });
  }

  const authoredIndicators = INDICATORS.filter((rule) =>
    recordIndicators.some((recordRule) => recordRule.id === rule.id) &&
    rule.authored.some((pattern) => pattern.test(authoredText))
  );
  if (authoredIndicators.length > 0) return NO_MISMATCH;

  const wholeFormCues = WHOLE_FORM_CUES.filter((rule) => rule.pattern.test(authoredText));
  // `meat and skin` explicitly names a component mixture of a whole part, so it
  // is sufficient evidence by itself. Other edible-fraction descriptions need
  // an authored whole/refuse cue so ordinary direct-mass cuts stay untouched.
  const componentMixture = recordHasMeatAndSkin;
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
    componentConflict: null,
    compositionConflict: null,
  });
}
