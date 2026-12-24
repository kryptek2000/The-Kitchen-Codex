import { describe, expect, it, vi } from 'vitest';
import {
  buildRefinedRecipeDiscoveryQuery,
  emptyShisoRecipeDiscoveryProgress,
  parseShisoRecipeDiscoveryProgress,
  progressAfterAttempt,
  progressAfterDiscovery,
  progressAfterImport,
  rejectedRecipeDiscoverySourceNames,
  selectRecipeDiscoveryCandidate,
} from '../../src/core/shiso/recipeDiscoveryWorkflow';
import { createRecipeDiscoveryObjective } from '../../src/core/shiso/recipeDiscoveryIntent';
import {
  runShisoRecipeDiscoveryWorkflow,
  type ShisoRecipeDiscoveryWorkflowObservation,
} from '../../src/application/shisoRecipeDiscoveryWorkflow';
import type {
  ShisoObservation,
  ShisoRecipeDiscoveryCandidate,
  ShisoToolArgs,
} from '../../src/core/shiso/protocol';
import { classifyTurnRestrictions } from '../../src/core/shiso/turnRestrictions';

function candidate(n: number, source: string): ShisoRecipeDiscoveryCandidate {
  const id = String(n).padStart(24, '0');
  return {
    candidate_id: `recipe-candidate-${id}`,
    url: `https://${source}/recipes/recipe-${n}`,
    title: `Recipe ${n} | ${source}`,
    source_name: source,
    selection_note: 'Provider-cited recipe page.',
    verification: 'provider_search_candidate',
  };
}

const A1 = candidate(1, 'source-a.test');
const A2 = candidate(2, 'source-a.test');
const B1 = candidate(3, 'source-b.test');
const C1 = candidate(4, 'source-c.test');
const D1 = candidate(5, 'source-d.test');

function objective(message = 'Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.') {
  const value = createRecipeDiscoveryObjective(message);
  if (!value) throw new Error(`objective fixture failed: ${message}`);
  return value;
}

function discoveryObservation(query: string, candidates: readonly ShisoRecipeDiscoveryCandidate[]): ShisoObservation {
  return {
    ok: true,
    tool: 'discover_recipes',
    summary: `Found ${candidates.length} provider-cited recipe page candidates for "${query}".`,
    data: { query, candidates, verification: 'provider_search_candidate' },
  } as ShisoObservation;
}

function importComplete(candidateValue: ShisoRecipeDiscoveryCandidate, workingId = 'wr-1'): ShisoObservation {
  return {
    ok: true,
    tool: 'import_recipe',
    summary: `Imported "${candidateValue.title}" into an UNSAVED working recipe. Nothing has been saved to the Vault.`,
    data: {
      imported: true,
      saved: false,
      status: 'imported',
      working_recipe_id: workingId,
      candidate_id: candidateValue.candidate_id,
      source_url: candidateValue.url,
      title: candidateValue.title,
      extraction_status: 'complete',
      extraction_issues: [],
      requires_review: false,
      requires_choices: false,
    },
  } as ShisoObservation;
}

function importIncomplete(candidateValue: ShisoRecipeDiscoveryCandidate): ShisoObservation {
  return {
    ok: true,
    tool: 'import_recipe',
    summary: `Imported "${candidateValue.title}" as an incomplete UNSAVED working recipe requiring review.`,
    data: {
      imported: true,
      saved: false,
      status: 'incomplete',
      working_recipe_id: 'wr-incomplete',
      candidate_id: candidateValue.candidate_id,
      source_url: candidateValue.url,
      title: candidateValue.title,
      extraction_status: 'incomplete',
      extraction_issues: ['No cooking instructions were extracted.'],
      requires_review: true,
    },
  } as ShisoObservation;
}

function importFailure(code: string, message: string): ShisoObservation {
  return { ok: false, tool: 'import_recipe', code, message } as ShisoObservation;
}

function saveObservation(): ShisoObservation {
  return {
    ok: true,
    tool: 'save_working_recipe',
    summary: 'Recipe saved successfully to the Vault.',
    data: { saved: true, message: 'Recipe saved successfully to the Vault.' },
  } as ShisoObservation;
}

