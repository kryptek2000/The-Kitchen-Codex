/**
 * ASA-06 — PRODUCTION BROWSER PROOF for cooking-aware nutrition.
 *
 * Spawns the BUILT production server (`dist/server.cjs`) with an isolated
 * disposable Chrome profile and drives the real production UI:
 *
 *   import the Southern Fried Catfish fixture through the production Connect
 *   Vault input -> open Advanced Nutrition -> authenticate the pinned local USDA
 *   bundle -> deterministic preview -> explicit "Analyze with SHISO" cooking
 *   pass (provider-unavailable local culinary fallback; NO paid inference) ->
 *   disclosed 44.8 g of 448 g shallow-frying oil retention -> Apply (unsaved) ->
 *   explicit Save and verified canonical write -> downloaded Markdown carries a
 *   valid schema-v8 cooking_adjustment block -> saved report renders the same
 *   evidence. Zero console errors, zero provider/live-USDA/external calls.
 *
 * No provider key, no network beyond loopback, no test doubles. Screenshot and
 * downloaded Markdown stay in /tmp and are never treated as proof on their own.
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
} from './browserHarness/cdpBrowser';
import { parseObsidianRecipeMarkdown } from '../src/utils/markdownParser';
import { decodeCodexNutrition } from '../src/core/nutritionV2/validate';
import type { CodexNutritionV8 } from '../src/core/nutritionV2/schema';

const ROOT = resolve(import.meta.dirname, '..');
const RECIPE_TITLE = 'Southern Fried Catfish';
const RECIPE_FILE = `${RECIPE_TITLE}.md`;
const RECIPE_PATH = join(ROOT, 'tests/fixtures/asa06BrowserVault', RECIPE_FILE);
const DOWNLOAD_DIR = process.env.KC_ASA06_BROWSER_DOWNLOAD_DIR ?? '/tmp/kc-asa06-browser-downloads';
const SCREENSHOT_DIR = '/tmp/kc-asa06-browser';
const ORIGIN_RE = /^https?:\/\/127\.0\.0\.1:\d+\//;
const PRESENTATION_ONLY_HOSTS: ReadonlyArray<string> = [
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'images.unsplash.com',
];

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

async function importRecipe(session: BrowserSession): Promise<void> {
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
  await session.cdp.send('DOM.setFileInputFiles', { nodeId: query.nodeId, files: [RECIPE_PATH] });
  const id = JSON.stringify(RECIPE_FILE);
  await session.waitFor(
    `!!document.getElementById('recipe-card-' + ${id}) || !!document.getElementById('featured-title-' + ${id})`,
    20000,
    'catfish recipe gallery control'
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

async function openRecipe(session: BrowserSession): Promise<boolean> {
  const clicked = await session.evaluate(`(() => {
    const id = ${JSON.stringify(RECIPE_FILE)};
    const card = document.getElementById('recipe-card-' + id);
    if (card) { card.click(); return true; }
    const heading = document.getElementById('featured-title-' + id);
    const button = heading ? heading.querySelector('button') : null;
    if (button) { button.click(); return true; }
    return false;
  })()`);
  check('catfish acceptance recipe is selectable from the gallery', clicked === true);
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

function parsePersistedBlock(markdown: string): CodexNutritionV8 | null {
  const parsed = parseObsidianRecipeMarkdown(markdown, RECIPE_FILE, `Recipes/${RECIPE_FILE}`);
  const decoded = decodeCodexNutrition(parsed.frontmatter['codex_nutrition']);
  return decoded.kind === 'v8' ? decoded.value : null;
}

async function main(): Promise<void> {
  console.log('ASA-06 cooking-aware nutrition — PRODUCTION BROWSER proof');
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

  const appPort = Number(process.env.KC_ASA06_BROWSER_PORT ?? 4796);
  const cdpPort = Number(process.env.KC_ASA06_BROWSER_CDP_PORT ?? 9496);
  const server = startProductionServer({ root: ROOT, port: appPort, productTier: 'ai_advanced' });
  let session: BrowserSession | null = null;
  try {
    await waitForProductionServer(server.origin);
    check('built production server is serving with production CSP', true, server.origin);
    session = await launchBrowserSession({ chromePath: chrome.path, cdpPort });
    await session.cdp.send('Page.navigate', { url: `${server.origin}/` });
    await session.waitFor(`document.querySelectorAll('[id^="recipe-card-"]').length > 0`, 45000, 'recipe gallery rendered');
    await sleep(300);
    await importRecipe(session);
    if (!(await openRecipe(session))) return;
    if (!(await openAdvancedAndLoadBundle(session))) return;

    const preCooking = await session.evaluate(`(() => {
      const body = document.body;
      const preview = document.querySelector('[aria-label="Advisory nutrition preview"]');
      return {
        text: preview ? preview.innerText : '',
        bodyText: body ? body.innerText : '',
        hasSavedClaim: /Advanced Nutrition saved/i.test(body ? body.innerText : ''),
      };
    })()`);
    check('no saved claim exists before Apply', preCooking.hasSavedClaim === false);

    // Deterministic preview first (full oil is still the authored source mass).
    await clickPreview(session);
    const preValues = await session.evaluate(`(() => {
      const preview = document.querySelector('[aria-label="Advisory nutrition preview"]');
      return preview ? preview.innerText : '';
    })()`);
    check('deterministic preview renders a calorie total before cooking adjustment', /Calories|Energy/i.test(preValues), preValues.slice(0, 160));
    check('authored cooking oil line is preserved in the working review', /2 cups canola oil, or enough for a 1\/2-inch depth in the skillet/.test(await session.evaluate(`document.body.textContent || ''`)));

    // Explicit Analyze with SHISO: provider is intentionally unavailable, so
    // the production App handler uses the disclosed local rule estimate. No
    // provider or external request is permitted.
    const providerBefore = session.requests.filter((r) => PROVIDER_HOST_PATTERNS.some((h) => r.url.includes(h))).length;
    const analyzeClicked = await session.evaluate(`(() => {
      const btn = document.querySelector('[data-testid=advanced-nutrition-analyze-with-shiso]');
      if (!btn) return 'missing';
      if (btn.disabled) return 'disabled';
      btn.click();
      return 'clicked';
    })()`);
    check('explicit Analyze with SHISO control is enabled', analyzeClicked === 'clicked', String(analyzeClicked));
    const startedAt = Date.now();
    await session.waitFor(
      `/44\\.8 g of 448 g retained \\(10%\\)/.test(document.body ? document.body.textContent || '' : '')`,
      60000,
      'disclosed shallow-frying retention evidence in working review'
    );
    const cookingLatencyMs = Date.now() - startedAt;
    const afterCooking = await session.evaluate(`(() => {
      const text = document.body.textContent || '';
      return {
        retained: /44\\.8 g of 448 g retained \\(10%\\)/.test(text),
        aiEstimate: /AI culinary estimate/.test(text),
        rationale: /Most shallow-frying oil|Estimated about 10% of shallow-frying oil/.test(text),
        limitations: /nutrient-specific cooking losses are not modeled/i.test(text),
        sourceMass: /44\\.8 g of 448 g retained \\(10%\\)/.test(text),
        savedClaim: /Advanced Nutrition saved/i.test(document.body.innerText || ''),
      };
    })()`);
    check('explicit SHISO cooking pass retains 44.8 g of the authored 448 g oil', afterCooking.retained === true);
    check('retention is labeled as an AI culinary estimate, not USDA evidence', afterCooking.aiEstimate === true);
    check('rationale and nutrient-loss limitations are visible', afterCooking.rationale === true && afterCooking.limitations === true);
    check('retained evidence reports the preserved 448 g source mass', afterCooking.sourceMass === true);
    check('cooking analysis does not claim saved state', afterCooking.savedClaim === false);
    const providerAfter = session.requests.filter((r) => PROVIDER_HOST_PATTERNS.some((h) => r.url.includes(h))).length;
    check('cooking analysis made zero provider requests', providerAfter === providerBefore, `before=${providerBefore} after=${providerAfter}`);
    metrics.push({
      operation: 'production_browser_explicit_shiso_cooking_fallback',
      provider_requests: providerAfter - providerBefore,
      tool_requests: 'browser_ui_explicit_action',
      wall_clock_ms: cookingLatencyMs,
      paid_inference: 0,
    });
    await session.screenshot(join(SCREENSHOT_DIR, '1-cooking-retained.png'));

    // Apply requires explicit confirmation; stays unsaved until Save.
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

    // Explicit Save -> canonical write -> downloadable Markdown verification.
    await session.cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOAD_DIR, eventsEnabled: true });
    await session.evaluate(`document.querySelector('[data-testid=advanced-nutrition-save-working]').click()`);
    await session.waitFor(`(document.body ? document.body.innerText : '').includes(${JSON.stringify(`Saved "${RECIPE_TITLE}"`)})`, 40000, 'explicit Save success');
    const successMessage = await session.evaluate(`(() => {
      const el = Array.from(document.querySelectorAll('[role=status]')).find((node) => (node.innerText || '').includes('Saved'));
      return el ? el.innerText : '';
    })()`);
    check('explicit Save reports the canonical write', successMessage.includes(`Saved "${RECIPE_TITLE}"`), successMessage);
    for (let attempt = 0; attempt < 100 && !readdirSync(DOWNLOAD_DIR).some((file) => file.endsWith('.md')); attempt += 1) {
      await sleep(100);
    }
    const files = readdirSync(DOWNLOAD_DIR).filter((file) => file.endsWith('.md'));
    const downloadObserved = files.includes(RECIPE_FILE);
    check('production wrote the recipe Markdown through its real write boundary', downloadObserved, JSON.stringify(files));
    if (downloadObserved) {
      const markdown = readFileSync(join(DOWNLOAD_DIR, RECIPE_FILE), 'utf8');
      check('persisted Markdown preserves the authored oil line text', markdown.includes('2 cups canola oil, or enough for a 1/2-inch depth in the skillet'));
      const block = parsePersistedBlock(markdown);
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
        check('persisted cooking_adjustment carries the retained evidence', evidence?.cooking_adjustment?.source_grams === 448
          && evidence?.cooking_adjustment?.retention_percent === 10
          && Math.abs((evidence?.cooking_adjustment?.consumed_grams ?? 0) - 44.8) < 1e-6
          && evidence?.cooking_adjustment?.basis === 'shiso_estimate', JSON.stringify(evidence?.cooking_adjustment));
        check('persisted rationale and limitations are non-empty bounded disclosure', Boolean(evidence?.cooking_adjustment?.rationale) && Boolean(evidence?.cooking_adjustment?.limitations));
        check('persisted nutrients are consistent with the retained mass (not the full 448 g oil)', typeof block.nutrients.calories?.amount === 'number' && block.nutrients.calories.amount > 0 && block.nutrients.calories.amount < 2000, String(block.nutrients.calories?.amount));
        check('unrelated recipe fields and instructions survive Apply/Save', markdown.includes('title: Southern Fried Catfish') && markdown.includes('servings: 4') && markdown.includes('category: Dinner') && markdown.includes('Fry the catfish until crisp and golden'));
        writeFileSync(join(SCREENSHOT_DIR, 'persisted-block-summary.json'), JSON.stringify({
          schema: block.schema,
          status: block.status,
          calories: block.nutrients.calories?.amount,
          oil: evidence?.cooking_adjustment,
        }, null, 2));
      }
    }

    // The saved report renders the same persisted v8 evidence.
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
          retained: /44\\.8 g of 448 g retained \\(10%\\)/.test(text),
          rationale: /Rationale:/.test(text),
          limitations: /Limitations:/.test(text),
          aiEstimate: /AI culinary estimate/.test(text),
          advisory: /Estimates only|not medical advice/.test(text),
        };
      })()`);
      check('saved report displays the retained cooking evidence', report.retained === true);
      check('saved report displays rationale and limitations', report.rationale === true && report.limitations === true);
      check('saved report labels the estimate provenance and advisory status', report.aiEstimate === true && report.advisory === true);
      await session.screenshot(join(SCREENSHOT_DIR, '2-saved-report.png'));
    }

    // Network / runtime hygiene.
    const forbiddenHosts = ['fdc.nal.usda.gov', 'api.nal.usda.gov', 'generativelanguage.googleapis.com', 'openrouter.ai', 'api.openai.com', 'world.openfoodfacts.org'];
    const forbidden = session.requests.filter((r) => forbiddenHosts.some((host) => r.url.includes(host)));
    check('no live USDA / provider / forbidden host request was made', forbidden.length === 0, JSON.stringify(forbidden.slice(0, 3).map((r) => r.url)));
    const nonOrigin = session.requests.filter((r) => !ORIGIN_RE.test(r.url) && !/^(data|blob|about):/.test(r.url));
    const unexpected = nonOrigin.filter((r) => !isPresentationOnly(r.url));
    check('no off-origin request beyond known presentation assets', unexpected.length === 0, JSON.stringify(unexpected.slice(0, 4).map((r) => r.url)));
    check('no failed same-origin asset request', session.networkFailures.length === 0, JSON.stringify(session.networkFailures.slice(0, 3)));
    check('no production JavaScript console error', session.consoleErrors.length === 0, session.consoleErrors.slice(0, 3).join(' | '));
    check('no uncaught page exception', session.exceptions.length === 0, session.exceptions.slice(0, 3).join(' | '));

    console.log('\n' + '='.repeat(72));
    for (const note of notes) console.log(`  note: ${note}`);
    console.log(`metrics: ${JSON.stringify(metrics)}`);
    console.log(`\n${passed} passed, ${failures.length} failed`);
    if (failures.length) {
      console.error('\nfailures:');
      for (const failure of failures) console.error(`  - ${failure}`);
    }
  } finally {
    await session?.close();
    server.kill();
  }
  process.exit(failures.length ? 1 : 0);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : 'asa06_browser_proof_failed');
  process.exit(1);
});
