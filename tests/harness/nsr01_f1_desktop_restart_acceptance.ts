/**
 * TKC-NSR-01-F1 — disposable native desktop acceptance.
 *
 * Proves the owner Sushi acceptance path through the REAL Electron desktop
 * process and the BUILT production server on a disposable Vault:
 *
 *   initial saved review (15 lines: 5 resolved, 10 unresolved)
 *   -> Advanced Nutrition -> Ask SHISO -> Completion -> Apply -> Save
 *   -> canonical Markdown readback -> close/reopen Advanced Nutrition
 *   -> terminate the entire first desktop process group
 *   -> launch a new desktop process on the same disposable Vault/profile
 *   -> verify identical persisted coverage, provenance and nutrient totals.
 *
 * All provider/network responses are scripted at the CDP boundary. No live
 * provider, credential, production Vault, or personal recipe is used.
 *
 * Run with the repository's supported TypeScript runtime (the same runtime
 * used by the package scripts):
 *
 *   npx tsx tests/harness/nsr01_f1_desktop_restart_acceptance.ts
 *
 * The compatibility launcher `scripts/nsr01_f1_desktop_restart_acceptance.ts`
 * runs this same harness. The test-only harness lives under `tests/harness/`
 * so no production script surface imports the AI-5A product-access contract.
 *
 * Both desktop health observations must equal the exact expected candidate
 * commit. By default that is `git rev-parse HEAD`; it may be pinned explicitly
 * with NSR01_EXPECTED_BUILD_COMMIT=<40-hex-sha>.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CdpClient, sleep, waitForHttp } from '../../scripts/browserHarness/cdpBrowser';
import {
  buildNsr01F1SushiFixture,
  NSR01_F1_SUSHI_PATH,
} from '../fixtures/nsr01F1SushiFixture';
import { parseObsidianRecipeMarkdown } from '../../src/utils/markdownParser';
import { NUTRITION_PRODUCT_ACCESS_VERSION } from '../../src/core/nutritionV2/nutritionProductAccess';
import type { ObsidianRecipe } from '../../src/types';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron');
const EVIDENCE_DIR = '/tmp/opencode/nsr01-f1-desktop-evidence';
const RUN_ROOT = `/tmp/opencode/nsr01-f1-desktop-run-${Date.now()}`;
const ACTIVE_DESKTOPS = new Set<ChildProcess>();

const passed: string[] = [];
const failures: string[] = [];
function check(name: string, ok: boolean, detail?: string): boolean {
  if (ok) {
    passed.push(name);
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failures.push(detail ? `${name} — ${detail}` : name);
    console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
  return ok;
}

async function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

interface ScriptedProcessor {
  mode: 'first' | 'second';
  firstObservation: any | null;
  secondObservation: any | null;
  firstSavedObservation: any | null;
  secondSavedObservation: any | null;
  readonly turnBodies: any[];
  readonly nutritionRequests: any[];
}

interface TurnDecision {
  readonly kind: 'tool_request';
  readonly tool: string;
  readonly args: Record<string, unknown>;
}

function contributionForLine(
  recipeDigest: string,
  line: { readonly line_ref: string; readonly text: string },
  index: number,
): Record<string, unknown> {
  return {
    line_ref: line.line_ref,
    ingredient: line.text,
    quantity_basis: `Scripted disposal estimate for authored line ${index + 1}; synthetic acceptance fixture.`,
    weight_grams: 20 + index * 3,
    classification: 'ai_estimate',
    confidence: 'medium',
    disposition: 'edible',
    exclusion_role: 'none',
    exclusion_assumption: '',
    nutrients: {
      calories: { amount: 35 + index * 4, unit: 'kcal' },
      protein: { amount: 1, unit: 'g' },
      carbohydrates: { amount: 4, unit: 'g' },
      fat: { amount: 1.5, unit: 'g' },
      fiber: { amount: 0.4, unit: 'g' },
      sodium: { amount: 80, unit: 'mg' },
    },
    unknown_nutrients: [],
    assumptions: ['Scripted acceptance fixture; not real nutrition data.'],
    sources: [],
  };
}

function parseJsonBody(postData: string | undefined): any {
  if (!postData) return null;
  try { return JSON.parse(postData); } catch { return null; }
}

function fulfill(cdp: CdpClient, requestId: string, status: number, body: unknown): void {
  void cdp.send('Fetch.fulfillRequest', {
    requestId,
    responseCode: status,
    responseHeaders: [
      { name: 'Content-Type', value: 'application/json' },
      { name: 'Cache-Control', value: 'no-store' },
    ],
    body: Buffer.from(JSON.stringify(body), 'utf8').toString('base64'),
  });
}

const FIRST_DECISIONS: ReadonlyArray<TurnDecision> = [
  { kind: 'tool_request', tool: 'run_nutrition_analysis', args: { tool: 'run_nutrition_analysis' } },
  { kind: 'tool_request', tool: 'complete_nutrition', args: { tool: 'complete_nutrition' } },
  { kind: 'tool_request', tool: 'apply_nutrition_review', args: { tool: 'apply_nutrition_review' } },
  { kind: 'tool_request', tool: 'save_working_recipe', args: { tool: 'save_working_recipe' } },
  { kind: 'tool_request', tool: 'get_nutrition_review', args: { tool: 'get_nutrition_review', include_ingredients: false } },
];

const SECOND_DECISIONS: ReadonlyArray<TurnDecision> = [
  { kind: 'tool_request', tool: 'get_nutrition_review', args: { tool: 'get_nutrition_review', include_ingredients: true } },
];

interface LaunchOptions {
  readonly origin: string;
  readonly cdpPort: number;
  readonly env: NodeJS.ProcessEnv;
  readonly processor: ScriptedProcessor;
  readonly unresolvedRefs: ReadonlySet<string>;
  readonly cdp: { current: CdpClient | null };
}

interface LaunchedDesktop {
  readonly child: ChildProcess;
  readonly cdp: CdpClient;
  readonly logs: string[];
  evaluate(expression: string): Promise<any>;
  waitFor(expression: string, timeoutMs: number, label: string): Promise<void>;
  killProcessGroup(): Promise<void>;
}

function attachFetchInterceptor(
  cdp: CdpClient,
  origin: string,
  processor: ScriptedProcessor,
  unresolvedRefs: ReadonlySet<string>,
): void {
  let firstTurnIndex = 0;
  let secondTurnIndex = 0;
  cdp.on('Fetch.requestPaused', (params: any) => {
    const url = String(params.request?.url ?? '');
    let pathname = '';
    try { pathname = new URL(url).pathname; } catch { /* ignore */ }
    if (!url.startsWith(origin) || !pathname.startsWith('/api/')) {
      void cdp.send('Fetch.continueRequest', { requestId: params.requestId });
      return;
    }
    if (pathname === '/api/providers') {
      fulfill(cdp, params.requestId, 200, {
        providers: [{
          id: 'chatgpt-plan',
          providerId: 'chatgpt-plan',
          configured: true,
          available: true,
          enabled: true,
          capabilities: { structuredOutput: false, nutritionTextAdapter: true },
        }],
      });
      return;
    }
    if (pathname === '/api/nutrition/product-access') {
      fulfill(cdp, params.requestId, 200, {
        ok: true,
        version: NUTRITION_PRODUCT_ACCESS_VERSION,
        tier: 'ai_advanced',
      });
      return;
    }
    if (pathname === '/api/nutrition/branded-foods/search' || pathname === '/api/nutrition/branded-foods/verify') {
      fulfill(cdp, params.requestId, 503, {
        ok: false,
        code: 'USDA_BRANDED_LOOKUP_NOT_CONFIGURED',
        message: 'USDA Branded food lookup is not configured for the disposable fixture.',
      });
      return;
    }
    if (pathname === '/api/nutrition/research-ingredients') {
      fulfill(cdp, params.requestId, 503, {
        ok: false,
        code: 'WEB_RESEARCH_UNAVAILABLE',
        message: 'The scripted disposition provider does not support grounded web research.',
      });
      return;
    }
    if (pathname === '/api/shiso/nutrition') {
      const body = parseJsonBody(params.request?.postData);
      if (body === null || typeof body !== 'object') {
        fulfill(cdp, params.requestId, 400, { ok: false, code: 'invalid_request' });
        return;
      }
      processor.nutritionRequests.push(body);
      const requestRecipe = body.recipe ?? {};
      const canonical = JSON.stringify({
        title: String(requestRecipe.title ?? '').slice(0, 200),
        servings: requestRecipe.servings,
        ingredients: requestRecipe.ingredients,
        instructions: requestRecipe.instructions,
      });
      const recipeDigest = createHash('sha256').update(canonical).digest('hex');
      const contributions = (Array.isArray(requestRecipe.ingredients) ? requestRecipe.ingredients : [])
        .filter((line: any) => unresolvedRefs.has(String(line?.line_ref ?? '')))
        .map((line: any, index: number) => contributionForLine(recipeDigest, line, index));
      fulfill(cdp, params.requestId, 200, {
        ok: true,
        recipe_digest: recipeDigest,
        servings: requestRecipe.servings,
        contributions,
      });
      return;
    }
    if (pathname === '/api/shiso/turn') {
      const body = parseJsonBody(params.request?.postData);
      processor.turnBodies.push(body);
      if (body?.observation?.tool === 'get_nutrition_review') {
        if (processor.mode === 'first') processor.firstObservation = body.observation;
        else processor.secondObservation = body.observation;
      }
      const decisions = processor.mode === 'first' ? FIRST_DECISIONS : SECOND_DECISIONS;
      const index = processor.mode === 'first' ? firstTurnIndex++ : secondTurnIndex++;
      const decision = decisions[index];
      if (decision !== undefined) {
        fulfill(cdp, params.requestId, 200, {
          ok: true,
          kind: 'tool_request',
          tool: decision.tool,
          args: decision.args,
          model_invocations_used: index + 1,
          tool_calls_used: index,
          provider_id: 'scripted-nsr01-f1',
          model: 'scripted-nsr01-f1',
        });
        return;
      }
      if (body?.observation?.tool === 'get_nutrition_review') {
        const data = body.observation.data;
        if (processor.mode === 'first') processor.firstSavedObservation = data?.saved_nutrition ?? null;
        else processor.secondSavedObservation = data?.saved_nutrition ?? null;
      }
      fulfill(cdp, params.requestId, 200, {
        ok: true,
        kind: 'reply',
        text: 'Disposable Sushi acceptance step finished.',
        proposals: [],
        model_invocations_used: index + 1,
        tool_calls_used: index,
        provider_id: 'scripted-nsr01-f1',
        model: 'scripted-nsr01-f1',
      });
      return;
    }
    void cdp.send('Fetch.continueRequest', { requestId: params.requestId });
  });
}

