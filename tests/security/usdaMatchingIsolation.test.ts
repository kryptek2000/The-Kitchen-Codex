/**
 * The Kitchen Codex — Advanced Nutrition Phase 2 isolation guard.
 *
 * Proves the Phase 2 matching layer is pure, offline, key-free, calculation-free,
 * persistence-free, and unwired from every production surface.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { createReviewCatalog } from '../../src/core/nutritionV2/matching/review';
import { advancedNutritionApplicationAuthorization } from '../../src/core/nutritionV2/validate';
import { canApplyNutritionEstimate } from '../../src/core/nutritionSanity';
import { createUsdaRecordStore } from '../../src/core/nutritionV2/usda/store';
import { normalizeRawIngredientLine } from '../../src/core/deterministicNutrition';
import { parseRawIngredientMeasurementParts } from '../../src/utils/measurements';
import { buildMatchingBundle, DEFAULT_MATCHING_SPECS } from '../fixtures/usdaMatchingFixtures';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '../..');
const MATCHING_DIR = resolve(ROOT, 'src/core/nutritionV2/matching');
/** The explicit, newly allowed Phase 4 review/display boundary. */
const PHASE4_DIR = resolve(ROOT, 'src/core/nutritionV2/phase4');
/** Phase 3 legitimately consumes Phase 2 for match rebinding. */
const CALCULATION_DIR = resolve(ROOT, 'src/core/nutritionV2/calculation');
/** The audited Phase 5C presentation selector (reuses the canonical parser). */
const PHASE5C_DIR = resolve(ROOT, 'src/core/nutritionV2/phase5c');
/** Exact audited non-Phase-4 consumer: contribution interpretation only. */
const AUDITED_AI_CONTRIBUTION = resolve(ROOT, 'src/core/nutritionV2/aiContribution.ts');
/** Exact audited SHISO consumer: preparation/name reconciliation only. */
const SHISO_RECIPE_EDITING = resolve(ROOT, 'src/core/shiso/recipeEditing.ts');

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listFiles(full));
    else out.push(full);
  }
  return out;
}

const MATCHING_FILES = listFiles(MATCHING_DIR);
const MATCHING_SOURCES = MATCHING_FILES.map((file) => ({ file, source: readFileSync(file, 'utf8') }));
const MATCHING_ENTRIES = MATCHING_FILES.filter((file) => file.endsWith('.ts'));

// ---------------------------------------------------------------------------
// Transitive import-graph enforcement
// ---------------------------------------------------------------------------

const FORBIDDEN_GRAPH_MODULES: ReadonlySet<string> = new Set([
  resolve(ROOT, 'src/core/deterministicNutrition.ts'),
  resolve(ROOT, 'src/data/foodReference.ts'),
]);
const FORBIDDEN_GRAPH_SEGMENTS = [
  '/data/foodReference',
  '/core/deterministicNutrition',
  '/server/',
  '/components/',
  '/platform/',
  '/application/',
  '/hooks/',
  'nutritionEstimator',
  'nutritionCache',
  'vaultFileSystem',
  'vaultAssets',
  'imageHelper',
  'audioAlert',
  'cardExportColors',
  'App.tsx',
  'main.tsx',
  `${sep}tests${sep}`,
];

