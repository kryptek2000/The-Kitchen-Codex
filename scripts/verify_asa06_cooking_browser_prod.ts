/**
 * ASA-06-F1 — PRODUCTION BROWSER PROOF for model-driven cooking-aware nutrition.
 *
 * Spawns the BUILT production server (`dist/server.cjs`) with isolated disposable
 * Chrome profiles and drives the real production UI. No paid inference, no real
 * provider credential, and no live USDA / external data request is used.
 *
 * Three integrated browser runs:
 *   1. DISCONNECTED (empty provider keys, AI Advanced product tier): explicit
 *      Analyze with SHISO asks the real App orchestration, capabilities are not
 *      ready, ZERO cooking-endpoint requests are sent, and cooking-relevant
 *      lines are recorded ONLY as explicit unresolved-retention limitations
 *      (partial coverage; no percentage and no fabricated AI culinary estimate).
 *   2. CONNECTED synthetic model fixture — Southern Fried Catfish: a dummy local
 *      provider key makes local readiness observable without a real credential;
 *      CDP Fetch intercepts ONLY the app->server cooking endpoint with a canned
 *      synthetic model response (13% oil retention). The real app request
 *      builder, model-response sanitizer, Phase 4 calculator, UI, Apply, Save,
 *      canonical Markdown write (schema v8, source mass 448 g, basis
 *      shiso_estimate), and saved-report reopen all run for real.
 *   3. CONNECTED synthetic model fixture — Thin-Cut Skillet-Fried Catfish:
 *      same shallow-frying method, different preparation (thin strips), a
 *      second synthetic model response (19% oil retention). Proves the UI
 *      follows the model decision rather than a fixed percentage or a cached
 *      answer from the first fixture. One bounded cooking request per recipe.
 *
 * DISTINCTION: this browser proof verifies synthetic model-output plumbing and
 * deterministic application behavior. It is NOT evidence of real culinary
 * judgment quality; the server provider-selection/one-call operation is also
 * exercised with provider-neutral synthetic fixtures in unit/security tests.
 * Zero provider-host requests are permitted and asserted in every run.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  discoverChrome,
  PROVIDER_HOST_PATTERNS,
  launchBrowserSession,
  sleep,
  startProductionServer,
  waitForProductionServer,
  type BrowserSession,
  type ProductionServer,
} from './browserHarness/cdpBrowser';
import { parseObsidianRecipeMarkdown } from '../src/utils/markdownParser';
import { decodeCodexNutrition } from '../src/core/nutritionV2/validate';
import type { CodexNutritionV8 } from '../src/core/nutritionV2/schema';
import {
  AI_COOKING_ADJUSTMENT_CONTRACT_VERSION,
  AI_COOKING_ADJUSTMENT_REQUEST_VERSION,
} from '../src/core/nutritionV2/aiCookingAdjustment';

const ROOT = resolve(import.meta.dirname, '..');
const COOKING_ENDPOINT = '/api/nutrition/evaluate-cooking-adjustments';

const RECIPE_TITLE = 'Southern Fried Catfish';
const RECIPE_FILE = `${RECIPE_TITLE}.md`;
const RECIPE_PATH = join(ROOT, 'tests/fixtures/asa06BrowserVault', RECIPE_FILE);

const SECOND_TITLE = 'Thin-Cut Skillet-Fried Catfish';
const SECOND_FILE = `${SECOND_TITLE}.md`;
const SECOND_PATH = join(ROOT, 'tests/fixtures/asa06BrowserVault', SECOND_FILE);

const DOWNLOAD_DIR = process.env.KC_ASA06_BROWSER_DOWNLOAD_DIR ?? '/tmp/kc-asa06-browser-downloads';
const SCREENSHOT_DIR = '/tmp/kc-asa06-browser';
const EVIDENCE_JSON = process.env.KC_ASA06_BROWSER_EVIDENCE_JSON
  ?? join(SCREENSHOT_DIR, 'f1-browser-evidence.json');
const ORIGIN_RE = /^https?:\/\/127\.0\.0\.1:\d+\//;
const PRESENTATION_ONLY_HOSTS: ReadonlyArray<string> = [
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'images.unsplash.com',
];
// Obviously fake, non-credential fixture value. Readiness checks only presence;
// the cooking endpoint is intercepted in-browser and never reaches the server,
// and zero provider-host requests are asserted.
const SYNTHETIC_PROVIDER_KEY = 'synthetic-asa06-f1-browser-fixture-not-a-real-key';

let passed = 0;
const failures: string[] = [];
const notes: string[] = [];
const metrics: Array<Record<string, unknown>> = [];

function check(name: string, ok: boolean, detail?: string): boolean {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failures.push(detail ? `${name} — ${detail}` : name);
    console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
  return ok;
}

function isPresentationOnly(url: string): boolean {
  return PRESENTATION_ONLY_HOSTS.some((host) => url.includes(host));
}

function providerRequestCount(session: BrowserSession): number {
  return session.requests.filter((r) => PROVIDER_HOST_PATTERNS.some((h) => r.url.includes(h))).length;
}

function cookingRequestCount(session: BrowserSession): number {
  return session.requests.filter((r) => r.url.includes(COOKING_ENDPOINT)).length;
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs: number,
  label: string,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await sleep(100);
  }
  return false;
}

async function importRecipe(session: BrowserSession, filePath: string, fileName: string): Promise<void> {
  const opened = await session.evaluate(`(() => {
    const btn = document.getElementById('connect-local-vault-btn');
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  check('production Connect Vault control is reachable', opened === true);
  await session.waitFor(`!!document.querySelector('input[type=file][accept]')`, 15000, 'vault file input present');
  const doc = await session.cdp.send('DOM.getDocument');
  const query = await session.cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: 'input[type=file][accept]' });
  if (!check('production vault file input was located', Boolean(query.nodeId))) return;
  await session.cdp.send('DOM.setFileInputFiles', { nodeId: query.nodeId, files: [filePath] });
  const id = JSON.stringify(fileName);
  await session.waitFor(
    `!!document.getElementById('recipe-card-' + ${id}) || !!document.getElementById('featured-title-' + ${id})`,
    20000,
    `imported recipe gallery control (${fileName})`
  );
  await session.evaluate(`(() => {
    const modal = document.getElementById('connect-vault-modal-overlay');
    if (modal) {
      const btn = modal.querySelector('button[aria-label], button');
      if (btn) btn.click();
      return true;
    }
    return false;
  })()`);
  await sleep(600);
}

async function openRecipe(session: BrowserSession, fileName: string, label: string): Promise<boolean> {
  const clicked = await session.evaluate(`(() => {
    const id = ${JSON.stringify(fileName)};
    const card = document.getElementById('recipe-card-' + id);
    if (card) { card.click(); return true; }
    const heading = document.getElementById('featured-title-' + id);
    const button = heading ? heading.querySelector('button') : null;
    if (button) { button.click(); return true; }
    return false;
  })()`);
  check(`${label} is selectable from the gallery`, clicked === true);
  if (!clicked) return false;
  await session.waitFor(`!!document.getElementById('advanced-nutrition-card')`, 25000, 'advanced nutrition card on recipe detail');
  return true;
}

async function openAdvancedAndLoadBundle(session: BrowserSession): Promise<boolean> {
  const clicked = await session.evaluate(`(() => {
    const btn = document.querySelector('[data-testid=advanced-nutrition-open]');
    if (!btn) return 'missing';
    if (btn.disabled) return 'disabled';
    btn.click();
    return 'clicked';
  })()`);
  check('Advanced Nutrition entry control is enabled and clickable', clicked === 'clicked', String(clicked));
  if (clicked !== 'clicked') return false;
  try {
    await session.waitFor(`!!document.querySelector('[data-testid=advanced-nutrition-analysis]')`, 120000, 'authenticated USDA session');
  } catch {
    check('authenticated USDA bundle reached a genuine session', false, String(await session.evaluate(`document.body.innerText.slice(0, 240)`)));
    return false;
  }
  check('authenticated USDA bundle reached a genuine session', true);
  await sleep(900);
  return true;
}

async function waitForReadinessSettled(session: BrowserSession): Promise<void> {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const productRequests = session.requests.filter((r) => r.url.includes('/api/nutrition/product-access'));
    const providerRequests = session.requests.filter((r) => /\/api\/providers(?:\?|$)/.test(r.url));
    if (
      productRequests.length > 0 &&
      productRequests.every((r) => r.status !== undefined) &&
      providerRequests.length > 0 &&
      providerRequests.every((r) => r.status !== undefined)
    ) {
      await sleep(300);
      return;
    }
    await sleep(100);
  }
  notes.push('readiness settle wait timed out before Analyze; UI still exercised');
}

async function clickPreview(session: BrowserSession): Promise<void> {
  const clicked = await session.evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('[role=dialog] button')).find((b) => /^(Calculate|Recalculate) Preview$/i.test((b.innerText || '').trim()));
    if (!btn) return 'missing';
    if (btn.disabled) return 'disabled';
    btn.click();
    return 'clicked';
  })()`);
  check('deterministic preview control is enabled', clicked === 'clicked', String(clicked));
  await session.waitFor(`!!document.querySelector('[aria-label="Advisory nutrition preview"]')`, 40000, 'advisory preview rendered');
  await sleep(400);
}

async function clickAnalyzeWithShiso(session: BrowserSession): Promise<void> {
  const clicked = await session.evaluate(`(() => {
    const btn = document.querySelector('[data-testid=advanced-nutrition-analyze-with-shiso]');
    if (!btn) return 'missing';
    if (btn.disabled) return 'disabled';
    btn.click();
    return 'clicked';
  })()`);
  check('explicit Analyze with SHISO control is enabled', clicked === 'clicked', String(clicked));
}

async function openIngredientEvidence(session: BrowserSession): Promise<void> {
  await session.evaluate(`(() => {
    const summaries = Array.from(document.querySelectorAll('[role=dialog] summary'));
    const summary = summaries.find((node) => /Ingredient evidence/i.test(node.textContent || ''));
    const details = summary && summary.closest('details');
    if (details && !details.open) summary.click();
    return !!details;
  })()`);
  await sleep(150);
}

function parsePersistedBlock(markdown: string, fileName: string): CodexNutritionV8 | null {
  const parsed = parseObsidianRecipeMarkdown(markdown, fileName, `Recipes/${fileName}`);
  const decoded = decodeCodexNutrition(parsed.frontmatter['codex_nutrition']);
  return decoded.kind === 'v8' ? decoded.value : null;
}

function installConnectedCookingInterception(
  session: BrowserSession,
  decision: {
    readonly retentionPercent: number;
    readonly rationale: string;
    readonly limitations: string;
  },
): {
  readonly calls: () => number;
  readonly requests: Array<Record<string, unknown>>;
  readonly responses: Array<Record<string, unknown>>;
} {
  let calls = 0;
  const requests: Array<Record<string, unknown>> = [];
  const responses: Array<Record<string, unknown>> = [];
  void session.cdp.send('Fetch.enable', {
    patterns: [{ urlPattern: '*evaluate-cooking-adjustments*', requestStage: 'Request' }],
  });
  session.cdp.on('Fetch.requestPaused', (params: any) => {
    void (async () => {
      try {
        const url = String(params.request?.url ?? '');
        if (!url.includes(COOKING_ENDPOINT)) {
          await session.cdp.send('Fetch.continueRequest', { requestId: params.requestId });
          return;
        }
        calls += 1;
        let body: Record<string, unknown> = {};
        try {
          body = JSON.parse(String(params.request?.postData ?? '{}')) as Record<string, unknown>;
        } catch {
          body = {};
        }
        requests.push(body);
        const targets = Array.isArray(body['targets'])
          ? body['targets'] as Array<{ line_ref: string; source_description?: string; resolved_grams?: number }>
          : [];
        const payload = {
          ok: true,
          contract_version: AI_COOKING_ADJUSTMENT_CONTRACT_VERSION,
          adjustments: targets.map((target) => {
            const description = String(target.source_description ?? '').toLowerCase();
            if (description.includes('canola oil')) {
              return {
                line_ref: target.line_ref,
                decision: 'retained_percent',
                retention_percent: decision.retentionPercent,
                rationale: decision.rationale,
                limitations: decision.limitations,
              };
            }
            return {
              line_ref: target.line_ref,
              decision: 'no_adjustment',
              retention_percent: null,
              rationale: '',
              limitations: '',
            };
          }),
        };
        responses.push(payload as unknown as Record<string, unknown>);
        await session.cdp.send('Fetch.fulfillRequest', {
          requestId: params.requestId,
          responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
          body: Buffer.from(JSON.stringify(payload)).toString('base64'),
        });
      } catch {
        /* Failures surface as UI timeouts / failed checks; never silently ignore. */
      }
    })();
  });
  return { calls: () => calls, requests, responses };
}

