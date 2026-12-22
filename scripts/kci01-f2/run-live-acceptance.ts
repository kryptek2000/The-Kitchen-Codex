/**
 * KCI-01-F2 — gated live ChatGPT-plan discovery acceptance runner.
 *
 * Safety contract:
 *   - refuses to run unless the owner explicitly authorizes this live session
 *     with TKC_KCI01_F2_LIVE_AUTHORIZED=1;
 *   - reads a loopback bridge endpoint only from an owner-created DISPOSABLE
 *     candidate profile root under /tmp (never the production profile and never
 *     production OAuth credential files);
 *   - clears paid-provider environment keys and uses ONLY the native
 *     ChatGPT-plan route (no fallback provider, no image calls, no nutrition);
 *   - uses a fresh temporary Vault inside the disposable root and removes it
 *     after recording final files; production Vaults are never touched;
 *   - bounded model/discovery/import call budgets prevent runaway spend.
 *
 * This runner is provided for the owner-authorized live verification step. It
 * is not run by the implementer; synthetic tests do not establish live success.
 */
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

if (process.env.TKC_KCI01_F2_LIVE_AUTHORIZED !== '1') {
  throw new Error(
    'Live KCI-01-F2 acceptance requires explicit owner authorization. ' +
    'Set TKC_KCI01_F2_LIVE_AUTHORIZED=1 only after the disposable ChatGPT-plan bridge is ready and the owner has approved the live session.',
  );
}

const disposableRootRaw = process.env.TKC_KCI01_F2_DISPOSABLE_ROOT || '';
if (!disposableRootRaw || !isAbsolute(disposableRootRaw)) {
  throw new Error(
    'TKC_KCI01_F2_DISPOSABLE_ROOT must name an owner-created disposable candidate profile directory under /tmp. No live run was started.',
  );
}
const disposableRoot = resolve(disposableRootRaw);
if (!disposableRoot.startsWith('/tmp/') || disposableRoot === '/tmp') {
  throw new Error('The disposable root must be a dedicated directory under /tmp, never the production profile.');
}
if (!existsSync(disposableRoot) || !lstatSync(disposableRoot).isDirectory() || lstatSync(disposableRoot).isSymbolicLink()) {
  throw new Error('The disposable root directory is missing or is a symlink. No live run was started.');
}
const realDisposableRoot = realpathSync(disposableRoot);
if (!realDisposableRoot.startsWith('/tmp/') || realDisposableRoot === '/tmp') {
  throw new Error('The disposable root must resolve to a dedicated directory under /tmp, never the production profile.');
}
if ((lstatSync(disposableRoot).mode & 0o077) !== 0) {
  throw new Error('The disposable root must be owner-only (mode 700) before a live run.');
}
const withinDisposableRoot = (pathValue: string): boolean => {
  const rel = relative(realDisposableRoot, pathValue);
  return rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel);
};
const endpointFile = process.env.TKC_KCI01_F2_BRIDGE_ENDPOINT_FILE
  || join(disposableRoot, 'kci01-f2-bridge-endpoint.json');
const endpointPath = resolve(endpointFile);
if (!existsSync(endpointPath) || !lstatSync(endpointPath).isFile() || lstatSync(endpointPath).isSymbolicLink()) {
  throw new Error('The disposable ChatGPT-plan bridge endpoint file is unavailable. No fallback provider was used.');
}
if (!withinDisposableRoot(endpointPath) || !withinDisposableRoot(realpathSync(endpointPath))) {
  throw new Error(
    'The live bridge endpoint file must live inside the disposable candidate root; production profile paths are refused.',
  );
}
if ((lstatSync(endpointPath).mode & 0o077) !== 0) {
  throw new Error('The bridge endpoint file must be owner-only (mode 600).');
}
let endpoint: { ok?: boolean; url?: string; token?: string; accountKey?: string };
try {
  endpoint = JSON.parse(readFileSync(endpointPath, 'utf8')) as typeof endpoint;
} catch {
  throw new Error('The bridge endpoint file could not be parsed. No live run was started.');
}
if (
  endpoint.ok !== true
  || typeof endpoint.url !== 'string'
  || typeof endpoint.token !== 'string'
  || typeof endpoint.accountKey !== 'string'
  || !/^http:\/\/(?:127\.0\.0\.1|\[::1\]|localhost):\d+(?:\/|$)/.test(endpoint.url)
  || endpoint.token.length < 16
  || !/^acct_[a-f0-9]{32}$/.test(endpoint.accountKey)
) {
  throw new Error('The disposable ChatGPT-plan bridge endpoint is not ready. No fallback provider was used.');
}