function resolveProjectSpecifier(fromFile: string, specifier: string): string | null {
  const ALIAS = '@/';
  let base: string | null = null;
  if (specifier.startsWith(ALIAS)) base = resolve(ROOT, specifier.slice(ALIAS.length));
  else if (specifier.startsWith('.')) base = resolve(dirname(fromFile), specifier);
  else return null; // external / node builtin — not traversed
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.d.ts`,
    join(base, 'index.ts'),
    join(base, 'index.tsx'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/** The exact matching modules the audited contribution validator may import. */
const AUDITED_MATCHING_MODULES: ReadonlySet<string> = new Set([
  resolve(MATCHING_DIR, 'parse.ts'),
  resolve(MATCHING_DIR, 'query.ts'),
]);

/**
 * The exact matching module the audited SHISO recipe-editing consumer may
 * import. It uses the closed query projection for preparation/name
 * reconciliation; it may not reach the parser, ranking, review, ranking
 * metadata, types or any other matching module.
 */
const AUDITED_RECIPE_EDITING_MATCHING_MODULES: ReadonlySet<string> = new Set([
  resolve(MATCHING_DIR, 'query.ts'),
]);

/** Shared import discovery: static, export-from, side-effect and literal dynamic. */
const IMPORT_SPECIFIER_RE = /(?:from|import)\s*(?:\(\s*)?\s*['"]([^'"]+)['"]/g;

function matchingImportSpecifiers(file: string, source: string): string[] {
  const out: string[] = [];
  IMPORT_SPECIFIER_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = IMPORT_SPECIFIER_RE.exec(source)) !== null) {
    const resolved = resolveProjectSpecifier(file, match[1]);
    if (resolved && resolved.startsWith(MATCHING_DIR)) out.push(match[1]);
  }
  return out;
}

/**
 * A matching import is allowed only for an exact audited consumer and only its
 * exact authorized modules. Every other file remains fully inspected: a SHISO
 * consumer is never exempted merely because it belongs to SHISO.
 */
function unauthorizedMatchingSpecifiers(file: string, source: string): string[] {
  const allowed = file === AUDITED_AI_CONTRIBUTION
    ? AUDITED_MATCHING_MODULES
    : file === SHISO_RECIPE_EDITING
      ? AUDITED_RECIPE_EDITING_MATCHING_MODULES
      : null;
  return matchingImportSpecifiers(file, source).filter((specifier) => {
    if (allowed === null) return true;
    const resolved = resolveProjectSpecifier(file, specifier);
    return resolved === null || !allowed.has(resolved);
  });
}

/** Bounded transitive import-graph walk (static, export-from, dynamic, require). */
function collectTransitiveGraph(entries: ReadonlyArray<string>): Set<string> {
  const visited = new Set<string>();
  const queue = [...entries];
  const patterns = [
    /(?:from|import)\s*(?:\(\s*)?\s*['"]([^'"]+)['"]/g, // static import / export-from
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g, // dynamic import
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g, // CommonJS require
  ];
  while (queue.length > 0) {
    const file = queue.shift() as string;
    if (visited.has(file)) continue;
    visited.add(file);
    if (file.includes(`${sep}node_modules${sep}`)) continue;
    let source: string;
    try {
      source = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const pattern of patterns) {
      pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(source)) !== null) {
        const resolved = resolveProjectSpecifier(file, match[1]);
        if (resolved) queue.push(resolved);
      }
    }
  }
  return visited;
}

const NETWORK_TOKENS = [
  /\bfetch\s*\(/,
  /\bXMLHttpRequest\b/,
  /\bWebSocket\b/,
  /\bsendBeacon\b/,
  /\bEventSource\b/,
  /\baxios\b/,
  /\bnode:(http|https|net|dns|tls)\b/,
];
const SECRET_TOKENS = [/api[_-]?key/i, /DEMO_KEY/, /api\.data\.gov/, /process\s*\.\s*env/, /localStorage/, /sessionStorage/, /indexedDB/];
const CALC_TOKENS = [/amount_per_100g/, /\bcalories\b/, /NUTRIENT_REGISTRY/, /codex_nutrition/, /encodeCodexNutrition/, /canApplyNutritionEstimate/, /applyAdvancedNutritionRoundTrip/];
const NONDETERMINISM_TOKENS = [/\bMath\.random\b/, /\bDate\.now\b/, /new\s+Date\s*\(/, /\bperformance\.now\b/];

describe('phase 2 matching — isolation and purity', () => {
  it('contains no network, secret, calculation, or nondeterminism token', () => {
    for (const { file, source } of MATCHING_SOURCES) {
      const stripped = stripComments(source);
      for (const token of [...NETWORK_TOKENS, ...SECRET_TOKENS, ...CALC_TOKENS, ...NONDETERMINISM_TOKENS]) {
        expect(stripped, `${file} matched ${token}`).not.toMatch(token);
      }
    }
  });

  it('contains only the expected TypeScript modules (no dataset files)', () => {
    const names = MATCHING_FILES.map((file) => file.slice(MATCHING_DIR.length + 1)).sort();
    expect(names).toEqual(
      [
        'confidence.ts',
        'eligibility.ts',
        'index.ts',
        'manualSearch.ts',
        'normalize.ts',
        'parse.ts',
        'query.ts',
        'rank.ts',
        'review.ts',
        'types.ts',
      ].sort()
    );
    for (const file of MATCHING_FILES) expect(file.endsWith('.ts')).toBe(true);
  });

  it('is imported only by audited review/display boundaries and SHISO projections', () => {
    const productionRoots = [resolve(ROOT, 'src'), resolve(ROOT, 'server')];
    const offenders: string[] = [];
    for (const root of productionRoots) {
      for (const file of listFiles(root)) {
        if (file.startsWith(MATCHING_DIR)) continue;
        if (file.startsWith(CALCULATION_DIR)) continue; // Phase 3 rebinds Phase 2
        if (file.startsWith(PHASE4_DIR)) continue; // the one allowed UI path
        // Basic Nutrition uses the same authenticated analyzer, never a second matcher.
        if (file === resolve(ROOT, 'src/application/catalogBasicNutrition.ts')) continue;
        if (file.startsWith(PHASE5C_DIR)) continue; // Phase 5C presentation selector (audited)
        // SHISO uses only the canonical parser to retain authored quantity/unit
        // context for its existing Phase 4 selection authority; it does not
        // create a second matcher or access the catalog directly.
        if (
          file === resolve(ROOT, 'src/application/shisoConversation.ts') ||
          file === resolve(ROOT, 'src/application-ui/useShisoRecipeContext.ts')
        ) continue;
        const source = readFileSync(file, 'utf8');
        // The contribution validator is the one exact audited non-Phase-4
        // consumer; it may use only the canonical parse/query modules. Every
        // other matching import remains an offender.
        if (unauthorizedMatchingSpecifiers(file, source).length > 0) {
          offenders.push(file.slice(ROOT.length + 1));
        }
      }
    }
    expect(offenders).toEqual([]);

    // The exact audited consumer uses the SAME discovery mechanism and is
    // limited to the two canonical interpretation modules. This catches single
    // and double quotes, side-effect imports and literal dynamic imports.
    const aiContributionSource = readFileSync(AUDITED_AI_CONTRIBUTION, 'utf8');
    expect(matchingImportSpecifiers(AUDITED_AI_CONTRIBUTION, aiContributionSource).sort())
      .toEqual(['./matching/parse', './matching/query']);
    expect(unauthorizedMatchingSpecifiers(AUDITED_AI_CONTRIBUTION, aiContributionSource)).toEqual([]);

    // Positive control: the Phase 4 boundary DOES import Phase 2.
    let phase4Importers = 0;
    for (const file of listFiles(PHASE4_DIR)) {
      if (matchingImportSpecifiers(file, readFileSync(file, 'utf8')).length > 0) phase4Importers += 1;
    }
    expect(phase4Importers).toBeGreaterThan(0);

    // Positive control: the audited Phase 5C presentation selector DOES import
    // the canonical Phase 2 parser (never a private catalog/record surface).
    let phase5cImporters = 0;
    for (const file of listFiles(PHASE5C_DIR)) {
      if (matchingImportSpecifiers(file, readFileSync(file, 'utf8')).length > 0) phase5cImporters += 1;
    }
    expect(phase5cImporters).toBeGreaterThan(0);
  });

  it('discovers matching imports consistently across quote and import forms', () => {
    const source = [
      "import { parseIngredient } from './matching/parse';",
      'import { projectIngredientAlternatives } from "./matching/query";',
      "import './matching/rank';",
      'import("./matching/review");',
      "export { projection } from './matching/types';",
    ].join('\n');
    expect(matchingImportSpecifiers(AUDITED_AI_CONTRIBUTION, source).sort()).toEqual([
      './matching/parse',
      './matching/query',
      './matching/rank',
      './matching/review',
      './matching/types',
    ].sort());
  });

  it('allows only parse/query for the exact consumer across both quote styles', () => {
    const allowed = [
      "import { parseIngredient } from './matching/parse';",
      'import { projectIngredientAlternatives } from "./matching/query";',
    ].join('\n');
    expect(unauthorizedMatchingSpecifiers(AUDITED_AI_CONTRIBUTION, allowed)).toEqual([]);

    for (const quote of ["'", '"']) {
      const namedRank = `import { rankFoods } from ${quote}./matching/rank${quote};`;
      const sideEffectRank = `import ${quote}./matching/rank${quote};`;
      const dynamicReview = `await import(${quote}./matching/review${quote});`;
      expect(unauthorizedMatchingSpecifiers(AUDITED_AI_CONTRIBUTION, namedRank)).toEqual(['./matching/rank']);
      expect(unauthorizedMatchingSpecifiers(AUDITED_AI_CONTRIBUTION, sideEffectRank)).toEqual(['./matching/rank']);
      expect(unauthorizedMatchingSpecifiers(AUDITED_AI_CONTRIBUTION, dynamicReview)).toEqual(['./matching/review']);
    }

    const otherConsumer = "import { parseIngredient } from './core/nutritionV2/matching/parse';";
    expect(unauthorizedMatchingSpecifiers(resolve(ROOT, 'src/App.tsx'), otherConsumer))
      .toEqual(['./core/nutritionV2/matching/parse']);
  });

  it('allows only the exact query module for the exact recipe-editing consumer', () => {
    // The production file is inspected, never exempted wholesale: it has
    // exactly one matching import and that import is the authorized query.
    const actual = readFileSync(SHISO_RECIPE_EDITING, 'utf8');
    expect(matchingImportSpecifiers(SHISO_RECIPE_EDITING, actual))
      .toEqual(['../nutritionV2/matching/query']);
    expect(unauthorizedMatchingSpecifiers(SHISO_RECIPE_EDITING, actual)).toEqual([]);

    // Positive control: the exact authorized query import is permitted in both
    // quote styles and with the three accepted symbols.
    for (const source of [
      "import { COOKING_METHOD_TOKENS, projectQueryText, stateContradictionCount } from '../nutritionV2/matching/query';",
      'import { projectQueryText } from "../nutritionV2/matching/query";',
    ]) {
      expect(unauthorizedMatchingSpecifiers(SHISO_RECIPE_EDITING, source)).toEqual([]);
    }

    // Negative control: rank, review, parse and every other matching module
    // remain rejected for the recipe-editing consumer, including side-effect
    // and literal dynamic import forms.
    for (const moduleName of [
      'rank',
      'review',
      'parse',
      'types',
      'index',
      'confidence',
      'eligibility',
      'manualSearch',
      'normalize',
    ]) {
      for (const quote of ["'", '"']) {
        const specifier = `../nutritionV2/matching/${moduleName}`;
        for (const source of [
          `import { value } from ${quote}${specifier}${quote};`,
          `import ${quote}${specifier}${quote};`,
          `await import(${quote}${specifier}${quote});`,
        ]) {
          expect(unauthorizedMatchingSpecifiers(SHISO_RECIPE_EDITING, source)).toEqual([specifier]);
        }
      }
    }

    // The authorized query module is a dependency leaf. It has no static
    // imports, so this consumer cannot reach a parser, ranker, review or data
    // module through the authorized edge.
    const queryModule = resolve(MATCHING_DIR, 'query.ts');
    const querySource = readFileSync(queryModule, 'utf8');
    expect(querySource).not.toMatch(/^\s*import\b/m);

    // Unrelated consumers remain rejected even for the authorized query module.
    const otherConsumer = "import { projectQueryText } from '../core/nutritionV2/matching/query';";
    expect(unauthorizedMatchingSpecifiers(resolve(ROOT, 'src/application/shisoTools.ts'), otherConsumer))
      .toEqual(['../core/nutritionV2/matching/query']);
  });

  it('is not re-exported from the Phase 0 / core barrels', () => {
    const nutritionBarrel = readFileSync(resolve(ROOT, 'src/core/nutritionV2/index.ts'), 'utf8');
    const coreBarrel = readFileSync(resolve(ROOT, 'src/core/index.ts'), 'utf8');
    expect(nutritionBarrel).not.toMatch(/matching/i);
    expect(coreBarrel).not.toMatch(/matching/i);
  });

  it('never imports the test fixtures from production', () => {
    const productionRoots = [resolve(ROOT, 'src'), resolve(ROOT, 'server')];
    const offenders: string[] = [];
    for (const root of productionRoots) {
      for (const file of listFiles(root)) {
        const source = readFileSync(file, 'utf8');
        let match: RegExpExecArray | null;
        IMPORT_SPECIFIER_RE.lastIndex = 0;
        while ((match = IMPORT_SPECIFIER_RE.exec(source)) !== null) {
          if (/tests\/fixtures|usdaMatchingFixtures|usdaRealFixtures/.test(match[1])) {
            offenders.push(file.slice(ROOT.length + 1));
            break;
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('phase 2 matching — Phase 1 surface unchanged', () => {
  it('the Phase 1 store still exposes no search/ranking API', () => {
    const { manifest, records } = buildMatchingBundle(DEFAULT_MATCHING_SPECS);
    const result = createUsdaRecordStore(manifest, records);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(result.store).sort()).toEqual(['lookup', 'metadata']);
    for (const forbidden of ['search', 'find', 'rank', 'match', 'matchIngredient', 'candidates', 'exactPhraseCount']) {
      expect((result.store as unknown as Record<string, unknown>)[forbidden]).toBeUndefined();
    }
  });

  it('the Phase 2 catalog is a separate abstraction', () => {
    const { manifest, records } = buildMatchingBundle(DEFAULT_MATCHING_SPECS);
    const catalog = createReviewCatalog(manifest, records);
    expect(catalog.ok).toBe(true);
    if (!catalog.ok) return;
    expect(typeof catalog.catalog.search).toBe('function');
    // The catalog does not expose the Phase 1 store surface.
    expect((catalog.catalog as unknown as Record<string, unknown>).lookup).toBeUndefined();
  });
});

describe('phase 2 matching — transitive import isolation', () => {
  const graph = collectTransitiveGraph(MATCHING_ENTRIES);
  const rels = Array.from(graph).map((file) => file.slice(ROOT.length + 1).replace(/\\/g, '/'));

  it('never reaches the legacy calculation engine or the curated food reference', () => {
    for (const forbidden of FORBIDDEN_GRAPH_MODULES) {
      expect(graph.has(forbidden), forbidden).toBe(false);
    }
    for (const rel of rels) {
      expect(rel).not.toBe('src/core/deterministicNutrition.ts');
      expect(rel).not.toBe('src/data/foodReference.ts');
    }
  });

  it('never reaches UI, server, persistence, vault, provider, or test-fixture modules', () => {
    for (const rel of rels) {
      for (const segment of FORBIDDEN_GRAPH_SEGMENTS) {
        expect(`/${rel}`.includes(segment), `${rel} matched forbidden segment ${segment}`).toBe(false);
      }
    }
  });

  it('reaches the expected calculation-free primitives (positive control)', () => {
    expect(rels).toContain('src/utils/measurements.ts');
    expect(rels.some((rel) => rel.startsWith('src/core/nutritionV2/'))).toBe(true);
    expect(graph.size).toBeGreaterThan(0);
  });

  it('remains bounded against cycles', () => {
    expect(graph.size).toBeLessThan(200);
  });
});

describe('phase 2 matching — relocated calculation-free segmenter', () => {
  it('is a single implementation shared by the legacy engine and Phase 2', () => {
    expect(normalizeRawIngredientLine).toBe(parseRawIngredientMeasurementParts);
  });

  it('produces unchanged legacy parser output after relocation', () => {
    const lines = [
      '3 garlic cloves',
      '2 eggs',
      '8 oz Chicken Breast',
      '240 ml heavy cream',
      '1 cup of All-Purpose Flour',
      'salt to taste',
      '1/2 cup sugar',
      '1 cup [[Flour|AP flour]]',
    ];
    for (const line of lines) {
      expect(parseRawIngredientMeasurementParts(line)).toEqual(normalizeRawIngredientLine(line));
    }
  });
});

describe('phase 2 matching — application authorization stays disabled', () => {
  it('keeps advanced-nutrition application disabled', () => {
    expect(advancedNutritionApplicationAuthorization()).toEqual({
      ok: false,
      reasons: ['automated_application_disabled_pending_provenance_persistence'],
    });
  });

  it('keeps the centralized machine-nutrition gate disabled', () => {
    const result = canApplyNutritionEstimate(
      { calories: 100, protein: 1, carbohydrates: 1, fat: 1, fiber: 0, sodium: 0 },
      undefined,
      1
    );
    expect(result.ok).toBe(false);
    expect(result.reasons.length).toBeGreaterThan(0);
  });
});