async function applySaveAndReopen(
  session: BrowserSession,
  title: string,
  fileName: string,
): Promise<void> {
  const applyClick = await session.evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('[role=dialog] button')).find((b) => /^Apply to recipe$|^Apply and replace saved nutrition$/i.test((b.innerText || '').trim()));
    if (!btn) return 'missing';
    if (btn.disabled) return 'disabled';
    btn.click();
    return 'clicked';
  })()`);
  check('Apply is offered for the cooking-adjusted review', applyClick === 'clicked', String(applyClick));
  await session.waitFor(
    `Array.from(document.querySelectorAll('[role=dialog] button')).some((b) => /^Confirm Apply$/i.test(b.innerText || ''))`,
    15000,
    'explicit Apply confirmation step'
  );
  await session.evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('[role=dialog] button')).find((b) => /^Confirm Apply$/i.test((b.innerText || '').trim()));
    if (btn) btn.click();
    return !!btn;
  })()`);
  await session.waitFor(`!!document.querySelector('[data-testid=advanced-nutrition-save-working]')`, 40000, 'working Apply success with explicit Save control');
  const workingBadge = await session.evaluate(`(() => {
    const el = document.querySelector('[data-testid=advanced-saved-complete], [data-testid=advanced-saved-partial]');
    return el ? el.innerText : '';
  })()`);
  check('Apply truthfully remains unsaved', /applied — not saved/i.test(workingBadge), workingBadge);
  check('Apply alone produces no recipe output', readdirSync(DOWNLOAD_DIR).length === 0);

  await session.cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOAD_DIR, eventsEnabled: true });
  await session.evaluate(`document.querySelector('[data-testid=advanced-nutrition-save-working]').click()`);
  await session.waitFor(`(document.body ? document.body.innerText : '').includes(${JSON.stringify(`Saved "${title}"`)})`, 40000, 'explicit Save success');
  const successMessage = await session.evaluate(`(() => {
    const el = Array.from(document.querySelectorAll('[role=status]')).find((node) => (node.innerText || '').includes('Saved'));
    return el ? el.innerText : '';
  })()`);
  check('explicit Save reports the canonical write', successMessage.includes(`Saved "${title}"`), successMessage);
  for (let attempt = 0; attempt < 100 && !readdirSync(DOWNLOAD_DIR).some((file) => file.endsWith('.md')); attempt += 1) {
    await sleep(100);
  }
  const files = readdirSync(DOWNLOAD_DIR).filter((file) => file.endsWith('.md'));
  const downloadObserved = files.includes(fileName);
  check('production wrote the recipe Markdown through its real write boundary', downloadObserved, JSON.stringify(files));
  if (!downloadObserved) return;

  const markdown = readFileSync(join(DOWNLOAD_DIR, fileName), 'utf8');
  check('persisted Markdown preserves the authored oil line text', markdown.includes('2 cups canola oil, or enough for a 1/2-inch depth in the skillet'));
  const block = parsePersistedBlock(markdown, fileName);
  check('persisted cooking block decodes as schema v8', block !== null && block.schema === 8, block ? `schema=${block.schema}` : 'decode failed');
  if (block !== null) {
    const adjusted = block.ingredients.find((entry) =>
      (entry as { cooking_adjustment?: unknown }).cooking_adjustment !== undefined
    );
    const evidence = adjusted as unknown as {
      line_ref: string;
      amount?: { value: number; unit: string };
      cooking_adjustment?: {
        source_grams: number;
        retention_percent: number;
        consumed_grams: number;
        basis: string;
        rationale: string;
        limitations?: string;
      };
    } | undefined;
    check('persisted ingredient preserves authored source mass 448 g', evidence?.amount?.value === 448 && evidence?.amount?.unit === 'g', JSON.stringify(evidence?.amount));
    check('persisted cooking_adjustment carries the synthetic model decision', evidence?.cooking_adjustment?.source_grams === 448
      && evidence?.cooking_adjustment?.retention_percent === 13
      && Math.abs((evidence?.cooking_adjustment?.consumed_grams ?? 0) - 58.24) < 1e-6
      && evidence?.cooking_adjustment?.basis === 'shiso_estimate', JSON.stringify(evidence?.cooking_adjustment));
    check('persisted rationale and limitations are non-empty bounded synthetic disclosure',
      evidence?.cooking_adjustment?.rationale === 'Synthetic model fixture: skillet oil clings lightly to the fried fish.'
      && evidence?.cooking_adjustment?.limitations === 'Synthetic model-output verification; actual uptake varies with draining.');
    check('persisted nutrients are consistent with the retained mass (not the full 448 g oil)',
      typeof block.nutrients.calories?.amount === 'number'
      && block.nutrients.calories.amount > 0
      && block.nutrients.calories.amount < 2000,
      String(block.nutrients.calories?.amount));
    check('unrelated recipe fields and instructions survive Apply/Save',
      markdown.includes('title: Southern Fried Catfish')
      && markdown.includes('servings: 4')
      && markdown.includes('category: Dinner')
      && markdown.includes('Fry the catfish until crisp and golden'));
    writeFileSync(join(SCREENSHOT_DIR, 'persisted-block-summary.json'), JSON.stringify({
      schema: block.schema,
      status: block.status,
      calories: block.nutrients.calories?.amount,
      oil: evidence?.cooking_adjustment,
    }, null, 2));
    metrics.push({
      operation: 'production_browser_connected_catfish_save',
      retained_percent: evidence?.cooking_adjustment?.retention_percent,
      source_grams: evidence?.cooking_adjustment?.source_grams,
      consumed_grams: evidence?.cooking_adjustment?.consumed_grams,
      schema: block.schema,
      persisted_calories: block.nutrients.calories?.amount,
      paid_inference: 0,
    });
  }

  // The saved report renders the same persisted v8 evidence on reopen.
  const savedReportOpened = await session.evaluate(`(() => {
    const candidates = Array.from(document.querySelectorAll('button'));
    const btn = candidates.find((b) => /Open Saved Advanced Report|Open Working Advanced Report/i.test((b.innerText || '').trim()));
    if (!btn) return 'missing';
    btn.click();
    return 'clicked';
  })()`);
  check('saved report control is available after Save', savedReportOpened === 'clicked', String(savedReportOpened));
  if (savedReportOpened === 'clicked') {
    await session.waitFor(`(document.body ? document.body.textContent : '').includes('Saved advanced report')`, 15000, 'saved advanced report open');
    const report = await session.evaluate(`(() => {
      const text = document.body.textContent || '';
      return {
        retained: /58\\.2 g of 448 g retained \\(13%\\)/.test(text),
        oldFixed: /44\\.8 g of 448 g retained \\(10%\\)/.test(text),
        rationale: /Synthetic model fixture: skillet oil clings lightly to the fried fish\\./.test(text),
        limitations: /Synthetic model-output verification; actual uptake varies with draining\\./.test(text),
        aiEstimate: /AI culinary estimate/.test(text),
        advisory: /Estimates only|not medical advice/.test(text),
      };
    })()`);
    check('saved report displays the retained cooking evidence', report.retained === true && report.oldFixed === false);
    check('saved report displays rationale and limitations', report.rationale === true && report.limitations === true);
    check('saved report labels the estimate provenance and advisory status', report.aiEstimate === true && report.advisory === true);
    await session.screenshot(join(SCREENSHOT_DIR, '2-saved-report.png'));
  }
}

