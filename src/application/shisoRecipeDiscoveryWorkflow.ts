/**
 * KCI-01-F3 — authoritative application-owned recipe discovery/import workflow.
 *
 * The validated objective owns WHAT must happen; the mounted application ports
 * own HOW it executes (real discovery transport, existing Recipe Grabber import,
 * existing working recipe and canonical Vault save authority). The model may
 * interpret intent and choose a candidate through valid tool requests, but it
 * is never required to coordinate, complete or truthfully report the workflow.
 *
 * This module performs no network, filesystem or persistence operation itself;
 * every capability call goes through `execute` (the existing closed tool
 * executor), and every result in the report is an actual observation receipt.
 */

import type {
  ShisoObservation,
  ShisoRecipeDiscoveryCandidate,
  ShisoToolArgs,
} from '../core/shiso/protocol';
import {
  requestsRandomRecipeSelection,
  type ShisoRecipeDiscoveryObjective,
} from '../core/shiso/recipeDiscoveryIntent';
import type { ShisoTurnRestrictions } from '../core/shiso/turnRestrictions';
import {
  buildRecipeDiscoveryQuery,
  emptyShisoRecipeDiscoveryProgress,
  parseShisoRecipeDiscoveryProgress,
  progressAfterDiscovery,
  progressAfterImport,
  recipeDiscoveryCandidatesFromObservation,
  recipeDiscoveryDirectUrl,
  recipeDiscoverySaveAuthorized,
  resolveRecipeDiscoveryQuery,
  selectRecipeDiscoveryCandidate,
  type ShisoRecipeDiscoveryProgress,
} from '../core/shiso/recipeDiscoveryWorkflow';

export const RECIPE_DISCOVERY_WORKFLOW_VERSION = 'shiso_recipe_discovery_workflow_v1' as const;

export interface ShisoRecipeDiscoveryWorkflowObservation {
  readonly args: ShisoToolArgs;
  readonly observation: ShisoObservation;
}

export interface ShisoRecipeDiscoveryWorkflowOutcome {
  readonly version: typeof RECIPE_DISCOVERY_WORKFLOW_VERSION;
  readonly completed: boolean;
  readonly cancelled?: boolean;
  readonly missingCapability?: boolean;
  readonly stage: 'discovery' | 'import' | 'save' | 'complete';
  readonly progress: ShisoRecipeDiscoveryProgress;
  readonly message: string;
  readonly failureCode?: string;
  /** All actual workflow observations considered (history + new executions). */
  readonly observations: readonly ShisoRecipeDiscoveryWorkflowObservation[];
}

