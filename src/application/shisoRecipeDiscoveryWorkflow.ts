/**
 * KCI-01-F3/F4 — authoritative application-owned recipe discovery/import workflow.
 *
 * The validated objective owns WHAT must happen; the mounted application ports
 * own HOW it executes (real discovery transport, existing Recipe Grabber import,
 * existing working recipe and canonical Vault save authority). The model may
 * interpret intent and choose a candidate through valid tool requests, but it
 * is never required to coordinate, complete or truthfully report the workflow.
 *
 * KCI-01-F4 adds bounded automatic candidate fallback, persisted per-candidate
 * attempt outcomes across retries, source-diverse selection and one bounded
 * refined discovery round when an explicit retry has exhausted cited leads.
 * Every result in the report is an actual observation receipt.
 */

import {
  SHISO_LIMITS,
  type ShisoObservation,
  type ShisoRecipeDiscoveryCandidate,
  type ShisoToolArgs,
} from '../core/shiso/protocol';
import {
  requestsRandomRecipeSelection,
  type ShisoRecipeDiscoveryObjective,
} from '../core/shiso/recipeDiscoveryIntent';
import type { ShisoTurnRestrictions } from '../core/shiso/turnRestrictions';
import {
  RECIPE_DISCOVERY_MAX_DISCOVERY_QUERIES,
  RECIPE_DISCOVERY_MAX_REFINED_DISCOVERY_ROUNDS,
  buildPublisherDiverseDiscoveryQuery,
  buildRecipeDiscoveryQuery,
  buildRefinedRecipeDiscoveryQuery,
  isSinglePublisherSaturation,
  recipeDiscoveryCandidateDomains,
  emptyShisoRecipeDiscoveryProgress,
  isRetryableRecipeDiscoveryAttemptOutcome,
  parseShisoRecipeDiscoveryProgress,
  progressAfterAttempt,
  progressAfterDiscovery,
  progressAfterImport,
  progressAfterSave,
  recipeDiscoveryCandidatesFromObservation,
  recipeDiscoveryDirectUrl,
  recipeDiscoverySaveAuthorized,
  rejectedRecipeDiscoverySourceNames,
  resolveRecipeDiscoveryQuery,
  selectRecipeDiscoveryCandidate,
  type ShisoRecipeDiscoveryAttempt,
  type ShisoRecipeDiscoveryAttemptOutcome,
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

function urlKey(url: string): string {
  try {
    const parsed = new URL(url.trim());
    parsed.hash = '';
    return parsed.href;
  } catch {
    return '';
  }
}

function sourceNameForUrl(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '').slice(0, 160) || 'web source';
  } catch {
    return 'web source';
  }
}

function boundedAttemptMessage(value: string): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, 280);
}

function observationText(observation: ShisoObservation): string {
  return observation.ok
    ? observation.summary
    : (observation as Extract<ShisoObservation, { readonly ok: false }>).message;
}

function attemptOutcomeFromObservation(
  observation: ShisoObservation | null | undefined,
): ShisoRecipeDiscoveryAttemptOutcome {
  if (observation?.ok) {
    const status = observation.data['extraction_status'];
    const requiresReview = observation.data['requires_review'] === true || observation.data['status'] === 'incomplete';
    return status === 'complete' && !requiresReview ? 'imported' : 'incomplete_extraction';
  }
  if (!observation) return 'import_failed';
  const failure = observation as Extract<ShisoObservation, { readonly ok: false }>;
  const code = typeof failure.code === 'string' ? failure.code : '';
  if (code === 'recipe_author_mismatch') return 'author_mismatch';
  if (code === 'recipe_author_unverified') return 'author_unverified';
  if (code === 'incomplete_extraction' || code === 'import_review_required') return 'incomplete_extraction';
  if (code === 'recipe_source_blocked') return 'source_blocked';
  if (code === 'recipe_source_unavailable') return 'source_unavailable';
  if (code === 'recipe_source_unsupported') return 'unsupported_page';
  if (code === 'recipe_provider_failure') return 'provider_failure';
  const message = String(failure.message ?? '');
  if (/bot protection|web application firewall|cloudflare|akamai|waf|http\s*403|refused access/i.test(message)) {
    return 'source_blocked';
  }
  if (/could not extract|no usable recipe|unsupported|could not be extracted|page structure/i.test(message)) {
    return 'unsupported_page';
  }
  if (/incomplete|no cooking instructions|missing cooking instructions|no ingredients|missing ingredients/i.test(message)) {
    return 'incomplete_extraction';
  }
  if (/provider failed|extraction provider/i.test(message)) return 'provider_failure';
  if (/timed out|could not be reached|network|http\s*404|http\s*5\d\d|unavailable/i.test(message)) {
    return 'source_unavailable';
  }
  return 'import_failed';
}