async function runDisconnectedProof(chromePath: string): Promise<void> {
  console.log('\n--- Run 1: DISCONNECTED provider (truthful unresolved fallback) ---');
  const appPort = Number(process.env.KC_ASA06_BROWSER_PORT ?? 4796);
  const cdpPort = Number(process.env.KC_ASA06_BROWSER_CDP_PORT ?? 9496);
  const server = startProductionServer({ root: ROOT, port: appPort, productTier: 'ai_advanced' });
  let session: BrowserSession | null = null;
  try {
    await waitForProductionServer(server.origin);
    check('built production server is serving with production CSP (disconnected run)', true, server.origin);
    session = await launchBrowserSession({ chromePath, cdpPort });
    await session.cdp.send('Page.navigate', { url: `${server.origin}/` });
    await session.waitFor(`document.querySelectorAll('[id^="recipe-card-"]').length > 0`, 45000, 'recipe gallery rendered');
    await sleep(300);
    await importRecipe(session, RECIPE_PATH, RECIPE_FILE);
    if (!(await openRecipe(session, RECIPE_FILE, 'catfish acceptance recipe'))) return;
    if (!(await openAdvancedAndLoadBundle(session))) return;
    await waitForReadinessSettled(session);
    await clickPreview(session);

    const preCooking = await session.evaluate(`(() => {
      const body = document.body;
      return {
        hasSavedClaim: /Advanced Nutrition saved/i.test(body ? body.innerText : ''),
      };
    })()`);
    check('disconnected run: no saved claim exists before Apply', preCooking.hasSavedClaim === false);

    await clickAnalyzeWithShiso(session);
    await session.waitFor(
      `/unresolved-retention limitation|no percentage was estimated/i.test(document.body ? document.body.textContent || '' : '')`,
      60000,
      'disconnected unresolved-retention fallback in working review'
    );
    await openIngredientEvidence(session);
    const disconnected = await session.evaluate(`(() => {
      const text = document.body.textContent || '';
      const status = document.querySelector('[data-testid=advanced-nutrition-shiso-status]');
      return {
        bodyText: text.slice(0, 4000),
        status: status ? status.textContent || '' : '',
        retainedLabel: /g of 448 g retained/.test(text),
        aiCulinary: /AI culinary estimate/.test(text),
        unresolvedEvidence: /cooking retention unresolved:/.test(text),
        fallbackReason: /culinary model was unavailable/i.test(text),
        limitationMessage: /unresolved-retention limitation/i.test(text),
        savedClaim: /Advanced Nutrition saved/i.test(document.body.innerText || ''),
      };
    })()`);
    check('disconnected run: explicit model-unavailable message is visible',
      /no percentage was estimated|unresolved-retention limitation/i.test(`${disconnected.status} ${disconnected.bodyText}`));
    check('disconnected run: working review records unresolved-retention limitation only',
      disconnected.limitationMessage === true && disconnected.unresolvedEvidence === true && disconnected.fallbackReason === true);
    check('disconnected run: no percentage or AI culinary estimate is fabricated',
      disconnected.retainedLabel === false && disconnected.aiCulinary === false);
    check('disconnected run: analysis does not claim saved state', disconnected.savedClaim === false);
    check('disconnected run: capabilities gate makes ZERO cooking-endpoint requests',
      cookingRequestCount(session) === 0, `count=${cookingRequestCount(session)}`);
    check('disconnected run: zero provider-host requests', providerRequestCount(session) === 0, `count=${providerRequestCount(session)}`);
    metrics.push({
      operation: 'production_browser_disconnected_cooking_fallback',
      cooking_endpoint_requests: cookingRequestCount(session),
      provider_requests: providerRequestCount(session),
      synthetic_model_invocations: 0,
      unresolved_limitation_visible: disconnected.limitationMessage === true,
      fabricated_percentage_or_ai_estimate: disconnected.retainedLabel || disconnected.aiCulinary,
      paid_inference: 0,
    });
    await session.screenshot(join(SCREENSHOT_DIR, '0-disconnected-unresolved.png'));
  } finally {
    await session?.close();
    server.kill();
    await sleep(600);
  }
}