async function runWorkflow(options: {
  readonly objectiveMessage?: string;
  readonly execute: (args: ShisoToolArgs) => Promise<ShisoObservation>;
  readonly resume?: unknown;
  readonly history?: readonly ShisoRecipeDiscoveryWorkflowObservation[];
  readonly tools?: readonly string[];
}) {
  const obj = objective(options.objectiveMessage);
  return runShisoRecipeDiscoveryWorkflow({
    objective: obj,
    restrictions: classifyTurnRestrictions(obj.original_message),
    availableTools: options.tools ?? ['discover_recipes', 'import_recipe', 'save_working_recipe'],
    ...(options.resume !== undefined ? { resume: options.resume } : {}),
    history: options.history ?? [],
    execute: options.execute,
  });
}

describe('KCI-01-F4 source recovery and attempt persistence contracts', () => {
  it('builds one bounded refined query preserving author/dish while excluding rejected source domains', () => {
    const obj = objective();
    let progress = progressAfterDiscovery([A1, A2], emptyShisoRecipeDiscoveryProgress(), {
      query: 'recipe by Bobby Flay',
    });
    progress = progressAfterAttempt({
      candidate_id: A1.candidate_id,
      url: A1.url,
      source_name: A1.source_name,
      outcome: 'source_blocked',
      code: 'recipe_source_blocked',
      message: 'HTTP 403 bot protection.',
    }, progress);
    progress = progressAfterAttempt({
      candidate_id: A2.candidate_id,
      url: A2.url,
      source_name: A2.source_name,
      outcome: 'incomplete_extraction',
    }, progress);
    expect(rejectedRecipeDiscoverySourceNames(progress)).toEqual(['source-a.test']);
    const refined = buildRefinedRecipeDiscoveryQuery(obj, progress);
    expect(refined).toContain('Bobby Flay');
    expect(refined).toContain('-site:source-a.test');
    expect(refined.length).toBeLessThanOrEqual(500);
    expect(refined).not.toBe('recipe by Bobby Flay');

    const longObj = objective(`Search the web for a recipe by Bobby Flay, pick a random one and import to Vault. ${'extra '.repeat(120)}`);
    const longRefined = buildRefinedRecipeDiscoveryQuery(longObj, progress);
    expect(longRefined.length).toBeLessThanOrEqual(500);
    expect(longRefined).toContain('Bobby Flay');
  });

  it('persists candidate attempts/outcomes with v2 progress, replaces retries and migrates v1 progress', () => {
    let progress = progressAfterDiscovery([A1, A2], emptyShisoRecipeDiscoveryProgress(), {
      query: 'recipe by Bobby Flay',
    });
    progress = progressAfterAttempt({
      candidate_id: A1.candidate_id,
      url: A1.url,
      source_name: A1.source_name,
      outcome: 'provider_failure',
      code: 'recipe_provider_failure',
      message: 'Transient provider failure.',
    }, progress);
    progress = progressAfterAttempt({
      candidate_id: A1.candidate_id,
      url: A1.url,
      source_name: A1.source_name,
      outcome: 'imported',
      code: 'complete',
    }, progress);
    progress = progressAfterImport('wr-1', progress, { extraction: 'complete' });
    const parsed = parseShisoRecipeDiscoveryProgress(progress);
    expect(parsed).toEqual(progress);
    expect(parsed?.attempts).toHaveLength(1);
    expect(parsed?.attempts[0]).toMatchObject({ candidate_id: A1.candidate_id, outcome: 'imported' });
    expect(parsed?.imported).toBe(true);
    expect(parsed?.imported_extraction).toBeUndefined();

    const incomplete = progressAfterImport('wr-2', progressAfterDiscovery([A2], emptyShisoRecipeDiscoveryProgress()), { extraction: 'incomplete' });
    expect(parseShisoRecipeDiscoveryProgress(incomplete)?.imported_extraction).toBe('incomplete');

    const v1 = {
      version: 'shiso_recipe_discovery_progress_v1',
      discovered: true,
      candidates: [A1],
      imported: false,
    };
    expect(parseShisoRecipeDiscoveryProgress(v1)).toMatchObject({
      version: 'shiso_recipe_discovery_progress_v2',
      discovered: true,
      candidates: [A1],
      attempts: [],
      discovery_queries: [],
      refinement_rounds: 0,
    });
    expect(parseShisoRecipeDiscoveryProgress({
      ...progress,
      attempts: [{ ...progress.attempts[0], outcome: 'invented' }],
    })).toBeUndefined();
  });

  it('prefers source diversity among remaining cited candidates and skips exact rejected URLs', () => {
    const attempts = [{
      candidate_id: A1.candidate_id,
      url: A1.url,
      source_name: A1.source_name,
      outcome: 'source_blocked' as const,
      code: 'recipe_source_blocked',
    }];
    expect(selectRecipeDiscoveryCandidate([A1, A2, B1], new Set([A1.candidate_id]), { attempts })).toEqual(B1);
    expect(selectRecipeDiscoveryCandidate([A1, A2], new Set([A1.candidate_id]), { attempts })).toEqual(A2);
    expect(selectRecipeDiscoveryCandidate([A1, B1], new Set(), {
      attemptedUrls: new Set([A1.url]),
      attempts: [],
    })).toEqual(B1);
    // Explicit random selection remains among eligible cited candidates.
    const picks = new Set<string>();
    for (const value of [0, 0.5, 0.99]) {
      picks.add(selectRecipeDiscoveryCandidate([A1, B1], new Set(), {
        random: true,
        randomValue: () => value,
      })!.candidate_id);
    }
    expect(picks).toEqual(new Set([A1.candidate_id, B1.candidate_id]));
  });
});

