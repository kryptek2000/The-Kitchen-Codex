/**
 * NSR-01 — general ingredient-query projection, bounded culinary aliases and
 * deterministic anchor prefiltering.
 *
 * Synthetic canonical records only; no real USDA data or private recipe text.
 */
import { describe, expect, it } from 'vitest';

import {
  createReviewCatalog,
  reviewIngredient,
} from '../../src/core/nutritionV2/matching/review';
import { projectQueryText } from '../../src/core/nutritionV2/matching/query';
import { normalizeQuery } from '../../src/core/nutritionV2/matching/normalize';
import { parseIngredient } from '../../src/core/nutritionV2/matching/parse';
import { buildMatchingBundle } from '../fixtures/usdaMatchingFixtures';

const SPECS = [
  { fdcId: 168881, dataType: 'sr_legacy' as const, description: 'Rice, white, short-grain, enriched, uncooked' },
  { fdcId: 168882, dataType: 'sr_legacy' as const, description: 'Rice, white, short-grain, enriched, cooked' },
  { fdcId: 2709988, dataType: 'fndds' as const, description: 'Seaweed, dried' },
  { fdcId: 2706568, dataType: 'fndds' as const, description: 'Imitation crab meat' },
  { fdcId: 2709784, dataType: 'fndds' as const, description: 'Cucumber, raw' },
  { fdcId: 170000, dataType: 'sr_legacy' as const, description: 'Vinegar, distilled' },
  { fdcId: 170001, dataType: 'sr_legacy' as const, description: 'Tomatoes, red, ripe, raw' },
];

function catalog() {
  const { manifest, records } = buildMatchingBundle(SPECS);
  const result = createReviewCatalog(manifest, records);
  if (!result.ok) throw new Error('fixture catalog failed');
  return result.catalog;
}

function projection(line: string) {
  const parsed = parseIngredient(line);
  if (!parsed.ok) throw new Error('fixture parse failed');
  return projectQueryText(normalizeQuery(parsed.parsed.query).text);
}

function candidateIds(review: ReturnType<typeof reviewIngredient>): number[] {
  return review.candidates.map((candidate) => candidate.fdc_id);
}

describe('NSR-01 ingredient query projection', () => {
  it('strips trailing preparation prose without dropping the food identity or state qualifier', () => {
    const rice = projection('1.5 cup Japanese short-grain rice, uncooked, rinsed until the water is mostly clear');
    expect(rice.core_tokens).toEqual(['short', 'grain', 'rice']);
    expect(rice.qualifier_tokens).toContain('uncooked');
    expect(rice.notes.some((note) => /rinsed until/i.test(note))).toBe(true);

    const nori = projection('4 sheet nori, cut in half crosswise');
    expect(nori.core_tokens).toEqual(['seaweed']);
    expect(nori.qualifier_tokens).toContain('dried');
    expect(nori.notes.some((note) => /cut in half/i.test(note))).toBe(true);
  });

  it('maps bounded culinary aliases and treats unseasoned as an optional refinement', () => {
    const sushiRice = projection('1 cup sushi rice, uncooked');
    expect(sushiRice.core_tokens).toContain('rice');
    expect(sushiRice.core_tokens).toContain('short');
    expect(sushiRice.core_tokens).not.toContain('sushi');

    const nori = projection('4 sheet nori');
    expect(nori.core_tokens).toEqual(['seaweed']);

    const cucumber = projection('0.5 medium English cucumber, seeded if needed');
    expect(cucumber.core_tokens).toEqual(['cucumber']);

    const vinegar = projection('3 tbsp unseasoned rice vinegar');
    expect(vinegar.core_tokens).toEqual(['rice', 'vinegar']);
  });
});

describe('NSR-01 deterministic matching with the anchor index', () => {
  const CATALOG = catalog();

  it('matches short-grain rice across raw/uncooked equivalence and cooking-state separation', () => {
    const uncooked = reviewIngredient(CATALOG, {
      name: 'Japanese short-grain rice, uncooked, rinsed until the water is mostly clear',
      line_ref: 'ing:rice-uncooked',
    });
    expect(candidateIds(uncooked)[0]).toBe(168881);
    expect(candidateIds(uncooked)).not.toContain(168882);

    const sushi = reviewIngredient(CATALOG, { name: 'sushi rice, uncooked' });
    expect(candidateIds(sushi)[0]).toBe(168881);
    expect(candidateIds(sushi)).not.toContain(168882);

    const cooked = reviewIngredient(CATALOG, { name: 'sushi rice, cooked' });
    expect(candidateIds(cooked)).toContain(168882);
    expect(candidateIds(cooked)).not.toContain(168881);
  });

  it('matches seaweed/nori and cucumber aliases without recipe-specific exceptions', () => {
    const nori = reviewIngredient(CATALOG, { name: '4 sheet nori, cut in half crosswise' });
    expect(candidateIds(nori)).toContain(2709988);
    expect(nori.outcome).not.toBe('unmatched');
    expect(nori.candidates[0]?.fdc_id).toBe(2709988);

    const cucumber = reviewIngredient(CATALOG, {
      name: '0.5 medium English cucumber, seeded if needed and cut into thin sticks',
    });
    expect(candidateIds(cucumber)[0]).toBe(2709784);
  });

  it('does not force an unrelated vinegar identity for unseasoned rice vinegar', () => {
    const vinegar = reviewIngredient(CATALOG, { name: '3 tbsp unseasoned rice vinegar' });
    expect(candidateIds(vinegar)).toContain(170000);
    expect(vinegar.outcome).not.toBe('matched_exact');
    expect('selected_fdc_id' in vinegar ? vinegar.selected_fdc_id : undefined).toBeUndefined();
    expect(vinegar.candidates.every((candidate) => candidate.match_class !== 'exact_phrase')).toBe(true);
  });

  it('keeps morphological plural/ies anchor keys alive in the prefilter', () => {
    const tomatoes = reviewIngredient(CATALOG, { name: '2 ripe tomatoes' });
    expect(candidateIds(tomatoes)).toContain(170001);
    const singular = reviewIngredient(CATALOG, { name: '1 ripe tomato' });
    expect(candidateIds(singular)).toContain(170001);
  });

  it('memoizes identical review input per catalog but never shares a line_ref-bound review across lines', () => {
    const first = reviewIngredient(CATALOG, {
      name: 'Seaweed, dried',
      line_ref: 'ing:first',
    });
    const second = reviewIngredient(CATALOG, {
      name: 'Seaweed, dried',
      line_ref: 'ing:second',
    });
    expect(first.outcome).toBe('matched_exact');
    expect(second.outcome).toBe('matched_exact');
    expect(first.line_ref).toBe('ing:first');
    expect(second.line_ref).toBe('ing:second');
    expect(first.review_digest).not.toBe(second.review_digest);
    expect(reviewIngredient(CATALOG, { name: 'Seaweed, dried', line_ref: 'ing:first' })).toBe(first);
  });
});