function attemptForCandidate(
  candidate: ShisoRecipeDiscoveryCandidate,
  observation: ShisoObservation | null | undefined,
): ShisoRecipeDiscoveryAttempt {
  const outcome = attemptOutcomeFromObservation(observation);
  const failure = observation && !observation.ok
    ? observation as Extract<ShisoObservation, { readonly ok: false }>
    : null;
  return {
    candidate_id: candidate.candidate_id,
    url: candidate.url,
    source_name: candidate.source_name,
    outcome,
    ...(failure ? { code: failure.code } : outcome === 'incomplete_extraction' ? { code: 'incomplete_extraction' } : {}),
    ...(observation
      ? { message: boundedAttemptMessage(observationText(observation)) }
      : {}),
  };
}

function workingRecipeIdFrom(observation: ShisoObservation): string {
  if (!observation.ok) return '';
  return typeof observation.data['working_recipe_id'] === 'string'
    ? observation.data['working_recipe_id'].trim()
    : '';
}

function observationHasCompleteExtraction(observation: ShisoObservation): boolean {
  if (!observation.ok) return false;
  return observation.data['extraction_status'] === 'complete'
    && observation.data['requires_review'] !== true
    && observation.data['status'] !== 'incomplete';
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
  const parsedResume = parseShisoRecipeDiscoveryProgress(args.resume);
  const wasResumed = parsedResume !== undefined;
  const resumedWithCandidateHistory = parsedResume !== undefined
    && (parsedResume.discovered || parsedResume.attempts.length > 0);
  const executed: ShisoRecipeDiscoveryWorkflowObservation[] = [];
  let progress: ShisoRecipeDiscoveryProgress =
    parsedResume ?? emptyShisoRecipeDiscoveryProgress();

  if (
    progress.imported
    && args.workingRecipeAvailable !== undefined
    && args.workingRecipeAvailable() !== true
  ) {
    const { imported_extraction: _ignored, ...rest } = progress;
    progress = Object.freeze({
      ...rest,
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

  const observedReport = (): string => {
    const last = observations().slice(-1)[0];
    return last ? observationText(last.observation).trim() : '';
  };

  const eligible = (c: ShisoRecipeDiscoveryCandidate) => !objective.excluded?.some(e =>
    urlKey(e.url) === urlKey(c.url) || e.title.toLowerCase() === c.title.toLowerCase());
  const links = () => progress.candidates.map(({ title, source_name, url }, index) => {
    const label = ((index + 1) + '. ' + title + ' — ' + source_name).replace(/[\[\]<>\\\r\n]/g, ' ');
    return '[' + label + '](<' + encodeURI(url).replace(/%25([a-f0-9]{2})/gi, '%$1') + '>)';
  }).join('\n\n');

  const aborted = (): boolean => args.signal?.aborted === true;

  const finish = (
    result: Omit<ShisoRecipeDiscoveryWorkflowOutcome, 'version' | 'observations'>,
  ): ShisoRecipeDiscoveryWorkflowOutcome => Object.freeze({
    version: RECIPE_DISCOVERY_WORKFLOW_VERSION,
    ...result,
    progress,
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

  const findCandidate = (candidateId: string | undefined, url?: string): ShisoRecipeDiscoveryCandidate | null => {
    if (candidateId) {
      const byId = progress.candidates.find((entry) => entry.candidate_id === candidateId);
      if (byId) return byId;
    }
    if (url) {
      const key = urlKey(url);
      const byUrl = progress.candidates.find((entry) => urlKey(entry.url) === key);
      if (byUrl) return byUrl;
    }
    return null;
  };

  // Rehydrate current state from actual observations already executed this turn
  // (for example a valid model tool request before its final reply).
  for (const entry of workflowHistory()) {
    if (entry.args.tool !== 'discover_recipes') continue;
    const discoveryArgs = entry.args as Extract<ShisoToolArgs, { readonly tool: 'discover_recipes' }>;
    const query = typeof discoveryArgs.query === 'string'
      ? discoveryArgs.query
      : entry.observation.ok && typeof entry.observation.data['query'] === 'string'
        ? entry.observation.data['query']
        : undefined;
    const candidates = entry.observation.ok
      ? recipeDiscoveryCandidatesFromObservation(entry.observation).filter(eligible)
      : [];
    progress = progressAfterDiscovery(candidates, progress, query ? { query } : {});
  }
  for (const entry of workflowHistory()) {
    if (entry.args.tool !== 'import_recipe') continue;
    const request = entry.args as unknown as { readonly candidate_id?: string; readonly url?: string };
    const isDirectImport = request.candidate_id === undefined && typeof request.url === 'string';
    const candidate = findCandidate(request.candidate_id, request.url);
    if (isDirectImport && entry.observation.ok) {
      const workingId = workingRecipeIdFrom(entry.observation);
      if (workingId) {
        progress = progressAfterImport(workingId, progress, {
          extraction: observationHasCompleteExtraction(entry.observation) ? 'complete' : 'incomplete',
        });
      }
      continue;
    }
    if (candidate) {
      const outcome = attemptOutcomeFromObservation(entry.observation);
      progress = progressAfterAttempt(attemptForCandidate(candidate, entry.observation), progress);
      if (entry.observation.ok && outcome === 'imported') {
        const workingId = workingRecipeIdFrom(entry.observation);
        if (workingId) progress = progressAfterImport(workingId, progress, { extraction: 'complete' });
      }
    } else if (entry.observation.ok) {
      const workingId = workingRecipeIdFrom(entry.observation);
      if (workingId) {
        progress = progressAfterImport(workingId, progress, {
          extraction: observationHasCompleteExtraction(entry.observation) ? 'complete' : 'incomplete',
        });
      }
    }
  }

  const latestDiscoveryFailure = [...workflowHistory()]
    .reverse()
    .find((entry) => entry.args.tool === 'discover_recipes' && !entry.observation.ok);

  const directTarget: { readonly candidate_id?: string; readonly url?: string } | undefined =
    objective.import_target ?? (objective.intent.directUrl
      ? (() => {
          const url = recipeDiscoveryDirectUrl(objective);
          return url ? { url } : undefined;
        })()
      : undefined);
  const isAutomaticCandidateSearch = directTarget === undefined;

  // 1. Discovery (provider search). The application constructs/validates the
  // query before execution; genuine observed failures are reported, not retried
  // in a loop or replaced with model prose.
  if (objective.intent.requiresDiscovery && !objective.intent.directUrl) {
    if (!progress.discovered) {
      if (latestDiscoveryFailure && (latestDiscoveryFailure.observation.ok !== false
        || latestDiscoveryFailure.observation.code !== 'no_recipe_candidates'
        || progress.discovery_queries.length >= RECIPE_DISCOVERY_MAX_DISCOVERY_QUERIES)) {
        const failureObs = latestDiscoveryFailure.observation as Extract<ShisoObservation, { readonly ok: false }>;
        return fail('discovery', observedReport() || failureObs.message, { code: failureObs.code });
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
      // A resumed failed initial search consumes the same objective-wide query
      // budget. Refine it instead of issuing the identical initial query again.
      const refinedInitial = progress.discovery_queries.length > 0 || progress.attempts.length > 0;
      if (refinedInitial) query = latestDiscoveryFailure
        ? buildPublisherDiverseDiscoveryQuery(objective)
        : buildRefinedRecipeDiscoveryQuery(objective, progress);
      if (!query) {
        return fail(
          'discovery',
          'The recipe-discovery request could not be converted into a valid search query. No search or recipe import was performed.',
          { code: 'invalid_arguments' },
        );
      }
      if (
        progress.discovery_queries.length >= RECIPE_DISCOVERY_MAX_DISCOVERY_QUERIES
        || progress.discovery_queries.includes(query)
      ) {
        return fail(
          'discovery',
          'The recipe-discovery query budget for this objective has been exhausted. No further provider search was performed.',
          { code: 'recipe_discovery_budget_exhausted' },
        );
      }
      let discovery = await runTool({ tool: 'discover_recipes', query });
      if (discovery === null) return cancelled();
      progress = progressAfterDiscovery([], progress, { query, refined: refinedInitial });
      if (discovery.ok === false && discovery.code === 'no_recipe_candidates'
        && progress.discovery_queries.length < RECIPE_DISCOVERY_MAX_DISCOVERY_QUERIES) {
        const alternate = buildPublisherDiverseDiscoveryQuery(objective);
        if (alternate && !progress.discovery_queries.includes(alternate)) {
          discovery = await runTool({ tool: 'discover_recipes', query: alternate });
          if (!discovery) return cancelled();
          progress = progressAfterDiscovery([], progress, { query: alternate, refined: true });
        }
      }
      if (!discovery.ok) {
        const failureObs = discovery as Extract<ShisoObservation, { readonly ok: false }>;
        return fail(
          'discovery',
          observedReport() || failureObs.message,
          { code: failureObs.code },
        );
      }
      const candidates = recipeDiscoveryCandidatesFromObservation(discovery).filter(eligible);
      progress = progressAfterDiscovery(candidates, progress);
      if (candidates.length === 0) {
        return fail(
          'discovery',
          'The discovery operation returned no valid provider-cited recipe candidates. No recipe was imported or saved.',
          { code: 'no_recipe_candidates' },
        );
      }
      // Publisher-aware initial discovery: when the first search is saturated by
      // one publisher, automatically attempt one bounded alternative-source
      // discovery that excludes the saturated publisher and seeks the chef's
      // official site plus other legitimate publishers.
      if (
        isSinglePublisherSaturation(progress.candidates)
        && progress.discovery_queries.length < RECIPE_DISCOVERY_MAX_DISCOVERY_QUERIES
        && capabilityAvailable('discover_recipes')
      ) {
        const saturatedDomains = recipeDiscoveryCandidateDomains(progress.candidates);
        const alternativeQuery = buildPublisherDiverseDiscoveryQuery(objective, saturatedDomains);
        if (
          alternativeQuery
          && progress.discovery_queries.length < RECIPE_DISCOVERY_MAX_DISCOVERY_QUERIES
          && !progress.discovery_queries.includes(alternativeQuery)
        ) {
          const alternativeDiscovery = await runTool({ tool: 'discover_recipes', query: alternativeQuery });
          if (alternativeDiscovery === null) return cancelled();
          const recordedProgress = progressAfterDiscovery([], progress, { query: alternativeQuery });
          if (alternativeDiscovery && alternativeDiscovery.ok) {
            const alternativeCandidates = recipeDiscoveryCandidatesFromObservation(alternativeDiscovery).filter(eligible);
            progress = progressAfterDiscovery(alternativeCandidates, recordedProgress);
          } else {
            progress = recordedProgress;
          }
        }
      }
    }
    // Publisher-aware recovery for resumed/already-executed discovery: if the
    // carried candidate set is saturated by one publisher, attempt one bounded
    // alternative discovery before importing, even though initial discovery was
    // not executed in this turn.
    if (
      objective.intent.requiresDiscovery
      && !objective.intent.directUrl
      && isSinglePublisherSaturation(progress.candidates)
      && progress.discovery_queries.length < RECIPE_DISCOVERY_MAX_DISCOVERY_QUERIES
      && capabilityAvailable('discover_recipes')
    ) {
      const saturatedDomains = recipeDiscoveryCandidateDomains(progress.candidates);
      const alternativeQuery = buildPublisherDiverseDiscoveryQuery(objective, saturatedDomains);
      if (
        alternativeQuery
        && progress.discovery_queries.length < RECIPE_DISCOVERY_MAX_DISCOVERY_QUERIES
        && !progress.discovery_queries.includes(alternativeQuery)
      ) {
        const alternativeDiscovery = await runTool({ tool: 'discover_recipes', query: alternativeQuery });
        if (alternativeDiscovery === null) return cancelled();
        const recordedProgress = progressAfterDiscovery([], progress, { query: alternativeQuery });
        if (alternativeDiscovery && alternativeDiscovery.ok) {
          progress = progressAfterDiscovery(
            recipeDiscoveryCandidatesFromObservation(alternativeDiscovery).filter(eligible),
            recordedProgress,
          );
        } else {
          progress = recordedProgress;
        }
      }
    }
    if (!objective.intent.requiresImport) {
      const report = links()
        ? links() + (objective.replacement
          ? '\n\nYour draft is unchanged. Say “Replace my draft with #1” to import a verified replacement.'
          : '\n\nThese are provider-cited recipe page candidates only. Say “Import one of those recipes” or “Import #1” to review a recipe before saving.')
        : observedReport() || `Found ${progress.candidates.length} provider-cited recipe page candidate${progress.candidates.length === 1 ? '' : 's'}. These are search candidates only — no page has been extracted, imported or saved.`;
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
    let lastImportFailureMessage = '';
    let lastImportFailureCode = 'recipe_import_unavailable';
    let lastImportFailureObservation: ShisoObservation | null = null;

    const attemptOutcomeForObservation = (observation: ShisoObservation): ShisoRecipeDiscoveryAttemptOutcome =>
      attemptOutcomeFromObservation(observation);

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
          importObservation = priorSameTarget.observation;
        } else {
          const failureObs = priorSameTarget.observation as Extract<ShisoObservation, { readonly ok: false }>;
          return fail(
            'import',
            observedReport() || failureObs.message,
            { code: failureObs.code },
          );
        }
      } else {
        const result = await runTool(targetArgs);
        if (result === null) return cancelled();
        importObservation = result;
        const selected = findCandidate(targetRecord.candidate_id, targetRecord.url);
        if (selected) progress = progressAfterAttempt(attemptForCandidate(selected, result), progress);
        if (!result.ok) {
          const failureObs = result as Extract<ShisoObservation, { readonly ok: false }>;
          const manual = selected ? '\n\n' + links() + '\n\nUse Paste Recipe Text / HTML in Recipe Grabber if you can access the source.' : '';
          return fail('import', failureObs.message + manual, { code: failureObs.code });
        }
      }
      if (importObservation.ok) {
        const workingId = workingRecipeIdFrom(importObservation);
        if (!workingId) {
          return fail(
            'import',
            observedReport() || 'The recipe import did not populate an unsaved working recipe. Nothing was imported or saved.',
            { code: 'recipe_import_unavailable' },
          );
        }
        progress = progressAfterImport(workingId, progress, {
          extraction: observationHasCompleteExtraction(importObservation) ? 'complete' : 'incomplete',
        });
      }
    } else {
      if (!capabilityAvailable('import_recipe')) {
        return fail(
          'import',
          'Recipe import is not available on this SHISO surface. Nothing was imported or saved.',
          { code: 'recipe_import_unavailable', missingCapability: true },
        );
      }
      if (progress.candidates.length === 0) {
        return fail(
          'import',
          'No validated recipe candidates are available to import. No working recipe was created and nothing was saved.',
          { code: 'no_recipe_candidates' },
        );
      }
      const randomSelection = objective.random_selection === true
        || requestsRandomRecipeSelection(objective.original_message);
      const attemptedThisTurn = new Set<string>();
      let attemptedThisTurnCount = 0;
      let attemptedRefinedDiscovery = false;
      let refinedFreshCandidateCount = 0;

      const blockedCandidateState = (): { ids: Set<string>; urls: Set<string> } => {
        const ids = new Set<string>(attemptedThisTurn);
        const urls = new Set<string>();
        for (const attempt of progress.attempts) {
          if (attemptedThisTurn.has(attempt.candidate_id)) continue;
          if (isRetryableRecipeDiscoveryAttemptOutcome(attempt.outcome)) continue;
          ids.add(attempt.candidate_id);
          const key = urlKey(attempt.url);
          if (key) urls.add(key);
        }
        return { ids, urls };
      };

      const attemptAvailableCandidates = async (
        maxAttempts: number,
      ): Promise<ShisoRecipeDiscoveryWorkflowOutcome | null> => {
        while (attemptedThisTurnCount < maxAttempts) {
          if (aborted()) return cancelled();
          const blocked = blockedCandidateState();
          const candidate = selectRecipeDiscoveryCandidate(progress.candidates, blocked.ids, {
            random: randomSelection,
            attemptedUrls: blocked.urls,
            attempts: progress.attempts,
            blockedSources: rejectedRecipeDiscoverySourceNames(progress),
          });
          if (candidate === null) break;
          attemptedThisTurn.add(candidate.candidate_id);
          attemptedThisTurnCount += 1;
          const result = await runTool({ tool: 'import_recipe', candidate_id: candidate.candidate_id });
          if (result === null) return cancelled();
          importObservation = result;
          const attempt = attemptForCandidate(candidate, result);
          progress = progressAfterAttempt(attempt, progress);
          if (result.ok && attempt.outcome === 'imported') {
            const workingId = workingRecipeIdFrom(result);
            if (workingId) {
              progress = progressAfterImport(workingId, progress, { extraction: 'complete' });
              break;
            }
            // Malformed success observation: never treat as complete.
            lastImportFailureMessage = observedReport() || 'The recipe import did not confirm an unsaved working recipe.';
            lastImportFailureCode = 'recipe_import_unavailable';
            lastImportFailureObservation = result;
            continue;
          }
          if (result.ok) {
            // Incomplete extraction is not a successful automated import; keep
            // its truthful observation and fall through to the next candidate.
            lastImportFailureMessage = result.summary;
            lastImportFailureCode = 'incomplete_extraction';
            lastImportFailureObservation = result;
            continue;
          }
          const failureObs = result as Extract<ShisoObservation, { readonly ok: false }>;
          lastImportFailureObservation = failureObs;
          lastImportFailureMessage = failureObs.message;
          lastImportFailureCode = failureObs.code;
          if (
            failureObs.code === 'existing_working_recipe'
            || failureObs.code === 'operation_prohibited'
            || failureObs.code === 'candidate_not_found'
            || failureObs.code === 'recipe_url_not_authorized'
            || failureObs.code === 'invalid_arguments'
          ) {
            break;
          }
          // Source access/extraction/author failures are recoverable through the
          // next validated cited candidate (bounded by candidates and budget).
        }
        return null;
      };

      const maxAttemptsPerTurn = SHISO_LIMITS.maxRecipeDiscoveryResults;
      let outcome = await attemptAvailableCandidates(maxAttemptsPerTurn);
      if (outcome !== null) return outcome;

      if (!progress.imported) {
        const blocked = blockedCandidateState();
        const hasRemainingCandidate = selectRecipeDiscoveryCandidate(progress.candidates, blocked.ids, {
          random: false,
          attemptedUrls: blocked.urls,
          attempts: progress.attempts,
          blockedSources: rejectedRecipeDiscoverySourceNames(progress),
        }) !== null;
        // One bounded refined discovery is permitted only on an explicit
        // retry/resume after the prior candidate set has been exhausted. It
        // preserves the author/dish constraints and excludes rejected sources.
        const canRefine = resumedWithCandidateHistory
          && objective.intent.requiresDiscovery
          && !objective.intent.directUrl
          && !hasRemainingCandidate
          && progress.discovery_queries.length < RECIPE_DISCOVERY_MAX_DISCOVERY_QUERIES
          && progress.refinement_rounds < RECIPE_DISCOVERY_MAX_REFINED_DISCOVERY_ROUNDS
          && attemptedThisTurnCount < maxAttemptsPerTurn;
        if (canRefine && capabilityAvailable('discover_recipes') && !progress.discovery_queries.includes(buildRefinedRecipeDiscoveryQuery(objective, progress))) {
          attemptedRefinedDiscovery = true;
          const refinedQuery = buildRefinedRecipeDiscoveryQuery(objective, progress);
          const refinedDiscovery = await runTool({ tool: 'discover_recipes', query: refinedQuery });
          if (refinedDiscovery === null) return cancelled();
          const recordedProgress = progressAfterDiscovery([], progress, { query: refinedQuery, refined: true });
          if (!refinedDiscovery.ok) {
            progress = recordedProgress;
            const failureObs = refinedDiscovery as Extract<ShisoObservation, { readonly ok: false }>;
            return fail('discovery', observedReport() || failureObs.message, { code: failureObs.code });
          }
          const rawCandidates = recipeDiscoveryCandidatesFromObservation(refinedDiscovery);
          const rejectedSources = new Set(rejectedRecipeDiscoverySourceNames(progress));
          const attemptedUrls = new Set(progress.attempts.map((attempt) => urlKey(attempt.url)).filter(Boolean));
          const knownUrls = new Set(progress.candidates.map((candidate) => urlKey(candidate.url)));
          const freshCandidates = rawCandidates.filter(eligible).filter((candidate) => {
            const key = urlKey(candidate.url);
            const source = candidate.source_name.trim().toLowerCase().replace(/^www\./, '');
            return key.length > 0
              && !attemptedUrls.has(key)
              && !knownUrls.has(key)
              && !rejectedSources.has(source);
          });
          refinedFreshCandidateCount = freshCandidates.length;
          progress = progressAfterDiscovery(freshCandidates, recordedProgress);
          if (freshCandidates.length > 0) {
            outcome = await attemptAvailableCandidates(maxAttemptsPerTurn);
            if (outcome !== null) return outcome;
          }
        }
      }

      if (!progress.imported) {
        const attempts = progress.attempts;
        const failedSources = new Set(
          attempts
            .filter((attempt) => attempt.outcome !== 'imported')
            .map((attempt) => attempt.source_name.trim().toLowerCase().replace(/^www\./, '')),
        );
        const refinedNote = attemptedRefinedDiscovery
          ? refinedFreshCandidateCount > 0
            ? ` Refined discovery was attempted and produced ${refinedFreshCandidateCount} additional candidate${refinedFreshCandidateCount === 1 ? '' : 's'}, but none produced a complete verified recipe.`
            : ' Refined discovery was attempted and produced no additional eligible candidate.'
          : '';
        const summary = attempts.length > 0
          ? `Tried ${attempts.length} provider-cited candidate${attempts.length === 1 ? '' : 's'} across ${failedSources.size} source${failedSources.size === 1 ? '' : 's'}; none produced a complete verified recipe. No working recipe was created and nothing was saved.${refinedNote || (wasResumed ? ' No further automatic retry or refined discovery is available for this objective.' : ' You can retry to refine the search.')}`
          : 'No validated recipe candidate could be imported. No working recipe was created and nothing was saved.';
        const detail = observedReport()
          || (lastImportFailureObservation ? observationText(lastImportFailureObservation) : '')
          || lastImportFailureMessage;
        return fail(
          'import',
          [detail, summary, links(), 'Open a source above and paste accessible recipe text into Recipe Grabber for manual import.'].filter(Boolean).join('\n\n'),
          { code: lastImportFailureCode },
        );
      }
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
    if (progress.imported_extraction === 'incomplete') {
      return fail(
        'save',
        'The imported recipe is INCOMPLETE and remains in an UNSAVED working recipe for manual review. It cannot be saved automatically until the missing ingredients or cooking instructions are completed and the owner saves deliberately. Nothing was saved.',
        { code: 'import_review_required' },
      );
    }
    if (progress.saved === true) {
      return finish({
        completed: true,
        stage: 'complete',
        progress,
        message: observedReport() || 'The canonical Vault save receipt for this objective was already confirmed; no duplicate save was executed.',
      });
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
        progress = progressAfterSave(progress);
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
      progress = progressAfterSave(progress);
    }
  }

  // 4. Report actual receipts only.
  const receipt = [...observations()].reverse().find(entry =>
    entry.observation.ok && entry.args.tool === (saveObservation ? 'save_working_recipe' : 'import_recipe'));
  const report = receipt ? observationText(receipt.observation) : '';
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