describe('KCI-01-F4 bounded automatic fallback and recovery workflow', () => {
  it('imports a successful alternative publisher after the primary publisher is blocked', async () => {
    const calls: ShisoToolArgs[] = [];
    const outcome = await runWorkflow({
      objectiveMessage: 'Find a Bobby Flay recipe online and import to Vault.',
      execute: async (args) => {
        calls.push(args);
        if (args.tool === 'discover_recipes') {
          return args.query.includes('-site:source-a.test')
            ? discoveryObservation(args.query, [B1])
            : discoveryObservation(args.query, [A1, A2]);
        }
        if (args.tool === 'import_recipe' && args.candidate_id === A1.candidate_id) {
          return importFailure('recipe_source_blocked', 'HTTP 403 bot protection.');
        }
        if (args.tool === 'import_recipe' && args.candidate_id === B1.candidate_id) {
          return importComplete(B1, 'wr-alternative');
        }
        if (args.tool === 'save_working_recipe') return saveObservation();
        throw new Error(`unexpected tool/candidate: ${JSON.stringify(args)}`);
      },
    });

    expect(outcome.completed).toBe(true);
    expect(outcome.progress.imported_working_recipe_id).toBe('wr-alternative');
    const discoveries = calls.filter((entry) => entry.tool === 'discover_recipes');
    expect(discoveries).toHaveLength(2);
    expect((discoveries[1] as Extract<ShisoToolArgs, { tool: 'discover_recipes' }>).query)
      .toContain('-site:source-a.test');
    const imports = calls.filter((entry) => entry.tool === 'import_recipe') as Array<Extract<ShisoToolArgs, { tool: 'import_recipe' }>>;
    expect(imports.map((entry) => entry.candidate_id)).toEqual([A1.candidate_id, B1.candidate_id]);
    expect(outcome.progress.attempts.map((entry) => entry.outcome)).toEqual(['source_blocked', 'imported']);
  });

  it('records a failed initial provider search in resumable query-budget progress', async () => {
    const calls: ShisoToolArgs[] = [];
    const outcome = await runWorkflow({
      execute: async (args) => {
        calls.push(args);
        return { ok: false, tool: args.tool, code: 'recipe_provider_failure', message: 'Search provider unavailable.' } as ShisoObservation;
      },
    });

    expect(outcome.completed).toBe(false);
    expect(calls).toHaveLength(1);
    expect(outcome.progress.discovery_queries).toEqual([
      (calls[0] as Extract<ShisoToolArgs, { tool: 'discover_recipes' }>).query,
    ]);
  });

  it('exhausts initial and failed alternative searches, resumes, and makes no third provider call', async () => {
    const firstCalls: ShisoToolArgs[] = [];
    const first = await runWorkflow({
      execute: async (args) => {
        firstCalls.push(args);
        if (args.tool === 'discover_recipes') {
          if (args.query.includes('-site:source-a.test')) {
            return { ok: false, tool: 'discover_recipes', code: 'recipe_provider_failure', message: 'Alternative search failed.' } as ShisoObservation;
          }
          return discoveryObservation(args.query, [A1, A2]);
        }
        if (args.tool === 'import_recipe') return importFailure('recipe_source_blocked', 'HTTP 403 bot protection.');
        throw new Error('unexpected tool');
      },
    });
    expect(first.completed).toBe(false);
    expect(firstCalls.filter((entry) => entry.tool === 'discover_recipes')).toHaveLength(2);
    expect(first.progress.discovery_queries).toHaveLength(2);
    expect(first.progress.discovery_queries[1]).toContain('-site:source-a.test');
    expect(first.progress.attempts.map((entry) => entry.outcome)).toEqual(['source_blocked', 'source_blocked']);

    const resumedCalls: ShisoToolArgs[] = [];
    const resumed = await runWorkflow({
      resume: first.progress,
      execute: async (args) => {
        resumedCalls.push(args);
        if (args.tool === 'discover_recipes') {
          return discoveryObservation(args.query, [B1]);
        }
        if (args.tool === 'import_recipe') return importFailure('recipe_source_blocked', 'HTTP 403 bot protection.');
        throw new Error('unexpected tool');
      },
    });
    expect(resumed.completed).toBe(false);
    expect(resumedCalls.filter((entry) => entry.tool === 'discover_recipes')).toHaveLength(0);
    expect(resumed.progress.discovery_queries).toHaveLength(2);
    expect(firstCalls.filter((entry) => entry.tool === 'discover_recipes').length
      + resumedCalls.filter((entry) => entry.tool === 'discover_recipes').length).toBe(2);
  });

  it('automatically falls back across blocked, unavailable, unsupported and incomplete candidates, prefers diverse sources, and saves only the complete verified recipe', async () => {
    const calls: ShisoToolArgs[] = [];
    const outcome = await runWorkflow({
      objectiveMessage: 'Search the web for a recipe by Bobby Flay and import to Vault.',
      execute: async (args) => {
        calls.push(args);
        if (args.tool === 'discover_recipes') return discoveryObservation(args.query, [A1, A2, B1]);
        if (args.tool === 'import_recipe') {
          if (args.candidate_id === A1.candidate_id) return importFailure('recipe_source_blocked', 'HTTP 403 bot protection.');
          if (args.candidate_id === A2.candidate_id) return importIncomplete(A2);
          if (args.candidate_id === B1.candidate_id) return importComplete(B1, 'wr-3');
          throw new Error('unexpected candidate');
        }
        if (args.tool === 'save_working_recipe') return saveObservation();
        throw new Error('unexpected tool');
      },
    });
    expect(outcome.completed).toBe(true);
    const imports = calls.filter((entry) => entry.tool === 'import_recipe') as Array<Extract<ShisoToolArgs, { tool: 'import_recipe' }>>;
    // After source-a.test fails, source-b.test is preferred before the second
    // source-a candidate; A2 is not blindly retried.
    expect(imports.map((entry) => entry.candidate_id)).toEqual([A1.candidate_id, B1.candidate_id]);
    expect(calls.filter((entry) => entry.tool === 'save_working_recipe')).toHaveLength(1);
    expect(outcome.progress.imported).toBe(true);
    expect(outcome.progress.imported_working_recipe_id).toBe('wr-3');
    expect(outcome.progress.attempts.map((attempt) => [attempt.candidate_id, attempt.outcome])).toEqual([
      [A1.candidate_id, 'source_blocked'],
      [B1.candidate_id, 'imported'],
    ]);
    expect(outcome.message).toMatch(/Recipe saved successfully to the Vault/);
  });

  it('treats unavailable, unsupported and incomplete candidate outcomes as recoverable failures and falls back to a complete recipe before authorizing save', async () => {
    const unavailable = candidate(21, 'source-unavailable.test');
    const unsupported = candidate(22, 'source-unsupported.test');
    const partial = candidate(23, 'source-partial.test');
    const complete = candidate(24, 'source-complete.test');
    const calls: ShisoToolArgs[] = [];
    const outcome = await runWorkflow({
      objectiveMessage: 'Find a Gordon Ramsay chicken recipe online and import it to Vault.',
      execute: async (args) => {
        calls.push(args);
        if (args.tool === 'discover_recipes') {
          return discoveryObservation(args.query, [unavailable, unsupported, partial, complete]);
        }
        if (args.tool === 'import_recipe') {
          if (args.candidate_id === unavailable.candidate_id) {
            return importFailure('recipe_source_unavailable', 'The recipe website timed out and could not be reached.');
          }
          if (args.candidate_id === unsupported.candidate_id) {
            return importFailure('recipe_source_unsupported', 'We could not extract a usable recipe from this page structure.');
          }
          if (args.candidate_id === partial.candidate_id) return importIncomplete(partial);
          if (args.candidate_id === complete.candidate_id) return importComplete(complete, 'wr-complete');
        }
        if (args.tool === 'save_working_recipe') return saveObservation();
        throw new Error('unexpected tool');
      },
    });
    expect(outcome.completed).toBe(true);
    expect(calls.filter((entry) => entry.tool === 'import_recipe')).toHaveLength(4);
    expect(calls.filter((entry) => entry.tool === 'save_working_recipe')).toHaveLength(1);
    expect(outcome.progress.attempts.map((attempt) => attempt.outcome)).toEqual([
      'source_unavailable',
      'unsupported_page',
      'incomplete_extraction',
      'imported',
    ]);
    expect(outcome.progress.imported_working_recipe_id).toBe('wr-complete');
    expect(outcome.progress.saved).toBe(true);
  });

  it('persists exhaustion outcomes and on explicit retry performs one refined discovery without repeating rejected candidates/sources', async () => {
    const firstCalls: ShisoToolArgs[] = [];
    const first = await runWorkflow({
      execute: async (args) => {
        firstCalls.push(args);
        if (args.tool === 'discover_recipes') return discoveryObservation(args.query, [A1, B1]);
        if (args.tool === 'import_recipe') return importFailure('recipe_source_blocked', 'HTTP 403 bot protection.');
        if (args.tool === 'save_working_recipe') return saveObservation();
        throw new Error('unexpected tool');
      },
    });
    expect(first.completed).toBe(false);
    expect(firstCalls.filter((entry) => entry.tool === 'discover_recipes')).toHaveLength(1);
    expect(firstCalls.filter((entry) => entry.tool === 'import_recipe')).toHaveLength(2);
    expect(first.progress.attempts).toHaveLength(2);
    expect(first.progress.attempts.every((attempt) => attempt.outcome === 'source_blocked')).toBe(true);
    expect(first.progress.refinement_rounds).toBe(0);

    const retryCalls: ShisoToolArgs[] = [];
    const retry = await runWorkflow({
      resume: first.progress,
      execute: async (args) => {
        retryCalls.push(args);
        if (args.tool === 'discover_recipes') {
          // Refined discovery may repeat rejected URLs/sources; only a fresh
          // publisher candidate is eligible for import.
          return discoveryObservation(args.query, [A1, B1, C1]);
        }
        if (args.tool === 'import_recipe' && args.candidate_id === C1.candidate_id) {
          return importComplete(C1, 'wr-b');
        }
        if (args.tool === 'save_working_recipe') return saveObservation();
        throw new Error(`rejected source/candidate was repeated: ${JSON.stringify(args)}`);
      },
    });
    expect(retry.completed).toBe(true);
    const refinedDiscoveries = retryCalls.filter((entry) => entry.tool === 'discover_recipes') as Array<Extract<ShisoToolArgs, { tool: 'discover_recipes' }>>;
    expect(refinedDiscoveries).toHaveLength(1);
    expect(refinedDiscoveries[0]!.query).toContain('Bobby Flay');
    expect(refinedDiscoveries[0]!.query).toContain('-site:source-a.test');
    expect(refinedDiscoveries[0]!.query.length).toBeLessThanOrEqual(500);
    const retryImports = retryCalls.filter((entry) => entry.tool === 'import_recipe') as Array<Extract<ShisoToolArgs, { tool: 'import_recipe' }>>;
    expect(retryImports.map((entry) => entry.candidate_id)).toEqual([C1.candidate_id]);
    expect(retryCalls.filter((entry) => entry.tool === 'save_working_recipe')).toHaveLength(1);
    expect(retry.progress.attempts).toHaveLength(3);
    expect(retry.progress.refinement_rounds).toBe(1);

    // Re-invoking the completed progress never repeats discovery, import or Save.
    const thirdCalls: ShisoToolArgs[] = [];
    const third = await runWorkflow({
      resume: retry.progress,
      execute: async (args) => {
        thirdCalls.push(args);
        throw new Error('completed progress must not repeat mutations');
      },
    });
    expect(third.completed).toBe(true);
    expect(thirdCalls).toEqual([]);
    expect(third.progress.saved).toBe(true);
    expect(third.message).toMatch(/already confirmed|no duplicate save/i);
  });

  it('exhausts a refined round that yields no new eligible candidates and never repeats rejected sources', async () => {
    const firstCalls: ShisoToolArgs[] = [];
    const first = await runWorkflow({
      execute: async (args) => {
        firstCalls.push(args);
        if (args.tool === 'discover_recipes') return discoveryObservation(args.query, [A1]);
        if (args.tool === 'import_recipe') return importFailure('recipe_author_mismatch', 'Different author.');
        if (args.tool === 'save_working_recipe') return saveObservation();
        throw new Error('unexpected tool');
      },
    });
    expect(first.progress.attempts.map((attempt) => attempt.outcome)).toEqual(['author_mismatch']);

    const retryCalls: ShisoToolArgs[] = [];
    const retry = await runWorkflow({
      resume: first.progress,
      execute: async (args) => {
        retryCalls.push(args);
        if (args.tool === 'discover_recipes') {
          return discoveryObservation(args.query, [A1, candidate(8, 'source-a.test')]);
        }
        throw new Error('no rejected candidate should be imported');
      },
    });
    expect(retry.completed).toBe(false);
    expect(retryCalls.filter((entry) => entry.tool === 'discover_recipes')).toHaveLength(1);
    expect(retryCalls.filter((entry) => entry.tool === 'import_recipe')).toHaveLength(0);
    expect(retry.progress.refinement_rounds).toBe(1);
    expect(retry.message).toMatch(/Refined discovery was attempted and produced no additional eligible candidate/);

    const thirdCalls: ShisoToolArgs[] = [];
    const third = await runWorkflow({
      resume: retry.progress,
      execute: async (args) => {
        thirdCalls.push(args);
        if (args.tool === 'discover_recipes') return discoveryObservation(args.query, [A1, A2, B1]);
        if (args.tool === 'import_recipe') return importComplete(A2, 'wr-a2');
        if (args.tool === 'save_working_recipe') return saveObservation();
        throw new Error('unexpected tool');
      },
    });
    expect(third.completed).toBe(false);
    expect(thirdCalls).toEqual([]);
    expect(third.message).toMatch(/No further automatic retry or refined discovery is available/);
  });

  it('retries a transient provider failure on the same candidate without duplicating discovery', async () => {
    const firstCalls: ShisoToolArgs[] = [];
    const first = await runWorkflow({
      execute: async (args) => {
        firstCalls.push(args);
        if (args.tool === 'discover_recipes') return discoveryObservation(args.query, [A1]);
        if (args.tool === 'import_recipe') return importFailure('recipe_provider_failure', 'The extraction provider failed.');
        if (args.tool === 'save_working_recipe') return saveObservation();
        throw new Error('unexpected tool');
      },
    });
    expect(first.completed).toBe(false);
    expect(first.progress.attempts[0]?.outcome).toBe('provider_failure');

    const retryCalls: ShisoToolArgs[] = [];
    const retry = await runWorkflow({
      resume: first.progress,
      execute: async (args) => {
        retryCalls.push(args);
        if (args.tool === 'import_recipe' && args.candidate_id === A1.candidate_id) return importComplete(A1, 'wr-a1');
        if (args.tool === 'save_working_recipe') return saveObservation();
        throw new Error('unexpected tool/discovery');
      },
    });
    expect(retry.completed).toBe(true);
    expect(retryCalls.filter((entry) => entry.tool === 'discover_recipes')).toHaveLength(0);
    expect(retryCalls.filter((entry) => entry.tool === 'import_recipe').map((entry) => (entry as { candidate_id?: string }).candidate_id))
      .toEqual([A1.candidate_id]);
  });

  it('preserves an incomplete direct URL manual import for deliberate review but refuses automatic save', async () => {
    const calls: ShisoToolArgs[] = [];
    const outcome = await runWorkflow({
      objectiveMessage: 'Import this recipe and save it to Vault: https://source-c.test/recipes/manual',
      execute: async (args) => {
        calls.push(args);
        if (args.tool === 'import_recipe' && args.url === 'https://source-c.test/recipes/manual') return importIncomplete(C1);
        if (args.tool === 'save_working_recipe') return saveObservation();
        throw new Error('unexpected tool');
      },
    });
    expect(outcome.completed).toBe(false);
    expect(outcome.stage).toBe('save');
    expect(outcome.failureCode).toBe('import_review_required');
    expect(outcome.progress.imported).toBe(true);
    expect(outcome.progress.imported_extraction).toBe('incomplete');
    expect(calls.filter((entry) => entry.tool === 'save_working_recipe')).toHaveLength(0);
    expect(outcome.message).toMatch(/INCOMPLETE/i);
    expect(outcome.message).toMatch(/Nothing was saved/i);
  });
});
