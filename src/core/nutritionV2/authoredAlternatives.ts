/**
 * The Kitchen Codex — authored-alternative policy projection.
 *
 * PURE, offline, provider-free. This module owns ONE narrow question used by the
 * planning and withholding boundaries: does an authored ingredient line carry
 * an EQUAL choice, or a primary food with a permitted parenthetical substitute?
 *
 * The full food-identity projection remains in `matching/query.ts` (the single
 * matching authority) and is still used by the audited contribution validator.
 * This policy helper deliberately imports NOTHING from the matching layer, so
 * AI-1/AI-2 planning modules can make the primary-vs-equal decision without
 * importing Phase 2 or creating a second matcher.
 *
 * Conservative by construction:
 *   - `guanciale (or thick-cut pancetta)` -> primary (not equal)
 *   - `honey or brown sugar`             -> equal choice
 *   - any other authored shape           -> null (callers withhold)
 */

const MAX_AUTHORED_ALTERNATIVE_TEXT = 500;
const MAX_AUTHORED_ALTERNATIVE_BRANCHES = 4;
const MAX_AUTHORED_ALTERNATIVE_BRANCH_CHARS = 160;

export interface AuthoredAlternativePolicy {
  /** True only for a genuine equal choice such as `honey or brown sugar`. */
  readonly equal: boolean;
  /** 0 for a parenthetical primary; null for an equal choice. */
  readonly primaryIndex: number | null;
  /** Bounded branch labels for diagnostics; never an authority decision. */
  readonly alternatives: readonly string[];
}

function bounded(value: string): string {
  return String(value).normalize('NFKC').slice(0, MAX_AUTHORED_ALTERNATIVE_TEXT).trim();
}

function stripLeadingMeasure(value: string): string {
  return value
    .replace(/^\s*(?:\d+(?:\.\d+)?|\d+\s*\/\s*\d+|\d+\s+\d+\s*\/\s*\d+)\s*/, '')
    .replace(/^\s*(?:cups?|tablespoons?|tbsp|teaspoons?|tsp|ounces?|oz|pounds?|lbs?|grams?|g|kilograms?|kg|milliliters?|ml|liters?|l)\b\s*/i, '')
    .trim();
}

export function classifyAuthoredAlternatives(text: string): AuthoredAlternativePolicy | null {
  const boundedText = bounded(text);
  if (boundedText.length === 0) return null;

  const parenthetical = /\(\s*or\s+([^()]{1,160})\)/i.exec(boundedText);
  if (parenthetical !== null) {
    const primary = boundedText.replace(parenthetical[0], ' ').trim();
    const alternate = (parenthetical[1] ?? '').trim();
    if (primary.length > 0 && alternate.length > 0) {
      return Object.freeze({
        equal: false,
        primaryIndex: 0,
        alternatives: Object.freeze([
          primary.slice(0, MAX_AUTHORED_ALTERNATIVE_BRANCH_CHARS),
          alternate.slice(0, MAX_AUTHORED_ALTERNATIVE_BRANCH_CHARS),
        ]),
      });
    }
    return null;
  }

  const directParts = boundedText.split(/\s+or\s+/i);
  if (directParts.length >= 2 && directParts.length <= MAX_AUTHORED_ALTERNATIVE_BRANCHES) {
    const alternatives = directParts
      .map((part, index) => (index === 0 ? stripLeadingMeasure(part) : part.trim()))
      .filter((part) => part.length > 0 && part.length <= MAX_AUTHORED_ALTERNATIVE_BRANCH_CHARS);
    if (alternatives.length >= 2) {
      return Object.freeze({
        equal: true,
        primaryIndex: null,
        alternatives: Object.freeze(alternatives),
      });
    }
  }
  return null;
}
