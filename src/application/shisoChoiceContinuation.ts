/**
 * SHISO — trusted continuation choices.
 *
 * The initial culinary investigation asks one consolidated question. This module
 * turns the user's ANSWER to that question into bounded, authenticated work
 * through the SAME Phase 4 review and USDA selection authority. It is not a
 * second nutrition engine and it never guesses an FDC record, a portion, a mass
 * or a mixture.
 *
 * Supported choice dimensions are the ones the application can authenticate:
 *   - volume with a compatible authenticated volume portion;
 *   - mass with a compatible authenticated mass portion;
 *   - count with an authenticated count portion naming the authored item.
 *
 * A named type without a measurement (pinch of salt, one tortilla) remains a
 * specific measurement blocker. A multi-ingredient vegetable mixture remains a
 * composition blocker because this recipe line cannot truthfully become one
 * USDA vegetable.
 */

import {
  candidateIdentityVerdict,
  projectCulinaryIngredient,
  projectIngredientAlternatives,
  selectDeterministicVolumePortionIndex,
  type AdvancedNutritionSession,
} from '../core/nutritionV2/phase4';
import type { ShisoObservation } from '../core/shiso/protocol';
import { executeShisoTool, type ShisoToolContext } from './shisoTools';

export interface ShisoChoiceOutcome {
  readonly line_ref: string;
  readonly label: string;
  readonly answer: string;
  readonly selected: boolean;
  readonly reason: string | null;
  readonly observation: ShisoObservation | null;
}

export interface ShisoChoiceContinuationResult {
  readonly message: string;
  readonly toolsUsed: readonly string[];
  readonly observations: readonly ShisoObservation[];
  readonly outcomes: readonly ShisoChoiceOutcome[];
}

function normalizedTokens(text: string): ReadonlySet<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .split(/\s+/)
      .filter(Boolean)
      .map((token) => token.length > 3 && token.endsWith('s') ? token.slice(0, -1) : token),
  );
}

function userNamedBranch(message: string, branch: string): boolean {
  const messageTokens = normalizedTokens(message);
  return [...normalizedTokens(branch)].every((token) => messageTokens.has(token));
}

/**
 * Finds the answer sentence that belongs to this authored ingredient line.
 * Labels such as "Sausage: breakfast sausage" are matched by the line's food
 * identity; an alternative name can also stand alone in prose.
 */