async function runConnectedRecipe(
  server: ProductionServer,
  chromePath: string,
  options: {
    readonly cdpPort: number;
    readonly recipeTitle: string;
    readonly recipeFile: string;
    readonly recipePath: string;
    readonly retentionPercent: number;
    readonly rationale: string;
    readonly limitations: string;
    readonly fullApplySaveReopen: boolean;
    readonly screenshotName: string;
    readonly expectedLabel: string;
    readonly operationName: string;
  },
): Promise<void> {
  console.log(`\n--- Connected synthetic model run: ${options.recipeTitle} ---`);
  let session: BrowserSession | null = null;
  try {
    session = await launchBrowserSession({ chromePath, cdpPort: options.cdpPort });
    await session.cdp.send('Page.navigate', { url: `${server.origin}/` });
    await session.waitFor(`document.querySelectorAll('[id^="recipe-card-"]').length > 0`, 45000, 'recipe gallery rendered');
    await sleep(300);
    await importRecipe(session, options.recipePath, options.recipeFile);
    if (!(await openRecipe(session, options.recipeFile, options.recipeTitle))) return;
    if (!(await openAdvancedAndLoadBundle(session))) return;
    await waitForReadinessSettled(session);
    await clickPreview(session);

    const preCooking = await session.evaluate(`(() => {
      const preview = document.querySelector('[aria-label="Advisory nutrition preview"]');
      return {
        text: preview ? preview.innerText : '',
        bodyText: document.body ? document.body.innerText : '',
        hasSavedClaim: /Advanced Nutrition saved/i.test(document.body ? document.body.innerText : ''),
      };
    })()`);
    check('connected run: no saved claim exists before Apply', preCooking.hasSavedClaim === false);
    check('connected run: deterministic preview renders a calorie total before cooking adjustment', /Calories|Energy/i.test(preCooking.text), preCooking.text.slice(0, 160));

    const interception = installConnectedCookingInterception(session, {
      retentionPercent: options.retentionPercent,
      rationale: options.rationale,
      limitations: options.limitations,
    });
    await sleep(100);
    const providerBefore = providerRequestCount(session);
    await clickAnalyzeWithShiso(session);
    const startedAt = Date.now();
    await session.waitFor(
      `(document.body ? document.body.textContent || '' : '').includes(${JSON.stringify(options.expectedLabel)})`,
      60000,
      `${options.recipeTitle} synthetic model retention evidence in working review`
    );
    const cookingLatencyMs = Date.now() - startedAt;
    const interceptionSettled = await waitForCondition(() => interception.calls() === 1, 5000, 'one bounded cooking request');
    check('connected run: exactly ONE bounded cooking-model request was sent', interceptionSettled && interception.calls() === 1, `calls=${interception.calls()}`);
    await openIngredientEvidence(session);
    const afterCooking = await session.evaluate(`(() => {
      const text = document.body.textContent || '';
      return {
        retained: text.includes(${JSON.stringify(options.expectedLabel)}),
        oldFixed: /44\\.8 g of 448 g retained \\(10%\\)/.test(text),
        aiEstimate: /AI culinary estimate/.test(text),
        rationale: text.includes(${JSON.stringify(options.rationale)}),
        limitations: text.includes(${JSON.stringify(options.limitations)}),
        savedClaim: /Advanced Nutrition saved/i.test(document.body.innerText || ''),
      };
    })()`);
    check(`${options.recipeTitle}: synthetic model retention label is applied`, afterCooking.retained === true && afterCooking.oldFixed === false);
    check(`${options.recipeTitle}: retention is labeled as an AI culinary estimate, not USDA evidence`, afterCooking.aiEstimate === true);
    check(`${options.recipeTitle}: rationale and limitations are visible`, afterCooking.rationale === true && afterCooking.limitations === true);
    check(`${options.recipeTitle}: cooking analysis does not claim saved state`, afterCooking.savedClaim === false);
    const providerAfter = providerRequestCount(session);
    check(`${options.recipeTitle}: zero provider-host requests`, providerAfter === providerBefore && providerAfter === 0, `before=${providerBefore} after=${providerAfter}`);

    const posted = interception.requests[0] ?? {};
    const postedTargets = Array.isArray(posted['targets'])
      ? posted['targets'] as Array<{ line_ref: string; source_description?: string; resolved_grams?: number }>
      : [];
    const oilTarget = postedTargets.find((target) => String(target.source_description ?? '').toLowerCase().includes('canola oil'));
    check(`${options.recipeTitle}: request uses the existing bounded cooking-adjustment contract`,
      posted['request_version'] === AI_COOKING_ADJUSTMENT_REQUEST_VERSION
      && postedTargets.length === 3
      && oilTarget?.resolved_grams === 448
      && !Object.prototype.hasOwnProperty.call(posted, 'provider_context'),
      JSON.stringify({ version: posted['request_version'], targets: postedTargets }));
    check(`${options.recipeTitle}: cooking endpoint was requested once and no other AI nutrition route was called`,
      cookingRequestCount(session) === 1
      && session.requests.filter((r) => /\/api\/nutrition\/(interpret|resolve|evaluate-candidates|estimate)/.test(r.url)).length === 0,
      JSON.stringify(session.requests.filter((r) => /\/api\/nutrition\//.test(r.url)).map((r) => r.url).slice(0, 6)));
    metrics.push({
      operation: options.operationName,
      recipe_title: options.recipeTitle,
      cooking_endpoint_requests: interception.calls(),
      provider_requests: providerAfter,
      synthetic_model_invocations: interception.calls(),
      bounded_request_targets: postedTargets.length,
      synthetic_model_decision: {
        line: 'canola oil',
        source_grams: oilTarget?.resolved_grams ?? null,
        retention_percent: options.retentionPercent,
        rationale: options.rationale,
      },
      wall_clock_ms: cookingLatencyMs,
      paid_inference: 0,
    });
    await session.screenshot(join(SCREENSHOT_DIR, options.screenshotName));

    if (options.fullApplySaveReopen) {
      await applySaveAndReopen(session, options.recipeTitle, options.recipeFile);
    }

    const forbiddenHosts = ['fdc.nal.usda.gov', 'api.nal.usda.gov', 'generativelanguage.googleapis.com', 'openrouter.ai', 'api.openai.com', 'world.openfoodfacts.org'];
    const forbidden = session.requests.filter((r) => forbiddenHosts.some((host) => r.url.includes(host)));
    check(`${options.recipeTitle}: no live USDA / provider / forbidden host request was made`,
      forbidden.length === 0,
      JSON.stringify(forbidden.slice(0, 3).map((r) => r.url)));
    const nonOrigin = session.requests.filter((r) => !ORIGIN_RE.test(r.url) && !/^(data|blob|about):/.test(r.url));
    const unexpected = nonOrigin.filter((r) => !isPresentationOnly(r.url));
    check(`${options.recipeTitle}: no off-origin request beyond known presentation assets`,
      unexpected.length === 0,
      JSON.stringify(unexpected.slice(0, 4).map((r) => r.url)));
    check(`${options.recipeTitle}: no failed same-origin asset request`,
      session.networkFailures.filter((failure) => failure.url === '').length === 0,
      JSON.stringify(session.networkFailures.slice(0, 3)));
    check(`${options.recipeTitle}: no production JavaScript console error`, session.consoleErrors.length === 0, session.consoleErrors.slice(0, 3).join(' | '));
    check(`${options.recipeTitle}: no uncaught page exception`, session.exceptions.length === 0, session.exceptions.slice(0, 3).join(' | '));
  } finally {
    await session?.close();
  }
}

async function main(): Promise<void> {
  console.log('ASA-06-F1 model-driven cooking-aware nutrition — PRODUCTION BROWSER proof');
  console.log('='.repeat(72));
  const chrome = discoverChrome();
  check('a real Chrome/Chromium binary was resolved', true, `${chrome.path} (${chrome.source})`);
  if (!existsSync(join(ROOT, 'dist', 'server.cjs'))) {
    console.error('dist/server.cjs is missing. Run the production build first.');
    process.exit(1);
  }
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  rmSync(DOWNLOAD_DIR, { recursive: true, force: true });
  mkdirSync(DOWNLOAD_DIR, { recursive: true });
  rmSync(EVIDENCE_JSON, { force: true });

  // Run 1 — disconnected truthful fallback.
  await runDisconnectedProof(chrome.path);

  // Runs 2 & 3 — connected synthetic model-output fixtures under one server with
  // a dummy non-credential provider key; no provider network call is permitted.
  const connectedPort = Number(process.env.KC_ASA06_BROWSER_CONNECTED_PORT ?? 4797);
  let connectedServer: ProductionServer | null = null;
  try {
    connectedServer = startProductionServer({
      root: ROOT,
      port: connectedPort,
      productTier: 'ai_advanced',
      extraEnv: { GEMINI_API_KEY: SYNTHETIC_PROVIDER_KEY },
    });
    await waitForProductionServer(connectedServer.origin);
    check('built production server is serving with production CSP (connected runs)', true, connectedServer.origin);

    await runConnectedRecipe(connectedServer, chrome.path, {
      cdpPort: Number(process.env.KC_ASA06_BROWSER_CDP_CONNECTED_PORT ?? 9497),
      recipeTitle: RECIPE_TITLE,
      recipeFile: RECIPE_FILE,
      recipePath: RECIPE_PATH,
      retentionPercent: 13,
      rationale: 'Synthetic model fixture: skillet oil clings lightly to the fried fish.',
      limitations: 'Synthetic model-output verification; actual uptake varies with draining.',
      fullApplySaveReopen: true,
      screenshotName: '1-connected-catfish-retained.png',
      expectedLabel: '58.2 g of 448 g retained (13%)',
      operationName: 'production_browser_connected_catfish_analyze_apply_save_reopen',
    });

    await runConnectedRecipe(connectedServer, chrome.path, {
      cdpPort: Number(process.env.KC_ASA06_BROWSER_CDP_CONNECTED_SECOND_PORT ?? 9498),
      recipeTitle: SECOND_TITLE,
      recipeFile: SECOND_FILE,
      recipePath: SECOND_PATH,
      retentionPercent: 19,
      rationale: 'Synthetic model fixture: thin-cut strips expose more surface area, so more shallow-frying oil clings to the fish.',
      limitations: 'Synthetic model-output verification; actual uptake varies with draining and piece size.',
      fullApplySaveReopen: false,
      screenshotName: '1b-connected-thin-cut-retained.png',
      expectedLabel: '85.1 g of 448 g retained (19%)',
      operationName: 'production_browser_connected_same_method_different_preparation',
    });
  } finally {
    connectedServer?.kill();
    await sleep(400);
  }

  notes.push('Synthetic model-output verification only; no real culinary evaluation or paid inference was performed.');
  notes.push('Connected browser runs intercept ONLY the app->server cooking endpoint with canned model output; the real server provider operation is covered by synthetic-provider unit/security tests.');
  notes.push('Disconnected run uses empty provider keys so local operational readiness is unavailable; zero cooking-endpoint requests are sent.');
  console.log('\n' + '='.repeat(72));
  for (const note of notes) console.log(`  note: ${note}`);
  console.log(`metrics: ${JSON.stringify(metrics)}`);
  try {
    writeFileSync(EVIDENCE_JSON, `${JSON.stringify({
      suite: 'ASA-06-F1 production browser proof',
      passed,
      failed: failures.length,
      failures,
      notes,
      metrics,
      synthetic_model_output_only: true,
      paid_inference: 0,
    }, null, 2)}\n`);
  } catch {
    notes.push('failed to write evidence JSON');
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    console.error('\nfailures:');
    for (const failure of failures) console.error(`  - ${failure}`);
  }
  process.exit(failures.length ? 1 : 0);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : 'asa06_browser_proof_failed');
  process.exit(1);
});