// Never let the live runner fall back to a paid API-key provider.
for (const key of [
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'OPENROUTER_API_KEY',
  'DEEPSEEK_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'MISTRAL_API_KEY',
  'GROQ_API_KEY',
  'AI_ENDPOINT_TOKEN',
]) {
  delete process.env[key];
}
process.env.TKC_DESKTOP_RUNTIME = '1';
process.env.TKC_CHATGPT_PLAN_BRIDGE_URL = endpoint.url;
process.env.TKC_CHATGPT_PLAN_BRIDGE_TOKEN = endpoint.token;
process.env.TKC_CHATGPT_SUBSCRIPTION = '1';

const MODEL = process.env.TKC_KCI01_F2_MODEL || 'gpt-6-luna';
const OUT = resolve(process.env.TKC_KCI01_F2_LIVE_OUT || join(disposableRoot, 'kci01-f2-live-acceptance.json'));
if (!withinDisposableRoot(OUT) || (existsSync(OUT) && (!lstatSync(OUT).isFile() || lstatSync(OUT).isSymbolicLink()))) {
  throw new Error('TKC_KCI01_F2_LIVE_OUT must be a regular file inside the disposable candidate root. No live report was written.');
}
const MAX_MODEL_CALLS = Number(process.env.TKC_KCI01_F2_MAX_MODEL_CALLS || 18);
if (!Number.isInteger(MAX_MODEL_CALLS) || MAX_MODEL_CALLS < 2 || MAX_MODEL_CALLS > 40) {
  throw new Error('TKC_KCI01_F2_MAX_MODEL_CALLS must be an integer between 2 and 40.');
}

const { refreshChatGptPlanCatalog } = await import('../../server/ai/chatGptPlanBridge');
await refreshChatGptPlanCatalog({ maxAgeMs: 0 });
const { runShisoTurn } = await import('../../server/shiso/conversationTurn');
const { readShisoTurnRequest } = await import('../../server/shiso/turnRequest');
const { getRegisteredProviders } = await import('../../server/ai/providerRegistry');
const { parseTextSelectionHeader } = await import('../../server/ai/parseSelectionMetadata');
const { discoverRecipesOnServer } = await import('../../server/recipeDiscovery');
const { grabRecipeFromWeb } = await import('../../server/recipeGrabber');
const {
  initialShisoConversation,
  runShisoConversationTurn,
} = await import('../../src/application/shisoConversation');
const { hydrateAiSelections } = await import('../../src/application/aiSelection');
const {
  requestRecipeDiscovery,
} = await import('../../src/application/recipeDiscovery');
const {
  createImportedWorkingState,
  importRecipeFromUrl,
  resolveImportedRecipeForSave,
} = await import('../../src/application/recipeImport');
const { createRecipeDiscoveryObjective } = await import('../../src/core/shiso/recipeDiscoveryIntent');
const {
  parseRequestedRecipeAuthor,
  evaluateRequestedAuthorIdentity,
} = await import('../../src/core/shiso/recipeAuthorIdentity');
const { parseObsidianRecipeMarkdown, serializeRecipeToObsidianMarkdown } = await import('../../src/utils/markdownParser');
const { resolveNewRecipeVaultPath } = await import('../../src/core/vaultPath');

await hydrateAiSelections({ get: async () => null } as never);

const selection = parseTextSelectionHeader({
  'x-kitchen-ai-text-selection': JSON.stringify({
    mode: 'user_selected',
    providerId: 'chatgpt-plan',
    modelId: MODEL,
    credentialSource: 'native_plan',
    accountKey: endpoint.accountKey,
  }),
});
const nativeSelection = {
  kind: 'EXPLICIT_SELECTED' as const,
  providerId: 'chatgpt-plan',
  modelId: MODEL,
  credentialSource: 'native_plan' as const,
  accountKey: endpoint.accountKey,
};