function choiceAnswerForLine(message: string, lineText: string, lineName: string | undefined): string | null {
  const projection = projectCulinaryIngredient(lineText);
  const alternatives = projectIngredientAlternatives(lineText)?.alternatives ?? [];
  const lineTokens = new Set([
    ...normalizedTokens(projection.identity),
    ...(lineName ? normalizedTokens(lineName) : []),
  ]);
  const sentences = message
    .split(/\n+|(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);

  for (const sentence of sentences) {
    const colon = sentence.indexOf(':');
    if (colon > 0) {
      const labelTokens = normalizedTokens(sentence.slice(0, colon));
      const labelMatches = [...lineTokens].some((token) => labelTokens.has(token));
      if (labelMatches) return sentence.slice(colon + 1).trim();
    }
    if (alternatives.some((alternative) => userNamedBranch(sentence, alternative))) {
      return sentence;
    }
  }
  return null;
}

function cleanChoiceQuery(answer: string): string {
  return answer
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(?:only|just|regular|standard|about|roughly|approximately|estimate|estimated|defensible|chopped|diced|minced|sliced|shredded|fresh|large|medium|small|whole)\b/g, ' ')
    .replace(/\b\d+(?:\s*\/\s*\d+)?\b/g, ' ')
    .replace(/\b(?:cups?|tablespoons?|teaspoons?|tbsp|tsp|pounds?|lbs?|ounces?|oz|pinches?|grams?|g|kilograms?|kg|milliliters?|ml|liters?|l)\b/g, ' ')
    .replace(/\b(?:and|or)\b/g, ' ')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function answerNamesMultipleComponents(answer: string): boolean {
  return answer
    .split(/\band\b|,|&|\//i)
    .map((part) => part.trim())
    .filter((part) => cleanChoiceQuery(part).length > 0)
    .length > 1;
}

interface PortionResolution {
  /** Omitted for an authored-mass line: the mass, not a source portion, is authoritative. */
  readonly index: number | null;
  readonly label: string;
}

function resolveCompatiblePortion(
  session: AdvancedNutritionSession,
  projection: ReturnType<typeof projectCulinaryIngredient>,
  fdcId: number,
): PortionResolution | string {
  const reviewed = session.reviewPortions(fdcId);
  if (!reviewed.ok) return 'The authenticated catalogue could not provide portions for that record.';
  const usable = reviewed.review.candidates.filter(
    (candidate) => candidate.kind !== 'unusable' && candidate.gram_weight > 0 && candidate.gram_weight < 100000,
  );

  if (projection.measurement_kind === 'volume' && projection.milliliters !== null) {
    const index = selectDeterministicVolumePortionIndex(
      session,
      fdcId,
      projection.milliliters,
      projection.normalized_unit ?? projection.unit ?? undefined,
      projection.identity,
    );
    if (index === undefined) {
      return 'The matching record has no authenticated volume portion compatible with the authored measurement; I did not substitute a slice or count.';
    }
    const portion = usable.find((candidate) => candidate.index === index);
    return portion === undefined
      ? 'The authenticated volume portion could not be re-read.'
      : { index: portion.index, label: portion.display_label };
  }

  if (projection.measurement_kind === 'mass' && projection.grams !== null) {
    // The authored mass is authoritative. Do not bind a source portion: the
    // calculator rejects direct mass plus a source portion as a conflict.
    return { index: null, label: `authored mass ${projection.grams} g` };
  }

  // Count-like lines include lines whose authored unit did not parse (for
  // example "8 burrito-size tortillas"). The portion must name the same item.
  const requested = normalizedTokens(projection.unit ?? projection.count_noun ?? projection.identity);
  const matchingCounts = usable.filter((candidate) => {
    if (candidate.kind !== 'count') return false;
    const measureTokens = normalizedTokens(candidate.measure);
    return [...requested].some((token) => measureTokens.has(token));
  });
  // A record whose identity is the authored item and whose only count measure is
  // a generic piece/each/serving is still exactly one item. Package, slice and
  // other materially different measures never qualify.
  const genericCounts = matchingCounts.length > 0
    ? []
    : usable.filter((candidate) =>
        candidate.kind === 'count' && /\b(?:piece|each|item|unit|serving)\b/i.test(candidate.measure));
  const counts = matchingCounts.length > 0 ? matchingCounts : genericCounts;
  if (counts.length > 0) {
    const signatures = new Set(counts.map((candidate) => `${candidate.effective_amount}:${candidate.gram_weight}`));
    if (signatures.size > 1) {
      return `Multiple authenticated count portions match (${counts.slice(0, 4).map((candidate) => candidate.display_label).join('; ')}); specify which one was used.`;
    }
    return { index: counts[0].index, label: counts[0].display_label };
  }
  return 'The matching record has no authenticated per-item count portion; a validated estimate or a measured weight is required.';
}

/**
 * Observes the answered lines and executes only authenticated selections.
 * Returns null when the message contains no answer for any current line.
 */
export async function tryCulinaryChoiceContinuation(
  ctx: ShisoToolContext,
  message: string,
  signal?: AbortSignal,
): Promise<ShisoChoiceContinuationResult | null> {
  if (signal?.aborted) return null;
  if (ctx.session === null || ctx.nutrition === null || ctx.recipe === null) return null;
  if (ctx.applyNutritionSourceSelection === undefined) return null;

  const answered: Array<{
    readonly line: NonNullable<ShisoToolContext['recipe']>['ingredients'][number];
    readonly answer: string;
  }> = [];
  for (const line of ctx.recipe.ingredients) {
    if (typeof line.line_ref !== 'string' || line.line_ref.length === 0) continue;
    const answer = choiceAnswerForLine(message, line.text, line.name);
    if (answer !== null) answered.push({ line, answer });
  }
  if (answered.length === 0) return null;

  const observations: ShisoObservation[] = [];
  const outcomes: ShisoChoiceOutcome[] = [];
  const toolsUsed: string[] = [];

  for (const { line, answer } of answered) {
    if (signal?.aborted) return null;
    const projection = projectCulinaryIngredient(line.text);
    const row = ctx.nutrition.rows.find((candidate) => candidate.line_ref === line.line_ref);
    const label = line.text.slice(0, 160);
    const blocker = (reason: string): void => {
      const retained = row?.status === 'matched' && row.selected_description
        ? ` The existing ${row.selected_description} selection remains.`
        : '';
      outcomes.push({
        line_ref: line.line_ref!,
        label,
        answer,
        selected: false,
        reason: `${reason}${retained}`,
        observation: null,
      });
    };

    if (projection.flexible_mixture && answerNamesMultipleComponents(answer)) {
      blocker('You specified a multi-ingredient mixture. This recipe has one ingredient line, so selecting a single USDA vegetable would misrepresent the composition. The mixture remains unresolved until the recipe has separate component lines or an authenticated combined source.');
      continue;
    }
    if (projection.measurement_note !== null) {
      blocker(`You named a food, but “${projection.unit ?? 'this measure'}” has no documented exact mass. A validated estimate may resolve it when authorized; otherwise a measured weight is required. I did not invent one.`);
      continue;
    }

    const alternatives = projectIngredientAlternatives(line.text);
    const branch = alternatives?.alternatives.find((candidate) => userNamedBranch(answer, candidate)) ?? null;
    if (alternatives?.primary_index === null && branch === null) {
      blocker(`The authored line is an equal choice between ${alternatives.alternatives.join(' and ')}. Name one of those alternatives before I select a definitive source.`);
      continue;
    }

    const query = branch ?? cleanChoiceQuery(answer);
    if (query.length === 0) {
      blocker('The answer did not contain a searchable food name. I did not guess one.');
      continue;
    }

    let search = ctx.session.searchFoods(query, 12);
    let usedQuery = query;
    let candidates = search.ok ? [...search.results] : [];
    if (candidates.length === 0 && projection.fallback_identities.length > 0) {
      for (const fallback of projection.fallback_identities) {
        const fallbackSearch = ctx.session.searchFoods(fallback, 12);
        if (fallbackSearch.ok && fallbackSearch.results.length > 0) {
          search = fallbackSearch;
          usedQuery = fallback;
          candidates = [...fallbackSearch.results];
          break;
        }
      }
    }
    if (!search.ok || candidates.length === 0) {
      blocker(`No identity-compatible authenticated record was found for “${query}”. I did not substitute an unrelated food.`);
      continue;
    }

    const compatible = candidates.filter((candidate) => {
      const verdict = candidateIdentityVerdict(usedQuery, candidate.description);
      const named = branch === null || userNamedBranch(candidate.description, branch);
      if (!verdict.compatible) return false;
      if (branch !== null && !named) return false;
      return true;
    });
    if (compatible.length === 0) {
      blocker(`No identity-compatible authenticated record was found for “${query}”. I did not substitute an unrelated food.`);
      continue;
    }

    const withPortion: Array<{ candidate: (typeof compatible)[number]; portion: PortionResolution }> = [];
    let portionReason: string | null = null;
    for (const candidate of compatible) {
      const portion = resolveCompatiblePortion(ctx.session, projection, candidate.fdc_id);
      if (typeof portion === 'string') {
        portionReason ??= portion;
        continue;
      }
      withPortion.push({ candidate, portion });
    }
    if (withPortion.length === 0) {
      const directMassNote = row?.mass_source === 'direct_mass' && typeof row.resolved_grams === 'number'
        ? ` The authored mass (${Math.round(row.resolved_grams * 100) / 100} g) is already authoritative, so the review refuses a conflicting source portion; the food identity remains unconfirmed.`
        : '';
      blocker(`${portionReason ?? 'No authenticated portion could represent the authored measurement.'}${directMassNote}`);
      continue;
    }
    const distinct = new Set(withPortion.map(({ candidate }) => candidate.description.trim().toLowerCase()));
    if (distinct.size > 1) {
      blocker(`Multiple authenticated variants match “${query}”: ${withPortion.slice(0, 4).map(({ candidate }) => candidate.description).join('; ')}. Specify which one was used; I did not choose silently.`);
      continue;
    }

    const chosen = withPortion[0];
    const trustedContext: ShisoToolContext = {
      ...ctx,
      isTrustedNutritionSourceSelection: (lineRef, description) =>
        ctx.isTrustedNutritionSourceSelection?.(lineRef, description) === true ||
        (lineRef === line.line_ref &&
          (userNamedBranch(answer, description) || (branch !== null && userNamedBranch(answer, branch)))),
    };
    const result = await executeShisoTool(
      {
        tool: 'select_usda_nutrition_source',
        line_ref: line.line_ref!,
        fdc_id: chosen.candidate.fdc_id,
        ...(chosen.portion.index !== null ? { portion_index: chosen.portion.index } : {}),
      },
      trustedContext,
      signal,
    );
    toolsUsed.push('select_usda_nutrition_source');
    observations.push(result);
    if (result.ok) {
      outcomes.push({
        line_ref: line.line_ref!,
        label,
        answer,
        selected: true,
        reason: null,
        observation: result,
      });
    } else {
      const failure = (result as Extract<ShisoObservation, { ok: false }>).message;
      const directMassNote = row?.mass_source === 'direct_mass' && typeof row.resolved_grams === 'number'
        ? ` The authored mass (${Math.round(row.resolved_grams * 100) / 100} g) is already authoritative, so the review refuses a conflicting source portion; the food identity remains unconfirmed.`
        : '';
      blocker(`${failure}${directMassNote}`);
    }
  }

  if (outcomes.length === 0) return null;

  const review = await executeShisoTool({ tool: 'get_nutrition_review', include_ingredients: true }, ctx, signal);
  toolsUsed.push('get_nutrition_review');
  observations.push(review);
  const data = review.ok ? review.data : {};
  const ingredients = Array.isArray(data['ingredients'])
    ? data['ingredients'].filter((entry): entry is Record<string, unknown> =>
        entry !== null && typeof entry === 'object' && !Array.isArray(entry))
    : [];
  const retained = ingredients
    .filter((entry) => entry['status'] === 'source_backed')
    .slice(0, 6)
    .map((entry) => {
      const label = typeof entry['label'] === 'string' ? entry['label'].slice(0, 70) : 'an ingredient';
      const food = typeof entry['food'] === 'string' ? entry['food'] : 'authenticated source';
      const grams = typeof entry['resolved_grams'] === 'number' ? ` · ${Math.round(entry['resolved_grams'] * 100) / 100} g` : '';
      return `${label} — ${food}${grams}`;
    });
  const selected = outcomes.filter((outcome) => outcome.selected);
  const blocked = outcomes.filter((outcome) => !outcome.selected);
  const answerLines = outcomes.map((outcome) => {
    const answerNote = outcome.answer.length > 0 ? ` Your answer: “${outcome.answer.slice(0, 160)}”.` : '';
    return outcome.selected
      ? `✓ ${outcome.label} — ${outcome.observation?.ok ? outcome.observation.summary : 'authenticated source selected'}`
      : `• ${outcome.label} — ${outcome.reason ?? 'remains unresolved.'}${answerNote}`;
  });
  const answeredRefs = new Set(outcomes.map((outcome) => outcome.line_ref));
  const remaining = ingredients
    .filter((entry) => entry['status'] !== 'source_backed' && typeof entry['line_ref'] === 'string' && !answeredRefs.has(entry['line_ref'] as string))
    .slice(0, 8)
    .map((entry) => {
      const label = typeof entry['label'] === 'string' ? entry['label'].slice(0, 120) : 'an ingredient';
      const status = typeof entry['status'] === 'string' ? entry['status'].replace(/_/g, ' ') : 'unresolved';
      return `• ${label} — remains ${status}.`;
    });
  const resolved = typeof data['source_backed'] === 'number' ? data['source_backed'] : null;
  const total = typeof data['total_ingredient_lines'] === 'number' ? data['total_ingredient_lines'] : null;

  const messageParts = [
    'I processed your answers against the authenticated review.',
    selected.length > 0
      ? `Executed ${selected.length} supported selection${selected.length === 1 ? '' : 's'}.`
      : 'No new authenticated source could be selected without guessing.',
    answerLines.join('\n'),
  ];
  if (retained.length > 0) {
    messageParts.push(`Previously verified selections remain attached: ${retained.join('; ')}.`);
  }
  if (remaining.length > 0) {
    messageParts.push(`Still unresolved after your answers:\n${remaining.join('\n')}`);
  }
  if (resolved !== null && total !== null) {
    messageParts.push(`${resolved} of ${total} ingredient lines are source-backed.`);
  }
  if (blocked.length > 0) {
    messageParts.push(`${blocked.length} answer${blocked.length === 1 ? '' : 's'} need a specific food, composition, or measurement before they can become authenticated nutrition.`);
  }
  messageParts.push('Nothing was applied or saved.');

  return Object.freeze({
    message: messageParts.join('\n'),
    toolsUsed: Object.freeze(toolsUsed),
    observations: Object.freeze(observations),
    outcomes: Object.freeze(outcomes),
  });
}