export async function runShisoRecipeDiscoveryWorkflow(args: {
  readonly objective: ShisoRecipeDiscoveryObjective;
  readonly restrictions: ShisoTurnRestrictions;
  readonly availableTools: readonly string[];
  /** Dynamic port check for tools whose availability changes during the turn. */
  readonly capabilityAvailable?: (tool: 'discover_recipes' | 'import_recipe' | 'save_working_recipe') => boolean;
  readonly resume?: unknown;
  readonly history: readonly ShisoRecipeDiscoveryWorkflowObservation[];
  readonly execute: (args: ShisoToolArgs) => Promise<ShisoObservation>;
  readonly signal?: AbortSignal;
  readonly modelQueryHint?: unknown;
  /** Application live check: the resumed imported working recipe still exists. */
  readonly workingRecipeAvailable?: () => boolean;
}): Promise<ShisoRecipeDiscoveryWorkflowOutcome> {
  const objective = args.objective;
  const capabilityAvailable = (
    tool: 'discover_recipes' | 'import_recipe' | 'save_working_recipe',
  ): boolean => args.capabilityAvailable !== undefined
    ? args.capabilityAvailable(tool)
    : args.availableTools.includes(tool);
  const executed: ShisoRecipeDiscoveryWorkflowObservation[] = [];
  let progress: ShisoRecipeDiscoveryProgress =
    parseShisoRecipeDiscoveryProgress(args.resume) ?? emptyShisoRecipeDiscoveryProgress();

  if (
    progress.imported
    && args.workingRecipeAvailable !== undefined
    && args.workingRecipeAvailable() !== true
  ) {
    progress = Object.freeze({
      ...progress,
      imported: false,
      imported_working_recipe_id: undefined,
    });
  }

  const allHistory: ShisoRecipeDiscoveryWorkflowObservation[] = [...args.history];
  const workflowHistory = (): readonly ShisoRecipeDiscoveryWorkflowObservation[] =>
    [...allHistory, ...executed].filter((entry) =>
      entry.args.tool === 'discover_recipes'
      || entry.args.tool === 'import_recipe'
      || entry.args.tool === 'save_working_recipe');

  const observations = (): readonly ShisoRecipeDiscoveryWorkflowObservation[] =>
    [...allHistory, ...executed].filter((entry) =>
      entry.args.tool === 'discover_recipes'
      || entry.args.tool === 'import_recipe'
      || entry.args.tool === 'save_working_recipe');

  const observationText = (observation: ShisoObservation): string =>
    observation.ok
      ? observation.summary
      : (observation as Extract<ShisoObservation, { readonly ok: false }>).message;

  const observedReport = (): string => {
    const texts: string[] = [];
    for (const entry of observations()) {
      const text = observationText(entry.observation).trim();
      if (text && !texts.includes(text)) texts.push(text);
    }
    return texts.join('\n\n');
  };

  const aborted = (): boolean => args.signal?.aborted === true;

  const finish = (
    result: Omit<ShisoRecipeDiscoveryWorkflowOutcome, 'version' | 'observations'>,
  ): ShisoRecipeDiscoveryWorkflowOutcome => Object.freeze({
    version: RECIPE_DISCOVERY_WORKFLOW_VERSION,
    ...result,
    observations: Object.freeze([...observations()]),
  });

  const fail = (
    stage: ShisoRecipeDiscoveryWorkflowOutcome['stage'],
    message: string,
    options: { readonly code?: string; readonly missingCapability?: boolean } = {},
  ): ShisoRecipeDiscoveryWorkflowOutcome => {
    const observed = observations().length > 0;
    const text = observed && !message.startsWith('Failed or outstanding observations:')
      ? `Failed or outstanding observations:\n${message}`
      : message;
    return finish({
      completed: false,
      stage,
      progress,
      message: text,
      ...(options.code ? { failureCode: options.code } : {}),
      ...(options.missingCapability ? { missingCapability: true } : {}),
    });
  };

  const cancelled = (): ShisoRecipeDiscoveryWorkflowOutcome => finish({
    completed: false,
    cancelled: true,
    stage: 'discovery',
    progress,
    message: '',
  });

  const runTool = async (toolArgs: ShisoToolArgs): Promise<ShisoObservation | null> => {
    if (aborted()) return null;
    let observation: ShisoObservation;
    try {
      observation = await args.execute(toolArgs);
    } catch {
      observation = {
        ok: false,
        tool: toolArgs.tool,
        code: 'unsupported',
        message: 'That capability could not be completed.',
      } as ShisoObservation;
    }
    executed.push({ args: toolArgs, observation });
    return aborted() ? null : observation;
  };

  // Rehydrate current state from actual observations already executed this turn
  // (for example a valid model tool request before its final reply).
  const priorDiscovery = [...workflowHistory()].reverse().find((entry) => entry.args.tool === 'discover_recipes');
  if (priorDiscovery?.observation.ok) {
    const candidates = recipeDiscoveryCandidatesFromObservation(priorDiscovery.observation);
    if (candidates.length > 0) progress = progressAfterDiscovery(candidates, progress);
  }
  for (const entry of workflowHistory()) {
    if (entry.args.tool !== 'import_recipe' || !entry.observation.ok) continue;
    const workingId = typeof entry.observation.data['working_recipe_id'] === 'string'
      ? entry.observation.data['working_recipe_id'].trim()
      : '';
    if (workingId) progress = progressAfterImport(workingId, progress);
  }

  const latestDiscoveryFailure = [...workflowHistory()]
    .reverse()
    .find((entry) => entry.args.tool === 'discover_recipes' && !entry.observation.ok);

  // 1. Discovery (provider search). The application constructs/validates the
  // query before execution; genuine observed failures are reported, not retried
  // in a loop or replaced with model prose.
  if (objective.intent.requiresDiscovery && !objective.intent.directUrl) {
    if (!progress.discovered) {
      if (latestDiscoveryFailure) {
        const failureObs = latestDiscoveryFailure.observation as Extract<ShisoObservation, { readonly ok: false }>;
        const report = observedReport();
        return fail('discovery', report || failureObs.message, { code: failureObs.code });
      }
      if (!capabilityAvailable('discover_recipes')) {
        return fail(
          'discovery',
          'Web recipe discovery is not available in this SHISO surface. No search or recipe import was performed.',
          { code: 'recipe_discovery_unavailable', missingCapability: true },
        );
      }
      let query = resolveRecipeDiscoveryQuery(objective, args.modelQueryHint);
      if (!query) query = buildRecipeDiscoveryQuery(objective);
      if (!query) {
        return fail(
          'discovery',
          'The recipe-discovery request could not be converted into a valid search query. No search or recipe import was performed.',
          { code: 'invalid_arguments' },
        );
      }
      const discovery = await runTool({ tool: 'discover_recipes', query });
      if (discovery === null) return cancelled();
      if (!discovery.ok) {
        const failureObs = discovery as Extract<ShisoObservation, { readonly ok: false }>;
        return fail(
          'discovery',
          observedReport() || failureObs.message,
          { code: failureObs.code },
        );
      }
      const candidates = recipeDiscoveryCandidatesFromObservation(discovery);
      if (candidates.length === 0) {
        return fail(
          'discovery',
          'The discovery operation returned no valid provider-cited recipe candidates. No recipe was imported or saved.',
          { code: 'no_recipe_candidates' },
        );
      }
      progress = progressAfterDiscovery(candidates, progress);
    }
    if (!objective.intent.requiresImport) {
      const report = observedReport()
        || `Found ${progress.candidates.length} provider-cited recipe page candidate${progress.candidates.length === 1 ? '' : 's'}. These are search candidates only — no page has been extracted, imported or saved.`;
      return finish({
        completed: true,
        stage: 'complete',
        progress,
        message: report,
      });
    }
  }

  // 2. Import through the existing Recipe Grabber / working-recipe port.
  if (objective.intent.requiresImport && !progress.imported) {
    let importObservation: ShisoObservation | null = null;

    const tryImport = async (target: ShisoToolArgs): Promise<ShisoObservation | null> => {
      const result = await runTool(target);
      if (result === null) return null;
      importObservation = result;
      if (result.ok) {
        const workingId = typeof result.data['working_recipe_id'] === 'string'
          ? result.data['working_recipe_id'].trim()
          : '';
        if (workingId) progress = progressAfterImport(workingId, progress);
      }
      return result;
    };

    const directTarget: { readonly candidate_id?: string; readonly url?: string } | undefined =
      objective.import_target ?? (objective.intent.directUrl
        ? (() => {
            const url = recipeDiscoveryDirectUrl(objective);
            return url ? { url } : undefined;
          })()
        : undefined);

    if (directTarget !== undefined) {
      if (!capabilityAvailable('import_recipe')) {
        return fail(
          'import',
          'Recipe import is not available on this SHISO surface. Nothing was imported or saved.',
          { code: 'recipe_import_unavailable', missingCapability: true },
        );
      }
      const targetArgs: ShisoToolArgs = directTarget.candidate_id
        ? { tool: 'import_recipe', candidate_id: directTarget.candidate_id }
        : directTarget.url
          ? { tool: 'import_recipe', url: directTarget.url }
          : { tool: 'import_recipe' };
      const targetRecord = targetArgs as unknown as { readonly candidate_id?: string; readonly url?: string };
      if (targetRecord.candidate_id === undefined && targetRecord.url === undefined) {
        return fail(
          'import',
          'The requested recipe import target could not be validated. Nothing was imported or saved.',
          { code: 'invalid_arguments' },
        );
      }
      const priorSameTarget = [...workflowHistory()].reverse().find((entry) => {
        if (entry.args.tool !== 'import_recipe') return false;
        const priorRecord = entry.args as unknown as { readonly candidate_id?: string; readonly url?: string };
        return (targetRecord.candidate_id !== undefined && priorRecord.candidate_id === targetRecord.candidate_id)
          || (targetRecord.url !== undefined && priorRecord.url === targetRecord.url);
      });
      if (priorSameTarget) {
        if (priorSameTarget.observation.ok) {
          // Already imported successfully; the loop above updated progress.
        } else {
          return fail(
            'import',
            observedReport()
              || (priorSameTarget.observation as Extract<ShisoObservation, { readonly ok: false }>).message,
            { code: (priorSameTarget.observation as Extract<ShisoObservation, { readonly ok: false }>).code },
          );
        }
      } else {
        const result = await tryImport(targetArgs);
        if (result === null) return cancelled();
        if (!result.ok) {
          const failureObs = result as Extract<ShisoObservation, { readonly ok: false }>;
          return fail('import', observedReport() || failureObs.message, { code: failureObs.code });
        }
      }
    } else {
      if (!capabilityAvailable('import_recipe')) {
        return fail(
          'import',
          'Recipe import is not available on this SHISO surface. Nothing was imported or saved.',
          { code: 'recipe_import_unavailable', missingCapability: true },
        );
      }
      const candidates = progress.candidates;
      if (candidates.length === 0) {
        return fail(
          'import',
          'No validated recipe candidates are available to import. No working recipe was created and nothing was saved.',
          { code: 'no_recipe_candidates' },
        );
      }
      const attemptedCandidateIds = new Set<string>();
      for (const entry of workflowHistory()) {
        if (entry.args.tool !== 'import_recipe') continue;
        const priorArgs = entry.args as unknown as { readonly candidate_id?: string };
        const candidateId = priorArgs.candidate_id
          ?? (entry.observation.ok && typeof entry.observation.data['candidate_id'] === 'string'
            ? entry.observation.data['candidate_id']
            : undefined);
        if (candidateId) attemptedCandidateIds.add(candidateId);
      }
      const randomSelection = objective.random_selection === true
        || requestsRandomRecipeSelection(objective.original_message);
      let lastImportFailure: Extract<ShisoObservation, { readonly ok: false }> | null = null;
      while (true) {
        const candidate = selectRecipeDiscoveryCandidate(candidates, attemptedCandidateIds, {
          random: randomSelection,
        });
        if (candidate === null) break;
        attemptedCandidateIds.add(candidate.candidate_id);
        const result = await tryImport({ tool: 'import_recipe', candidate_id: candidate.candidate_id });
        if (result === null) return cancelled();
        if (result.ok) break;
        const failureObs = result as Extract<ShisoObservation, { readonly ok: false }>;
        lastImportFailure = failureObs;
        // A different author/missing-author evidence is deterministic and does
        // not spend another extraction call: try the next validated candidate.
        if (failureObs.code !== 'recipe_author_mismatch' && failureObs.code !== 'recipe_author_unverified') {
          break;
        }
      }
      if (!progress.imported) {
        const failureMessage = lastImportFailure?.message
          ?? 'No validated recipe candidate could be imported. No working recipe was created and nothing was saved.';
        return fail(
          'import',
          observedReport() || failureMessage,
          { code: lastImportFailure?.code ?? 'recipe_import_unavailable' },
        );
      }
    }

    if (!progress.imported) {
      const failureObs = importObservation as Extract<ShisoObservation, { readonly ok: false }> | null;
      return fail(
        'import',
        observedReport()
          || failureObs?.message
          || 'The recipe import did not populate an unsaved working recipe. Nothing was imported or saved.',
        { code: failureObs?.code ?? 'recipe_import_unavailable' },
      );
    }
  }

  // 3. Canonical Save only from the objective's explicit owner authorization and
  // only through the existing save capability/working-recipe authority.
  let saveObservation: ShisoObservation | null = null;
  if (objective.intent.requiresImport && objective.intent.saveToVault) {
    const saveAllowed = recipeDiscoverySaveAuthorized(objective, args.restrictions);
    if (!saveAllowed) {
      return fail(
        'save',
        `The recipe was imported into an UNSAVED working recipe, but the current instruction prohibits saving. Nothing was saved.`,
        { code: 'operation_prohibited' },
      );
    }
    const history = workflowHistory();
    let importIndex = -1;
    for (let index = history.length - 1; index >= 0; index -= 1) {
      if (history[index]!.args.tool === 'import_recipe' && history[index]!.observation.ok) {
        importIndex = index;
        break;
      }
    }
    const saveHistory = importIndex >= 0 ? history.slice(importIndex + 1) : history;
    const priorSave = [...saveHistory].reverse().find((entry) => entry.args.tool === 'save_working_recipe');
    if (priorSave) {
      if (priorSave.observation.ok && priorSave.observation.data['saved'] === true) {
        saveObservation = priorSave.observation;
      } else {
        const failureObs = priorSave.observation.ok
          ? null
          : priorSave.observation as Extract<ShisoObservation, { readonly ok: false }>;
        return fail(
          'save',
          observedReport()
            || failureObs?.message
            || 'The Vault save did not confirm persistence. Nothing was saved.',
          { code: failureObs?.code ?? 'save_unavailable' },
        );
      }
    } else {
      if (!capabilityAvailable('save_working_recipe')) {
        return fail(
          'save',
          'The recipe is in an UNSAVED working recipe, but the canonical Vault save capability is not available on this surface. Nothing was saved.',
          { code: 'save_unavailable', missingCapability: true },
        );
      }
      const saved = await runTool({ tool: 'save_working_recipe' });
      if (saved === null) return cancelled();
      saveObservation = saved;
      if (!saved.ok) {
        const failureObs = saved as Extract<ShisoObservation, { readonly ok: false }>;
        return fail('save', observedReport() || failureObs.message, { code: failureObs.code });
      }
      if (saved.data['saved'] !== true) {
        return fail(
          'save',
          observedReport() || 'The Vault save did not confirm persistence. Nothing was saved.',
          { code: 'save_unavailable' },
        );
      }
    }
  }

  // 4. Report actual receipts only.
  const report = observedReport();
  if (saveObservation !== null) {
    return finish({
      completed: true,
      stage: 'complete',
      progress,
      message: report || observationText(saveObservation),
    });
  }
  if (progress.imported) {
    return finish({
      completed: true,
      stage: 'complete',
      progress,
      message: report || 'Imported the recipe into an UNSAVED working recipe. Nothing has been saved to the Vault.',
    });
  }
  if (progress.discovered) {
    return finish({
      completed: true,
      stage: 'complete',
      progress,
      message: report || `Found ${progress.candidates.length} provider-cited recipe page candidate${progress.candidates.length === 1 ? '' : 's'}.`,
    });
  }
  return fail(
    'discovery',
    'The recipe-discovery objective could not be completed. No search, candidate, recipe import or Vault write was performed.',
    { code: 'recipe_discovery_unavailable' },
  );
}