const stats = {
  modelCalls: 0,
  discoveryCalls: 0,
  importCalls: 0,
  saveCalls: 0,
};

function disposableVaultPath(vaultRoot: string, title: string): string {
  const fileName = resolveNewRecipeVaultPath(title);
  const target = resolve(vaultRoot, fileName);
  const rel = relative(vaultRoot, target);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('Refusing a Vault path outside the disposable root.');
  return target;
}

const vaultRoot = mkdtempSync(join(disposableRoot, 'vault-'));
const results: Array<Record<string, any>> = [];

try {
  const scenarios = [
    {
      id: 'repro-1-bobby-flay-import-vault',
      userMessage: 'Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.',
      followUp: null as string | null,
      saveRequested: true,
    },
    {
      id: 'repro-2-gordon-ramsay-review-do-it',
      userMessage: "Find a Gordon Ramsay chicken recipe online and import it for review. Don't save it yet.",
      followUp: 'do it',
      saveRequested: false,
    },
  ] as const;

  for (const scenario of scenarios) {
    const started = performance.now();
    const requestedAuthor = parseRequestedRecipeAuthor(scenario.userMessage)?.display_name ?? undefined;
    const objective = createRecipeDiscoveryObjective(scenario.userMessage);
    const candidates = new Map<string, { url: string; title: string; source_name: string; selection_note?: string }>();
    let workingImported: ReturnType<typeof createImportedWorkingState>['imported'] | null = null;
    const observations: Array<Record<string, unknown>> = [];
    const modelResponses: Array<Record<string, unknown>> = [];
    const savedFiles: Array<{ path: string; markdown: string }> = [];
    let failure: string | null = null;

    const network = {
      post: async (path: string, body?: unknown) => {
        const record = (body ?? {}) as Record<string, unknown>;
        if (path === '/api/shiso/turn') {
          if (stats.modelCalls >= MAX_MODEL_CALLS) {
            failure = 'model_call_budget_exhausted';
            return {
              status: 429,
              ok: false,
              data: { ok: false, code: 'budget_exhausted', message: 'Model call budget exhausted.' },
            };
          }
          stats.modelCalls += 1;
          const parsed = readShisoTurnRequest(record);
          if (!parsed) {
            failure = 'invalid_turn_request';
            return { status: 400, ok: false, data: { ok: false, code: 'invalid_request', message: 'Invalid turn request.' } };
          }
          const response = await runShisoTurn(parsed, {
            registry: getRegisteredProviders(),
            userSelection: selection as never,
          });
          modelResponses.push(response as unknown as Record<string, unknown>);
          return { status: response.ok ? 200 : 429, ok: true, data: response };
        }
        if (path === '/api/shiso/recipe-discovery') {
          stats.discoveryCalls += 1;
          const result = await discoverRecipesOnServer(record, selection as never);
          if (result.ok === true) return { status: 200, ok: true, data: result };
          const code = result.code === 'web_unavailable'
            ? 'WEB_RESEARCH_UNAVAILABLE'
            : result.code === 'no_candidates'
              ? 'NO_RECIPE_CANDIDATES'
              : result.code === 'invalid_request'
                ? 'INVALID_RECIPE_DISCOVERY_REQUEST'
                : result.code === 'cancelled'
                  ? 'RECIPE_DISCOVERY_CANCELLED'
                  : 'RECIPE_DISCOVERY_FAILED';
          return {
            status: 200,
            ok: true,
            data: { ok: false, code, message: result.message, aiAttempted: result.aiAttempted },
          };
        }
        if (path === '/api/grab-recipe') {
          stats.importCalls += 1;
          const url = typeof record['url'] === 'string' ? record['url'] : '';
          try {
            const recipe = await grabRecipeFromWeb({ url }, nativeSelection as never);
            if (recipe.extractionStatus === 'incomplete') {
              return {
                status: 200,
                ok: true,
                data: {
                  success: false,
                  status: 'incomplete',
                  code: 'INCOMPLETE_EXTRACTION',
                  error: 'Part of this recipe was recovered, but it is incomplete.',
                  message: 'Part of this recipe was recovered, but it is incomplete.',
                  issues: recipe.extractionIssues ?? ['The imported recipe is missing required details.'],
                  recipe,
                },
              };
            }
            return { status: 200, ok: true, data: { success: true, status: 'complete', recipe } };
          } catch {
            return {
              status: 422,
              ok: false,
              data: {
                success: false,
                code: 'EXTRACTION_FAILED',
                error: 'We could not extract a usable recipe from this source.',
                message: 'We could not extract a usable recipe from this source.',
              },
            };
          }
        }
        return { status: 404, ok: false, data: undefined };
      },
      get: async () => ({ status: 404, ok: false, data: undefined }),
      request: async () => ({ status: 404, ok: false, data: undefined }),
    } as never;

    const toolContext = {
      session: null,
      nutrition: null,
      get recipe() {
        return workingImported === null
          ? null
          : {
              identity: workingImported.recipe.id,
              title: workingImported.recipe.title,
              servings: workingImported.recipe.servings ?? null,
              ingredients: workingImported.recipe.ingredients.map((ingredient) => ({ text: ingredient.original })),
              instructions: workingImported.recipe.instructions.map((step) => step.text),
            };
      },
      discoverRecipes: async ({ query, maxResults, signal }: {
        query: string;
        maxResults?: number;
        signal?: AbortSignal;
      }) => {
        const result = await requestRecipeDiscovery({
          network,
          query,
          ...(maxResults !== undefined ? { maxResults } : {}),
          ...(requestedAuthor ? { requestedAuthor } : {}),
          ...(signal ? { signal } : {}),
        });
        if (result.ok === true) {
          for (const candidate of result.candidates) {
            candidates.set(candidate.candidate_id, {
              url: candidate.url,
              title: candidate.title,
              source_name: candidate.source_name,
              ...(candidate.selection_note ? { selection_note: candidate.selection_note } : {}),
            });
          }
        }
        return result;
      },
      importRecipe: async ({ candidateId, url, signal }: {
        candidateId?: string;
        url?: string;
        signal?: AbortSignal;
      }) => {
        const candidate = candidateId ? candidates.get(candidateId) : undefined;
        const targetUrl = candidate?.url ?? url;
        if (!targetUrl) {
          return {
            ok: false as const,
            status: 'rejected' as const,
            code: 'candidate_not_found',
            message: 'That candidate was not discovered in this live session. Nothing was imported.',
            saved: false as const,
          };
        }
        const fetched = await importRecipeFromUrl({ network, url: targetUrl, ...(signal ? { signal } : {}) });
        if (fetched.ok !== true) {
          return {
            ok: false as const,
            status: 'rejected' as const,
            code: fetched.code,
            message: fetched.message,
            saved: false as const,
          };
        }
        const identity = evaluateRequestedAuthorIdentity(requestedAuthor, fetched.imported.authorEvidence);
        if (
          identity.requested_author !== undefined
          && identity.status !== 'verified_match'
        ) {
          return {
            ok: false as const,
            status: 'rejected' as const,
            code: identity.status === 'mismatch' ? 'recipe_author_mismatch' : 'recipe_author_unverified',
            message: `Requested author ${identity.requested_author} could not be verified from reliable source authorship evidence (status: ${identity.status}, evidence: ${identity.extracted_authors.join(', ') || 'none'}). Nothing was imported or saved.`,
            saved: false as const,
          };
        }
        const origin = {
          kind: candidate ? 'discovery_candidate' as const : 'direct_url' as const,
          requestedUrl: targetUrl,
          sourceUrl: fetched.imported.sourceUrl,
          ...(candidate ? { candidateId: candidateId!, candidateTitle: candidate.title, candidateSourceName: candidate.source_name } : {}),
        };
        const created = createImportedWorkingState({
          imported: fetched.imported,
          origin,
          authorIdentity: identity,
        });
        workingImported = created.imported;
        return {
          ok: true as const,
          status: fetched.imported.extractionStatus === 'incomplete' ? 'incomplete' as const : 'imported' as const,
          message: `Imported "${fetched.imported.recipe.title}" into an UNSAVED working recipe.`,
          working_recipe_id: 'kci01-f2-live-working',
          ...(candidateId ? { candidate_id: candidateId } : {}),
          source_url: fetched.imported.sourceUrl,
          ...(fetched.imported.sourceAttribution ? { source_attribution: fetched.imported.sourceAttribution } : {}),
          title: fetched.imported.recipe.title,
          ...(fetched.imported.recipe.yieldLabel ? { yield_label: fetched.imported.recipe.yieldLabel } : {}),
          servings: fetched.imported.recipe.servings ?? null,
          ingredient_count: fetched.imported.recipe.ingredients.length,
          step_count: fetched.imported.recipe.instructions.length,
          extraction_status: fetched.imported.extractionStatus,
          extraction_issues: fetched.imported.extractionIssues,
          ingredient_choices: fetched.imported.ingredientChoices.map((choice) => ({
            label: choice.label,
            options: choice.options.map((option) => ({ label: option.label, ingredient_count: option.ingredients.length })),
          })),
          requires_review: fetched.imported.extractionStatus === 'incomplete',
          requires_choices: fetched.imported.ingredientChoices.length > 0,
          ...(identity.requested_author ? { requested_author: identity.requested_author } : {}),
          ...(identity.extracted_authors[0] ? { extracted_author: identity.extracted_authors[0] } : {}),
          author_verification: identity.status,
          saved: false as const,
        };
      },
      saveWorkingRecipe: async () => {
        stats.saveCalls += 1;
        if (scenario.saveRequested !== true || workingImported === null) {
          return {
            ok: false as const,
            saved: false as const,
            reason_code: 'not_authorized' as const,
            message: 'Saving is not authorized for this scenario. Nothing was saved.',
          };
        }
        const readiness = resolveImportedRecipeForSave(workingImported);
        if (readiness.ok !== true) {
          const blocked = readiness as { reason_code: string; message: string };
          return {
            ok: false as const,
            saved: false as const,
            reason_code: blocked.reason_code as never,
            message: blocked.message,
          };
        }
        const markdown = serializeRecipeToObsidianMarkdown(readiness.recipe);
        const path = disposableVaultPath(vaultRoot, readiness.recipe.title);
        writeFileSync(path, markdown, { encoding: 'utf8', mode: 0o600 });
        const reopened = parseObsidianRecipeMarkdown(markdown, readiness.recipe.fileName, path);
        if (!reopened.title) {
          return { ok: false as const, saved: false as const, message: 'Canonical readback failed. Nothing was confirmed saved.' };
        }
        savedFiles.push({ path, markdown });
        return {
          ok: true as const,
          saved: true as const,
          message: 'Recipe saved successfully to the disposable Vault and verified by canonical readback.',
        };
      },
    } as never;

    const context = {
      recipe: null,
      nutrition: {
        available: false,
        summary: null,
        unresolvedCount: 0,
        needsAmountCount: 0,
        needsMatchCount: 0,
        unsavedWorkingReview: false,
      },
      recipeKey: null,
      sessionIdentity: 'kci01-f2-live-disposable',
    };

    const runTurn = async (
      state: ReturnType<typeof initialShisoConversation>,
      message: string,
      continuation: boolean,
    ) => {
      const outcome = await runShisoConversationTurn(
        {
          network,
          context,
          toolContext,
          ...(continuation && objective
            ? {
                recipeDiscoveryObjective: objective,
                turnRestrictions: objective.turn_restrictions,
                workingStateNote: `The current owner message confirms the active recipe discovery objective from: "${objective.original_message.slice(0, 160)}". Execute the mounted discovery/import capabilities now; do not ask permission or merely offer.${objective.turn_restrictions.prohibitSave ? ' Saving is not authorized; import into an unsaved working recipe only.' : ''}`,
              }
            : {}),
        },
        state,
        message,
      );
      observations.push({
        userMessage: message,
        ok: outcome.ok,
        status: outcome.status,
        message: outcome.message,
        toolsUsed: outcome.toolsUsed,
        cancelled: outcome.cancelled === true,
      });
      return outcome;
    };

    let state = initialShisoConversation();
    let outcome = await runTurn(state, scenario.userMessage, false);
    let followUpUsed: string | null = null;
    if (
      scenario.followUp !== null
      && outcome.ok
      && workingImported === null
      && !outcome.toolsUsed.includes('import_recipe')
    ) {
      followUpUsed = scenario.followUp;
      state = outcome.state;
      outcome = await runTurn(state, scenario.followUp, true);
    }

    if (workingImported !== null && savedFiles.length > 0) {
      const readback = parseObsidianRecipeMarkdown(
        savedFiles[0]!.markdown,
        workingImported.recipe.fileName,
        savedFiles[0]!.path,
      );
      if (!readback.title || readback.frontmatter?.source_url !== workingImported.recipe.frontmatter?.source_url) {
        failure = failure ?? 'canonical_save_readback_mismatch';
      }
    }

    results.push({
      id: scenario.id,
      userMessage: scenario.userMessage,
      followUpUsed,
      requestedAuthor: requestedAuthor ?? null,
      modelCalls: modelResponses.length,
      toolObservations: observations,
      modelResponses,
      failure,
      importObserved: workingImported !== null,
      savedObserved: savedFiles.length > 0 && scenario.saveRequested,
      workingRecipe: workingImported === null
        ? null
        : {
            title: workingImported.recipe.title,
            sourceUrl: workingImported.origin.sourceUrl,
            sourceAttribution: workingImported.sourceAttribution ?? null,
            author: workingImported.author ?? null,
            authorIdentity: workingImported.authorIdentity,
            ingredientCount: workingImported.recipe.ingredients.length,
            stepCount: workingImported.recipe.instructions.length,
            savedToDisposableVault: savedFiles.length > 0,
            savedFiles: savedFiles.map((file) => ({
              path: relative(vaultRoot, file.path),
              markdown: file.markdown,
            })),
          },
      savedFiles: savedFiles.map((file) => file.path),
      disposableVaultRoot: vaultRoot,
      latencyMs: Math.round(performance.now() - started),
    });
  }
} finally {
  const report = {
    version: 'kci01_f2_live_acceptance_v1',
    generatedAt: new Date().toISOString(),
    liveAuthorized: true,
    provider: 'chatgpt-plan',
    model: MODEL,
    productionProfileRead: false,
    productionCredentialsCopiedOrRead: false,
    productionVaultsTouched: false,
    disposableRoot,
    disposableVaultDeletedAfterCapture: true,
    stats,
    liveDiscoveryObserved: stats.discoveryCalls > 0,
    liveImportObserved: results.some((entry) => entry.importObserved === true),
    liveCanonicalSaveObserved: results.some((entry) => entry.savedObserved === true),
    liveSuccessObserved: results.find((entry) => entry.id === 'repro-1-bobby-flay-import-vault')?.importObserved === true
      && results.find((entry) => entry.id === 'repro-1-bobby-flay-import-vault')?.savedObserved === true
      && results.find((entry) => entry.id === 'repro-2-gordon-ramsay-review-do-it')?.importObserved === true
      && results.find((entry) => entry.id === 'repro-2-gordon-ramsay-review-do-it')?.savedObserved === false
      && stats.discoveryCalls > 0
      && stats.importCalls > 0,
    scenarios: results,
    note: 'Live evidence is reported only from actual capability observations. A missing/refused import, author mismatch or unavailable provider is a failed live observation, not hidden success.',
  };
  writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  rmSync(vaultRoot, { recursive: true, force: true });
  console.log(JSON.stringify({
    out: OUT,
    model: MODEL,
    stats,
    liveDiscoveryObserved: report.liveDiscoveryObserved,
    liveImportObserved: report.liveImportObserved,
    liveCanonicalSaveObserved: report.liveCanonicalSaveObserved,
    liveSuccessObserved: report.liveSuccessObserved,
  }));
}