async function connectPage(cdpPort: number, origin: string): Promise<CdpClient> {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`, { signal: AbortSignal.timeout(2000) })).json() as Array<{
        type?: string; url?: string; webSocketDebuggerUrl?: string;
      }>;
      const page = list.find((entry) => entry.type === 'page' && typeof entry.webSocketDebuggerUrl === 'string' && entry.url?.startsWith(origin));
      if (page?.webSocketDebuggerUrl) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise<void>((resolveOpen, rejectOpen) => {
          ws.addEventListener('open', () => resolveOpen(), { once: true });
          ws.addEventListener('error', () => rejectOpen(new Error('CDP page websocket failed')), { once: true });
        });
        return new CdpClient(ws);
      }
    } catch { /* wait */ }
    await sleep(300);
  }
  throw new Error('Electron page CDP target did not appear');
}

async function launchDesktop(options: LaunchOptions): Promise<LaunchedDesktop> {
  const logs: string[] = [];
  const child = spawn(
    ELECTRON,
    ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', `--remote-debugging-port=${options.cdpPort}`, ROOT],
    {
      cwd: ROOT,
      env: options.env,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  ACTIVE_DESKTOPS.add(child);
  child.stdout?.on('data', (chunk) => {
    const text = String(chunk);
    logs.push(text);
    if (logs.length > 120) logs.shift();
  });
  child.stderr?.on('data', (chunk) => {
    const text = String(chunk);
    logs.push(text);
    if (logs.length > 120) logs.shift();
  });

  await waitForHttp(`${options.origin}/api/health`, 60000);
  console.log('  [launch] health ready', options.origin);
  const cdp = await connectPage(options.cdpPort, options.origin);
  console.log('  [launch] CDP page connected', options.cdpPort);
  options.cdp.current = cdp;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('DOM.enable');
  await cdp.send('Network.enable');
  // Register the paused-request listener BEFORE enabling Fetch so no paused
  // request can be emitted before the listener exists.
  attachFetchInterceptor(cdp, options.origin, options.processor, options.unresolvedRefs);
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: `${options.origin}/api/*`, requestStage: 'Request' }] });
  console.log('  [launch] Fetch interception ready');

  const evaluate = async (expression: string): Promise<any> => {
    const result = await Promise.race([
      cdp.send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
        userGesture: true,
      }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Runtime.evaluate timed out')), 20000)),
    ]);
    if (result.exceptionDetails) {
      throw new Error(`evaluate failed: ${String(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text).slice(0, 500)}`);
    }
    return result.result?.value;
  };
  const waitFor = async (expression: string, timeoutMs: number, label: string): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      try {
        if (await evaluate(expression)) return;
      } catch { /* transient navigation/context errors are retried */ }
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
      await sleep(150);
    }
  };

  // Wait for the initial auto-restored Vault page to settle before reloading
  // with the isolated provider preference (interrupting the first restore can
  // leave the renderer mid-transition).
  await waitFor(
    `document.body && /California-Style Sushi Rolls/.test(document.body.innerText || '')`,
    45000,
    'initial desktop app loaded with the disposable Vault recipe',
  );
  await evaluate(`(() => {
    localStorage.setItem('kitchen.codex.aiSelections.v1', JSON.stringify({
      textAi: {
        mode: 'user_selected',
        providerId: 'chatgpt-plan',
        modelId: 'gpt-plan-test',
        credentialSource: 'native_plan',
        accountKey: 'acct_0123456789abcdef0123456789abcdef'
      },
      imageAi: { mode: 'server_default' }
    }));
    return true;
  })()`);
  console.log('  [launch] reloading renderer with disposable profile');
  // Do not await the reload acknowledgement: the renderer context is replaced
  // and later Runtime.evaluate calls observe the new document.
  void cdp.send('Page.reload', { ignoreCache: true }).catch(() => undefined);
  await sleep(700);
  await waitFor(
    `document.body && /California-Style Sushi Rolls/.test(document.body.innerText || '')`,
    45000,
    'desktop app loaded with the disposable Vault recipe',
  );

  console.log('  [launch] recipe loaded and ready');
  const killProcessGroup = async (): Promise<void> => {
    if (child.exitCode !== null) { ACTIVE_DESKTOPS.delete(child); return; }
    try {
      if (process.platform !== 'win32' && child.pid !== undefined) process.kill(-child.pid, 'SIGTERM');
      else child.kill('SIGTERM');
    } catch { /* already gone */ }
    const deadline = Date.now() + 10000;
    while (child.exitCode === null && Date.now() < deadline) await sleep(150);
    if (child.exitCode === null) {
      try {
        if (process.platform !== 'win32' && child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch { /* ignore */ }
      await sleep(500);
    }
    ACTIVE_DESKTOPS.delete(child);
  };

  return { child, cdp, logs, evaluate, waitFor, killProcessGroup };
}

async function clickRecipe(evaluate: (e: string) => Promise<any>, waitFor: (e: string, t: number, l: string) => Promise<void>): Promise<void> {
  const clicked = await evaluate(`(() => {
    const title = 'California-Style Sushi Rolls';
    const direct = document.getElementById('recipe-card-' + title + '.md')
      || document.getElementById('featured-title-' + title + '.md');
    if (direct) {
      const btn = direct.tagName === 'BUTTON' ? direct : direct.querySelector('button') || direct;
      btn.click();
      return true;
    }
    const buttons = Array.from(document.querySelectorAll('button'));
    const match = buttons.find((b) => (b.textContent || '').includes(title));
    if (match) { match.click(); return true; }
    return false;
  })()`);
  if (!clicked) throw new Error('Disposable Sushi recipe control was not found in the gallery');
  await waitFor(`!!document.getElementById('advanced-nutrition-card') || /Ingredients/.test(document.body?.innerText || '')`, 30000, 'recipe detail');
}

async function openAdvancedNutritionForExistingSaved(
  desktop: LaunchedDesktop,
): Promise<void> {
  const { evaluate, waitFor } = desktop;
  const opened = await evaluate(`(() => {
    const open = document.querySelector('[data-testid="advanced-nutrition-open"]');
    if (open) { open.click(); return 'open'; }
    return 'missing';
  })()`);
  if (opened !== 'open') throw new Error('Advanced Nutrition open control missing');
  await waitFor(
    `!!document.querySelector('[data-testid="saved-advanced-status"]') || !!document.querySelector('[data-testid="advanced-nutrition-analyze"]') || /Advanced Nutrition/.test(document.body?.innerText || '')`,
    30000,
    'Advanced Nutrition dialog',
  );
  // A saved block opens its saved report first; initialize the editable working
  // review through the explicit Edit / Re-analyze control.
  const editClicked = await evaluate(`(() => {
    const button = document.querySelector('[data-testid="saved-advanced-edit"]')
      || Array.from(document.querySelectorAll('button')).find((b) => /Edit \\/ Re-analyze Nutrition/i.test(b.textContent || ''));
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (editClicked) {
    await waitFor(
      `!!document.querySelector('[data-testid="advanced-nutrition-ask-shiso"]') && !!document.querySelector('[data-testid="advanced-nutrition-analyze"]')`,
      30000,
      'editable Advanced Nutrition workspace',
    );
  }
  await sleep(500);
}

async function ensureStandingAuthority(desktop: LaunchedDesktop): Promise<void> {
  const { evaluate, waitFor } = desktop;
  const toggled = await evaluate(`(() => {
    const toggle = document.querySelector('[data-testid="shiso-nutrition-authority-toggle"]');
    if (!toggle) return 'missing';
    if (!toggle.checked) toggle.click();
    return toggle.checked ? 'enabled' : 'pending';
  })()`);
  if (toggled === 'missing') throw new Error('Standing nutrition authority toggle missing');
  await waitFor(
    `document.querySelector('[data-testid="shiso-nutrition-authority-toggle"]')?.checked === true`,
    15000,
    'standing nutrition authority enabled',
  );
}

async function openShisoFromAdvanced(desktop: LaunchedDesktop): Promise<void> {
  const { evaluate, waitFor } = desktop;
  const clicked = await evaluate(`(() => {
    const button = document.querySelector('[data-testid="advanced-nutrition-ask-shiso"]');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (!clicked) throw new Error('Ask Shiso control missing in Advanced Nutrition');
  await waitFor(
    `!!document.querySelector('textarea[placeholder="Ask Shiso…"]')`,
    20000,
    'SHISO composer',
  );
}

async function sendShisoMessage(desktop: LaunchedDesktop, message: string): Promise<void> {
  const { evaluate, waitFor } = desktop;
  const sent = await evaluate(`(() => {
    const ta = document.querySelector('textarea[placeholder="Ask Shiso…"]');
    if (!ta) return 'no-textarea';
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (!setter) return 'no-setter';
    setter.call(ta, ${JSON.stringify(message)});
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    const buttons = Array.from(document.querySelectorAll('button'));
    const send = buttons.find((b) => (b.getAttribute('aria-label') || '') === 'Send' || (b.textContent || '').trim() === 'Send');
    if (!send) return 'no-send';
    send.click();
    return 'sent';
  })()`);
  if (sent !== 'sent') throw new Error(`Could not send SHISO message: ${sent}`);
  await waitFor(
    `/Disposable Sushi acceptance step finished\\./.test(document.body?.innerText || '')`,
    45000,
    'scripted SHISO turn completion',
  );
}

function blockSummary(block: any): {
  schema: number;
  status: string;
  sources: string[];
  ingredient_refs: string[];
  ai_refs: string[];
  unresolved_refs: string[];
  total_refs: number;
} {
  const ingredientRefs = (block.ingredients ?? []).map((entry: any) => entry.line_ref);
  const aiRefs = (block.ai_contributions ?? []).map((entry: any) => entry.line_ref);
  const unresolvedRefs = (block.unresolved ?? []).map((entry: any) => entry.line_ref);
  return {
    schema: block.schema,
    status: block.status,
    sources: [...(block.sources ?? [])],
    ingredient_refs: ingredientRefs,
    ai_refs: aiRefs,
    unresolved_refs: unresolvedRefs,
    total_refs: new Set([...ingredientRefs, ...aiRefs]).size,
  };
}

function stableObservationSummary(observation: any): any {
  if (observation === null || observation === undefined) return null;
  return {
    state: observation.state,
    current: observation.current,
    coverage: observation.coverage,
    provenance: observation.provenance,
    totals: observation.totals,
    nutrients: observation.nutrients,
    notes: observation.notes,
    line_refs: observation.line_refs,
  };
}

async function main(): Promise<void> {
  if (!existsSync(ELECTRON)) throw new Error(`Electron binary missing: ${ELECTRON}`);
  const expectedBuildCommit = (
    process.env.NSR01_EXPECTED_BUILD_COMMIT?.trim()
    || execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim()
  ).toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(expectedBuildCommit)) {
    throw new Error(`Expected a 40-hex candidate commit, got: ${expectedBuildCommit}`);
  }
  if (!existsSync(join(ROOT, 'dist', 'server.cjs'))) throw new Error('dist/server.cjs is missing; run production build first');
  if (!existsSync(join(ROOT, 'desktop', 'native', 'tkc_vault.node'))) {
    throw new Error('desktop/native/tkc_vault.node is missing; run npm run build:desktop:native first');
  }
  rmSync(RUN_ROOT, { recursive: true, force: true });
  mkdirSync(EVIDENCE_DIR, { recursive: true });

  const fixture = await buildNsr01F1SushiFixture();
  const docsRoot = join(RUN_ROOT, 'documents');
  const vaultRoot = join(docsRoot, 'The Kitchen Codex', 'My Recipe Vault');
  const recipePath = join(vaultRoot, NSR01_F1_SUSHI_PATH);
  await mkdir(dirname(recipePath), { recursive: true });
  await mkdir(join(vaultRoot, '.kitchen-codex'), { recursive: true });
  await mkdir(join(RUN_ROOT, 'xdg-config'), { recursive: true });
  await writeFile(
    join(vaultRoot, '.kitchen-codex', 'initialization.json'),
    JSON.stringify({ status: 'complete', completedAt: '2027-01-01T00:00:00.000Z' }, null, 2),
    'utf8',
  );
  await writeFile(recipePath, fixture.markdown, 'utf8');
  const initialParsed = parseObsidianRecipeMarkdown(fixture.markdown, 'California-Style Sushi Rolls.md', NSR01_F1_SUSHI_PATH) as ObsidianRecipe;
  const initialBlock = initialParsed.codexNutrition as any;
  console.log('INITIAL FIXTURE', JSON.stringify({
    lines: (fixture.block as any).basis === 'total' ? ((fixture.block as any).ingredients ?? []).length + ((fixture.block as any).unresolved ?? []).length : 15,
    resolved: initialBlock?.ingredients?.length,
    unresolved: initialBlock?.unresolved?.length,
    schema: initialBlock?.schema,
  }));
  check(
    'disposable Sushi fixture starts with a saved review of 5 resolved and 10 unresolved lines',
    initialBlock?.ingredients?.length === 5 && initialBlock?.unresolved?.length === 10,
    `ingredients=${initialBlock?.ingredients?.length} unresolved=${initialBlock?.unresolved?.length}`,
  );
  check(
    'disposable Sushi fixture has 15 authored ingredient lines',
    (fixture.block as any).basis === 'total' && (fixture.resolvedLineRefs.length + fixture.unresolvedLineRefs.length) === 15,
  );

  const appPort = await freePort();
  const cdpPort1 = await freePort();
  const origin = `http://127.0.0.1:${appPort}`;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    XDG_CONFIG_HOME: join(RUN_ROOT, 'xdg-config'),
    TKC_DESKTOP_DOCUMENTS_ROOT: docsRoot,
    TKC_DESKTOP_PORT: String(appPort),
    KITCHEN_CODEX_NUTRITION_PRODUCT_TIER: 'ai_advanced',
    CI: '1',
    GEMINI_API_KEY: '',
    GOOGLE_API_KEY: '',
    OPENROUTER_API_KEY: '',
    AI_ENDPOINT_TOKEN: '',
  };
  delete env.ELECTRON_RUN_AS_NODE;

  const processor: ScriptedProcessor = {
    mode: 'first',
    firstObservation: null,
    secondObservation: null,
    firstSavedObservation: null,
    secondSavedObservation: null,
    turnBodies: [],
    nutritionRequests: [],
  };
  const unresolvedRefs = new Set(fixture.unresolvedLineRefs);
  let desktop = await launchDesktop({
    origin,
    cdpPort: cdpPort1,
    env,
    processor,
    unresolvedRefs,
    cdp: { current: null },
  });

  const health1 = await (await fetch(`${origin}/api/health`)).json() as any;
  console.log('PROCESS 1', JSON.stringify({ pid: desktop.child.pid, port: appPort, cdpPort: cdpPort1, buildCommit: health1.buildCommit, expectedBuildCommit }));
  check(
    'first desktop process health reports the exact expected candidate commit',
    health1?.status === 'ok' && health1?.buildCommit === expectedBuildCommit,
    `expected=${expectedBuildCommit} observed=${String(health1?.buildCommit)}`,
  );
  await clickRecipe(desktop.evaluate, desktop.waitFor);
  await openAdvancedNutritionForExistingSaved(desktop);
  await ensureStandingAuthority(desktop);
  await openShisoFromAdvanced(desktop);
  await sendShisoMessage(desktop, 'Analyze the nutrition for this recipe.');
  await sleep(500);

  const afterFirstMarkdown = await readFile(recipePath, 'utf8');
  const afterFirstParsed = parseObsidianRecipeMarkdown(afterFirstMarkdown, 'California-Style Sushi Rolls.md', NSR01_F1_SUSHI_PATH) as ObsidianRecipe;
  const afterFirstBlock = afterFirstParsed.codexNutrition as any;
  const afterFirstSummary = afterFirstBlock ? blockSummary(afterFirstBlock) : null;
  console.log('AFTER PROCESS 1 MARKDOWN', JSON.stringify(afterFirstSummary));
  check(
    'desktop SHISO completion applied and saved the complete 15-line review to physical Markdown',
    afterFirstSummary !== null
      && afterFirstSummary.ingredient_refs.length === 5
      && afterFirstSummary.ai_refs.length === 10
      && afterFirstSummary.unresolved_refs.length === 0
      && afterFirstSummary.total_refs === 15,
    JSON.stringify(afterFirstSummary),
  );
  check(
    'saved Markdown carries both USDA source-backed and AI-estimated provenance',
    afterFirstSummary !== null
      && afterFirstSummary.sources.includes('usda_fdc')
      && afterFirstSummary.sources.includes('ai_estimate'),
    JSON.stringify(afterFirstSummary?.sources),
  );
  check(
    'every initially unresolved line is represented by a saved estimate contribution',
    fixture.unresolvedLineRefs.every((ref) => afterFirstSummary?.ai_refs.includes(ref)),
  );
  const firstSavedObservation = processor.firstSavedObservation;
  check(
    'first desktop process observed the saved review as current and complete',
    firstSavedObservation !== null
      && firstSavedObservation?.state === 'saved'
      && firstSavedObservation?.current === true
      && firstSavedObservation?.coverage?.total === 15
      && firstSavedObservation?.coverage?.resolved === 15
      && firstSavedObservation?.coverage?.unresolved === 0,
    JSON.stringify(firstSavedObservation?.coverage),
  );

  // Close and reopen Advanced Nutrition in the same desktop process.
  await desktop.evaluate(`(() => {
    const btn = document.querySelector('button[aria-label="Close Shiso"]') || Array.from(document.querySelectorAll('button')).find((b) => /Close Shiso/i.test(b.getAttribute('aria-label') || '') || /Close Shiso/i.test(b.textContent || ''));
    if (btn) btn.click();
    return true;
  })()`);
  await sleep(500);
  await desktop.evaluate(`(() => {
    const closeSaved = document.querySelector('button[aria-label="Close saved Advanced Nutrition report"]')
      || document.querySelector('button[aria-label="Close working Advanced Nutrition report"]');
    if (closeSaved) { closeSaved.click(); return true; }
    const close = document.querySelector('[data-testid="advanced-nutrition-close-without-saving"]')
      || document.querySelector('button[aria-label="Close Advanced Nutrition"]');
    if (close) { close.click(); return true; }
    return false;
  })()`);
  await desktop.waitFor(
    `!document.querySelector('[data-testid="saved-advanced-status"]') && !document.querySelector('[role="dialog"][aria-labelledby="advanced-nutrition-title"]')`,
    15000,
    'Advanced Nutrition closed',
  );
  const reopenClicked = await desktop.evaluate(`(() => {
    const open = document.querySelector('[data-testid="advanced-nutrition-open"]');
    if (!open) return false;
    open.click();
    return true;
  })()`);
  check('Advanced Nutrition can be closed and reopened in the first desktop process', reopenClicked === true);
  await desktop.waitFor(
    `!!document.querySelector('[data-testid="saved-advanced-status"]')`,
    20000,
    'reopened saved Advanced Nutrition report',
  );
  const reopenedDialogText = await desktop.evaluate(`(document.querySelector('[data-testid="saved-advanced-status"]')?.closest('[role="dialog"]')?.innerText || '').slice(0, 4000)`);
  console.log('REOPENED DIALOG TEXT', String(reopenedDialogText ?? '').slice(0, 800));
  check(
    'reopened Advanced Nutrition displays the saved report with 15 of 15 lines accounted for',
    /15 of 15 ingredient lines accounted for/.test(String(reopenedDialogText ?? ''))
      && /Saved result/.test(String(reopenedDialogText ?? '')),
    String(reopenedDialogText ?? '').slice(0, 300),
  );

  // Complete termination of the first desktop process group.
  const firstPid = desktop.child.pid;
  desktop.cdp.close();
  await desktop.killProcessGroup();
  let firstPortClosed = false;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      await fetch(`${origin}/api/health`);
      await sleep(200);
    } catch {
      firstPortClosed = true;
      break;
    }
  }
  check('first desktop application process and local server are completely terminated', firstPortClosed, `pid=${firstPid}`);
  await sleep(700);

  // Launch a brand-new desktop process with the same disposable profile/Vault.
  processor.mode = 'second';
  const cdpPort2 = await freePort();
  desktop = await launchDesktop({
    origin,
    cdpPort: cdpPort2,
    env,
    processor,
    unresolvedRefs,
    cdp: { current: null },
  });
  const health2 = await (await fetch(`${origin}/api/health`)).json() as any;
  console.log('PROCESS 2', JSON.stringify({ pid: desktop.child.pid, port: appPort, cdpPort: cdpPort2, buildCommit: health2.buildCommit, expectedBuildCommit }));
  check(
    'restarted desktop process health reports the exact expected candidate commit',
    health2?.status === 'ok' && health2?.buildCommit === expectedBuildCommit,
    `expected=${expectedBuildCommit} observed=${String(health2?.buildCommit)}`,
  );
  check('new desktop process has a different PID from the terminated process', desktop.child.pid !== firstPid, `pid=${desktop.child.pid}`);

  const afterRestartMarkdown = await readFile(recipePath, 'utf8');
  check('restart leaves the persisted Markdown byte-for-byte unchanged', afterRestartMarkdown === afterFirstMarkdown);
  const afterRestartParsed = parseObsidianRecipeMarkdown(afterRestartMarkdown, 'California-Style Sushi Rolls.md', NSR01_F1_SUSHI_PATH) as ObsidianRecipe;
  const afterRestartBlock = afterRestartParsed.codexNutrition as any;
  const afterRestartSummary = afterRestartBlock ? blockSummary(afterRestartBlock) : null;
  check(
    'physical Markdown reparses after restart with identical coverage and provenance',
    JSON.stringify(afterRestartSummary) === JSON.stringify(afterFirstSummary),
    JSON.stringify(afterRestartSummary),
  );

  await clickRecipe(desktop.evaluate, desktop.waitFor);
  await desktop.evaluate(`(() => {
    const open = document.querySelector('[data-testid="advanced-nutrition-open"]');
    if (open) open.click();
    return true;
  })()`);
  await desktop.waitFor(
    `!!document.querySelector('[data-testid="saved-advanced-status"]')`,
    30000,
    'restarted saved Advanced Nutrition report',
  );
  const restartDialogText = await desktop.evaluate(`(document.querySelector('[data-testid="saved-advanced-status"]')?.closest('[role="dialog"]')?.innerText || '').slice(0, 4000)`);
  check(
    'restarted Advanced Nutrition reopens the saved report from disk with 15 of 15 lines accounted for',
    /15 of 15 ingredient lines accounted for/.test(String(restartDialogText ?? ''))
      && /Saved result/.test(String(restartDialogText ?? '')),
    String(restartDialogText ?? '').slice(0, 300),
  );
  await desktop.evaluate(`(() => {
    const closeSaved = document.querySelector('button[aria-label="Close saved Advanced Nutrition report"]');
    if (closeSaved) { closeSaved.click(); return true; }
    const close = document.querySelector('[data-testid="advanced-nutrition-close-without-saving"]') || document.querySelector('button[aria-label="Close Advanced Nutrition"]');
    if (close) close.click();
    return true;
  })()`);
  await sleep(300);
  await desktop.evaluate(`(() => {
    const entry = document.querySelector('[data-testid="recipe-shiso-entry"]');
    if (entry) entry.click();
    return true;
  })()`);
  await desktop.waitFor(`!!document.querySelector('textarea[placeholder="Ask Shiso…"]')`, 20000, 'restarted SHISO composer');
  await sendShisoMessage(desktop, 'Show the saved nutrition for this recipe.');
  await sleep(500);

  const secondSavedObservation = processor.secondSavedObservation;
  const firstSummary = stableObservationSummary(firstSavedObservation);
  const secondSummary = stableObservationSummary(secondSavedObservation);
  check(
    'new desktop process hydrates identical saved coverage, provenance and nutrient totals',
    firstSummary !== null
      && secondSummary !== null
      && JSON.stringify(firstSummary) === JSON.stringify(secondSummary),
    JSON.stringify({ first: firstSummary?.coverage, second: secondSummary?.coverage }),
  );
  check(
    'restarted observation reports the saved review current with 15 resolved lines and 10 estimates',
    secondSavedObservation !== null
      && secondSavedObservation?.state === 'saved'
      && secondSavedObservation?.current === true
      && secondSavedObservation?.coverage?.total === 15
      && secondSavedObservation?.coverage?.resolved === 15
      && secondSavedObservation?.coverage?.ai_estimated === 10
      && secondSavedObservation?.coverage?.unresolved === 0,
    JSON.stringify(secondSavedObservation?.coverage),
  );

  // Save evidence for the implementation report.
  const evidence = {
    capturedAt: new Date().toISOString(),
    mode: 'real Electron desktop process restart on a disposable Vault',
    expected_build_commit: expectedBuildCommit,
    fixture: {
      title: 'California-Style Sushi Rolls',
      authored_lines: fixture.resolvedLineRefs.length + fixture.unresolvedLineRefs.length,
      initial_resolved: initialBlock?.ingredients?.length,
      initial_unresolved: initialBlock?.unresolved?.length,
      initial_schema: initialBlock?.schema,
    },
    process1: {
      pid: firstPid,
      buildCommit: health1.buildCommit,
      markdown_sha256: createHash('sha256').update(afterFirstMarkdown).digest('hex'),
      markdown_summary: afterFirstSummary,
      saved_observation: firstSummary,
      reached_finished: true,
      advanced_reopen_text: String(reopenedDialogText ?? '').slice(0, 1000),
    },
    process2: {
      pid: desktop.child.pid,
      buildCommit: health2.buildCommit,
      markdown_sha256: createHash('sha256').update(afterRestartMarkdown).digest('hex'),
      markdown_summary: afterRestartSummary,
      saved_observation: secondSummary,
      advanced_reopen_text: String(restartDialogText ?? '').slice(0, 1000),
    },
    checks: { passed, failed: failures },
    scripts: {
      first_turn_bodies: processor.turnBodies.filter((body) => body !== null).length,
      nutrition_requests: processor.nutritionRequests.length,
    },
  };
  writeFileSync(join(EVIDENCE_DIR, 'desktop-sushi-restart-evidence.json'), JSON.stringify(evidence, null, 2), 'utf8');
  writeFileSync(join(EVIDENCE_DIR, 'desktop-sushi-initial.md'), fixture.markdown, 'utf8');
  writeFileSync(join(EVIDENCE_DIR, 'desktop-sushi-after-process1.md'), afterFirstMarkdown, 'utf8');
  writeFileSync(join(EVIDENCE_DIR, 'desktop-sushi-after-restart.md'), afterRestartMarkdown, 'utf8');

  desktop.cdp.close();
  await desktop.killProcessGroup();
  await sleep(500);
  console.log(`\nNSR-01-F1 desktop restart acceptance: ${passed.length} passed, ${failures.length} failed`);
  console.log(`Evidence: ${join(EVIDENCE_DIR, 'desktop-sushi-restart-evidence.json')}`);
  if (failures.length > 0) {
    console.error('Failures:');
    for (const failure of failures) console.error(` - ${failure}`);
    process.exit(1);
  }
  process.exit(0);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  for (const child of ACTIVE_DESKTOPS) {
    try {
      if (process.platform !== 'win32' && child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
      else child.kill('SIGKILL');
    } catch { /* ignore */ }
  }
  process.exit(1);
});
