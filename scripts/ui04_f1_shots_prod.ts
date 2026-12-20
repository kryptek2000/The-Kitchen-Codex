import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import {
  discoverChrome,
  launchBrowserSession,
  sleep,
  startProductionServer,
  waitForProductionServer,
} from './browserHarness/cdpBrowser';

const ROOT = resolve(import.meta.dirname, '..');
const OUT = process.env.KC_UI04_F1_SCREENSHOT_DIR ?? '/tmp/opencode/ui04-f1-screenshots';
mkdirSync(OUT, { recursive: true });

const PORT = 4772;
const CDP_PORT = 9472;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const PREVIEW_JPEG_BASE64 = readFileSync(join(ROOT, 'public/app-images/starter/thai-green-coconut-curry.jpg')).toString('base64');

const METRIC_CURRY_DRAFT = {
  title: 'Thai Green Coconut Curry',
  description: 'A fragrant, creamy green curry with tender chicken and crisp vegetables.',
  servings: 4,
  prepTime: '15 mins',
  cookTime: '25 mins',
  totalTime: '40 mins',
  cuisine: 'Thai',
  course: 'Main',
  difficulty: 'Easy',
  ingredients: [
    { amount: 30, unit: 'ml', name: 'coconut oil' },
    { amount: 400, unit: 'g', name: 'boneless chicken thighs', preparation: 'sliced' },
    { amount: 60, unit: 'g', name: 'green curry paste' },
    { amount: 400, unit: 'ml', name: 'coconut milk' },
    { amount: 250, unit: 'ml', name: 'chicken stock' },
    { amount: 1, name: 'red bell pepper', preparation: 'sliced' },
    { amount: 225, unit: 'g', name: 'bamboo shoots' },
    { amount: 15, unit: 'ml', name: 'fish sauce' },
    { amount: 5, unit: 'g', name: 'palm sugar' },
    { amount: 20, unit: 'g', name: 'Thai basil leaves', optional: true },
  ],
  steps: [
    { text: 'Heat the coconut oil in a wide pot over medium-high heat and sear the chicken until golden.' },
    { text: 'Stir in the green curry paste and cook until fragrant, about 1 minute.' },
    { text: 'Pour in the coconut milk and stock, then simmer gently at 90°C for 10 minutes.' },
    { text: 'Add the bell pepper, bamboo shoots, fish sauce and palm sugar; cook until the vegetables are crisp-tender.' },
    { text: 'Fold in the Thai basil if using and serve hot with jasmine rice.' },
  ],
};

const PROPOSAL = `Here is a complete Thai Green Coconut Curry recipe.

Yield: 4 servings

## Ingredients
- 30 ml coconut oil
- 400 g boneless chicken thighs, sliced
- 60 g green curry paste
- 400 ml coconut milk
- 250 ml chicken stock
- 1 red bell pepper, sliced
- 225 g bamboo shoots
- 15 ml fish sauce
- 5 g palm sugar
- 20 g Thai basil leaves (optional)

## Instructions
1. Heat the coconut oil in a wide pot over medium-high heat and sear the chicken until golden.
2. Stir in the green curry paste and cook until fragrant, about 1 minute.
3. Pour in the coconut milk and stock, then simmer gently at 90°C for 10 minutes.
4. Add the bell pepper, bamboo shoots, fish sauce and palm sugar; cook until the vegetables are crisp-tender.
5. Fold in the Thai basil if using and serve hot with jasmine rice.`;

const SYNTHETIC_VAULT = `(() => {
  const store = new Map();
  const enc = (s) => new TextEncoder().encode(s);
  const dec = (b) => new TextDecoder().decode(b);
  store.set('Placeholder.md', enc('---\\ntitle: Placeholder\\nservings: 1\\n---\\n# Placeholder\\n## Ingredients\\n- 1 cup water\\n## Instructions\\n1. Boil.\\n'));
  const notFound = () => { const e = new Error('NotFoundError'); e.name = 'NotFoundError'; return e; };
  function fileHandle(path, name) {
    return {
      kind: 'file', name,
      async getFile() {
        if (!store.has(path)) throw notFound();
        const bytes = store.get(path);
        return { text: async () => dec(bytes), arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
      },
      async createWritable() {
        const chunks = [];
        return {
          async write(data) {
            if (typeof data === 'string') chunks.push(enc(data));
            else if (data instanceof ArrayBuffer) chunks.push(new Uint8Array(data));
            else if (ArrayBuffer.isView(data)) chunks.push(new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)));
            else if (data && typeof data.arrayBuffer === 'function') chunks.push(new Uint8Array(await data.arrayBuffer()));
            else chunks.push(enc(String(data)));
          },
          async close() {
            const total = chunks.reduce((sum, c) => sum + c.length, 0);
            const out = new Uint8Array(total);
            let offset = 0;
            for (const c of chunks) { out.set(c, offset); offset += c.length; }
            store.set(path, out);
          },
          async abort() {},
        };
      },
    };
  }
  function dirHandle(prefix, name) {
    return {
      kind: 'directory', name,
      async *values() {
        const children = new Map();
        for (const key of store.keys()) {
          const base = prefix ? prefix + '/' : '';
          if (!key.startsWith(base)) continue;
          const rest = key.slice(base.length);
          if (!rest) continue;
          const seg = rest.split('/')[0];
          if (rest.includes('/')) {
            if (!children.has(seg)) children.set(seg, { kind: 'directory', name: seg });
          } else {
            children.set(seg, fileHandle(key, seg));
          }
        }
        for (const child of children.values()) yield child;
      },
      async getFileHandle(n, opts) {
        const path = prefix ? prefix + '/' + n : n;
        if (!store.has(path)) {
          if (!opts || !opts.create) throw notFound();
          store.set(path, new Uint8Array());
        }
        return fileHandle(path, n);
      },
      async getDirectoryHandle(n) { return dirHandle(prefix ? prefix + '/' + n : n, n); },
      async removeEntry(n) { store.delete(prefix ? prefix + '/' + n : n); },
      async queryPermission() { return 'granted'; },
      async requestPermission() { return 'granted'; },
    };
  }
  window.__kcShotVault = dirHandle('', 'CulinaryStudioVault');
  window.showDirectoryPicker = async () => window.__kcShotVault;
  return true;
})()`;

async function main() {
  const server = startProductionServer({ root: ROOT, port: PORT, productTier: 'ai_advanced' });
  const profile = await waitForProductionServer(ORIGIN);
  const { path: chromePath } = discoverChrome();
  const session = await launchBrowserSession({ chromePath, cdpPort: CDP_PORT, windowSize: '1440,960' });
  const evidence: Record<string, unknown> = {
    capturedAt: new Date().toISOString(),
    origin: ORIGIN,
    worktreeHead: execSync('git rev-parse HEAD', { cwd: ROOT }).toString().trim(),
    title: 'UI-04-F1 Culinary Studio measurement and polish production build screenshots',
    preview: 'controlled provider response using repository starter food photograph',
    captures: [] as Record<string, unknown>[],
  };
  const captures = evidence.captures as Record<string, unknown>[];
  try {
    let quoteCalls = 0;
    let generateCalls = 0;
    await session.cdp.send('Fetch.enable', {
      patterns: [
        { urlPattern: '*api/shiso/turn*', requestStage: 'Request' },
        { urlPattern: '*api/session/bootstrap*', requestStage: 'Request' },
        { urlPattern: '*api/recipes/image/*', requestStage: 'Request' },
      ],
    });
    session.cdp.on('Fetch.requestPaused', (params: any) => {
      void (async () => {
        try {
          const url = String(params.request?.url ?? '');
          const method = String(params.request?.method ?? 'GET');
          const fulfill = async (status: number, contentType: string, body: string) => {
            await session.cdp.send('Fetch.fulfillRequest', {
              requestId: params.requestId,
              responseCode: status,
              responseHeaders: [{ name: 'Content-Type', value: contentType }],
              body: Buffer.from(body).toString('base64'),
            });
          };
          if (url.includes('/api/shiso/turn')) {
            let body: Record<string, unknown> = {};
            try { body = JSON.parse(String(params.request?.postData ?? '{}')); } catch { body = {}; }
            const userMessage = String(body['user_message'] ?? '');
            const hasObservation = body['observation'] !== undefined;
            let payload: Record<string, unknown>;
            if (hasObservation) {
              payload = {
                ok: true, kind: 'reply',
                text: 'The working recipe is ready. The requested image quote is awaiting your provider confirmation.',
                proposals: [], model_invocations_used: 2, tool_calls_used: 1,
              };
            } else if (/looks good|generate the recipe/i.test(userMessage)) {
              payload = {
                ok: true, kind: 'tool_request', tool: 'create_recipe_draft',
                args: { tool: 'create_recipe_draft', draft: METRIC_CURRY_DRAFT },
                model_invocations_used: 1, tool_calls_used: 1,
              };
            } else {
              payload = {
                ok: true, kind: 'reply', text: PROPOSAL,
                proposals: [], model_invocations_used: 1, tool_calls_used: 0,
              };
            }
            await fulfill(200, 'application/json', JSON.stringify(payload));
            return;
          }
          if (url.includes('/api/session/bootstrap')) {
            await fulfill(200, 'application/json', JSON.stringify({ ok: true, expiresAt: Date.now() + 600_000 }));
            return;
          }
          if (url.includes('/api/recipes/image/quote')) {
            quoteCalls += 1;
            await fulfill(200, 'application/json', JSON.stringify({
              ok: true,
              provider: { id: 'openrouter-image', name: 'OpenRouter Image' },
              model: 'google/gemini-2.5-flash-image',
              credentialSource: 'session_only',
              costClass: 'paid',
              costLabel: 'Estimated provider charge',
              requiresConfirmation: true,
              confirmationToken: `shot-confirm-${quoteCalls}`,
              confirmationExpiresAt: Date.now() + 600_000,
            }));
            return;
          }
          if (url.includes('/api/recipes/image/generate')) {
            generateCalls += 1;
            let body: Record<string, unknown> = {};
            try { body = JSON.parse(String(params.request?.postData ?? '{}')); } catch { body = {}; }
            await fulfill(200, 'application/json', JSON.stringify({
              token: 'shot-preview-token',
              contentType: 'image/jpeg',
              provider: 'openrouter-image',
              model: 'google/gemini-2.5-flash-image',
              recipeContentHash: String(body['recipeContentHash'] ?? ''),
              vaultSessionId: '',
              expiresAt: Date.now() + 600_000,
            }));
            return;
          }
          if (url.includes('/api/recipes/image/preview/')) {
            if (method === 'DELETE') {
              await fulfill(200, 'application/json', JSON.stringify({ ok: true }));
            } else {
              await session.cdp.send('Fetch.fulfillRequest', {
                requestId: params.requestId,
                responseCode: 200,
                responseHeaders: [{ name: 'Content-Type', value: 'image/jpeg' }],
                body: PREVIEW_JPEG_BASE64,
              });
            }
            return;
          }
          await session.cdp.send('Fetch.continueRequest', { requestId: params.requestId });
        } catch {
          // Failures surface as UI timeout rather than silently passing.
        }
      })();
    });

    const setViewport = async (width: number, height: number, mobile: boolean) => {
      await session.cdp.send('Emulation.setDeviceMetricsOverride', {
        width, height, deviceScaleFactor: mobile ? 2 : 1, mobile,
      });
      await sleep(mobile ? 450 : 250);
    };
    const clickByText = async (selector: string, text: string) => {
      const clicked = await session.evaluate(`(() => {
        const el = Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find((node) => (node.textContent || '').includes(${JSON.stringify(text)}));
        if (el) el.click();
        return !!el;
      })()`);
      if (!clicked) throw new Error(`Could not find ${selector} containing ${text}`);
    };
    const clickButtonByLabel = async (label: string) => {
      const clicked = await session.evaluate(`(() => {
        const el = document.querySelector('button[aria-label=${JSON.stringify(label)}]');
        if (el) el.click();
        return !!el;
      })()`);
      if (!clicked) throw new Error(`Could not find button labelled ${label}`);
    };
    const closeShiso = async () => {
      const closed = await session.evaluate(`(() => {
        const el = document.querySelector('button[aria-label="Close SHISO workspace"]')
          || document.querySelector('button[aria-label="Close Shiso"]');
        if (el) el.click();
        return !!el;
      })()`);
      if (!closed) throw new Error('Could not close SHISO');
      await session.waitFor(`!document.querySelector('.kc-shiso-workspace') && !document.querySelector('.kc-shiso-compact-head')`, 10000);
    };
    const openFullWorkspace = async () => {
      await clickButtonByTextId('nav-chat-with-shiso');
      await session.waitFor(`!!document.querySelector('.kc-shiso-workspace-shell')`, 15000);
    };
    const clickButtonByTextId = async (id: string) => {
      const clicked = await session.evaluate(`(() => { const b = document.querySelector(${JSON.stringify('#' + id)}); if (b) b.click(); return !!b; })()`);
      if (!clicked) throw new Error(`Could not click #${id}`);
    };
    const openVaultSettings = async () => {
      await session.waitFor(`!!Array.from(document.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === 'Vault Settings')`, 10000);
      await clickByText('button', 'Vault Settings');
      await session.waitFor(`!!document.querySelector('#connect-vault-modal-card')`, 15000);
      await clickByText('#connect-vault-modal-card button', 'Preferences');
      await session.waitFor(`!!document.querySelector('#vault-panel-preferences')`, 10000);
      await sleep(200);
    };
    const closeVaultSettings = async () => {
      const closed = await session.evaluate(`(() => {
        const modal = document.querySelector('#connect-vault-modal-card')?.closest('[role="dialog"]') || document.querySelector('#connect-vault-modal-card');
        const close = modal?.querySelector('button[aria-label="Close Vault settings"]') || modal?.querySelector('button[aria-label^="Close"]');
        if (close) close.click();
        return !!close;
      })()`);
      if (!closed) throw new Error('Could not close Vault settings');
      await sleep(300);
    };
    const readWorkspaceMetrics = async () => session.evaluate(`(() => {
      const rect = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), height: Math.round(r.height) };
      };
      const hero = document.querySelector('.kc-studio-hero');
      const dock = document.querySelector('[data-testid="shiso-image-dock"]');
      const confirm = document.querySelector('[data-testid="shiso-image-confirm"]');
      const placeholder = document.querySelector('.kc-studio-hero-placeholder');
      const title = document.querySelector('.kc-studio-hero-overlay');
      const panel = document.querySelector('.kc-studio-panel');
      const scroll = document.querySelector('.kc-studio-scroll');
      const heroRect = rect(hero);
      const dockRect = rect(dock);
      const confirmRect = rect(confirm);
      const viewportHeight = window.innerHeight;
      const panelRect = rect(panel);
      const scrollRect = rect(scroll);
      const visibleBottom = panelRect ? Math.min(panelRect.bottom, scrollRect ? scrollRect.bottom : panelRect.bottom) : viewportHeight;
      const overlap = (a, b) => {
        const ra = rect(a); const rb = rect(b);
        if (!ra || !rb) return false;
        return !(ra.right <= rb.left || rb.right <= ra.left || ra.bottom <= rb.top || rb.bottom <= ra.top);
      };
      return {
        viewport: { width: window.innerWidth, height: window.innerHeight },
        documentScrollWidth: document.documentElement.scrollWidth,
        horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        hero: heroRect,
        dock: dockRect,
        confirm: confirmRect,
        heroDockGap: heroRect && dockRect ? Math.round(dockRect.top - heroRect.bottom) : null,
        dockBeforeBody: !!(dock && document.querySelector('.kc-studio-body') && (dock.compareDocumentPosition(document.querySelector('.kc-studio-body')) & Node.DOCUMENT_POSITION_FOLLOWING)),
        confirmInPanelViewport: confirmRect ? confirmRect.top >= (scrollRect ? scrollRect.top : 0) && confirmRect.bottom <= visibleBottom : false,
        titleOverlapsPlaceholder: overlap(title, placeholder),
        imagePanelCount: document.querySelectorAll('[data-testid="shiso-image-panel"]').length,
        confirmCount: document.querySelectorAll('[data-testid="shiso-image-confirm"]').length,
        generateImageCount: document.querySelectorAll('[data-testid="shiso-recipe-generate-image"]').length,
        heroIsEmpty: !!hero && hero.classList.contains('is-empty'),
        previewLoaded: (() => { const img = document.querySelector('[data-testid="shiso-image-preview"]'); return !!img && img.complete && img.naturalWidth > 0; })(),
      };
    })()`);
    const readCompactHeaderMetrics = async () => session.evaluate(`(() => {
      const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), height: Math.round(r.height) }; };
      const header = document.querySelector('.kc-shiso-compact-head');
      if (!header) return null;
      const avatar = header.querySelector('.kc-shiso-compact-avatar') || header.querySelector('svg');
      const title = header.querySelector('h2');
      const actions = header.querySelector(':scope > div:last-child');
      const overlap = (a, b) => { const ra = rect(a); const rb = rect(b); if (!ra || !rb) return false; return !(ra.right <= rb.left || rb.right <= ra.left || ra.bottom <= rb.top || rb.bottom <= ra.top); };
      return {
        header: rect(header),
        avatar: rect(avatar),
        title: rect(title),
        actions: rect(actions),
        avatarTitleOverlap: overlap(avatar, title),
        titleActionsOverlap: overlap(title, actions),
        horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      };
    })()`);

    await setViewport(1440, 960, false);
    await session.cdp.send('Page.navigate', { url: ORIGIN });
    await session.waitFor(`!!document.body && document.body.innerText.includes('Connect Vault')`, 30000, 'app boot');

    await session.evaluate(SYNTHETIC_VAULT);
    await session.evaluate(`(() => {
      const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent || '').trim() === 'Connect Vault');
      if (b) b.click();
      return !!b;
    })()`);
    await session.waitFor(`!!document.querySelector('#connect-vault-modal-card')`, 15000);
    await clickByText('#connect-vault-modal-card button', 'Live Directory Sync');
    await session.waitFor(`!!Array.from(document.querySelectorAll('#connect-vault-modal-card button')).find((x) => (x.textContent || '').includes('Choose Local Obsidian Vault Folder'))`, 10000);
    await clickByText('#connect-vault-modal-card button', 'Choose Local Obsidian Vault Folder');
    await session.waitFor(`(document.querySelector('#connect-vault-modal-card')?.innerText || '').includes('Connected')`, 25000);
    await sleep(250);
    // Dismiss the optional Signature Nine invitation so the Preferences panel
    // is shown directly, as it is after the owner's one-time choice.
    await session.evaluate(`(() => {
      const b = Array.from(document.querySelectorAll('#connect-vault-modal-card button')).find((x) => /Not Now/i.test(x.textContent || ''));
      if (b) b.click();
      return !!b;
    })()`);
    await sleep(200);
    await closeVaultSettings();

    // Save Measurement Preferences through the real Vault Settings modal.
    await clickByText('button', 'Vault Settings');
    await session.waitFor(`!!document.querySelector('#connect-vault-modal-card')`, 15000);
    await clickByText('#connect-vault-modal-card button', 'Preferences');
    await session.waitFor(`!!document.querySelector('#vault-panel-preferences')`, 10000);
    await session.evaluate(`(() => { const b = document.querySelector('[data-testid="measurement-preference-metric"]'); if (b) b.click(); return !!b; })()`);
    await session.waitFor(`(document.querySelector('#connect-vault-modal-card')?.innerText || '').includes('Measurement preference saved: Metric')`, 10000);
    await sleep(250);
    await closeVaultSettings();

    await openFullWorkspace();
    await session.waitFor(`!!document.querySelector('textarea[placeholder="Ask Shiso…"]')`, 15000);
    const send = async (text: string) => {
      await session.evaluate(`(() => {
        const el = document.querySelector('textarea[placeholder="Ask Shiso…"]');
        if (!el) return false;
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(el, ${JSON.stringify(text)});
        el.dispatchEvent(new Event('input', { bubbles: true }));
        const form = el.closest('form');
        const btn = form && form.querySelector('button[type="submit"]');
        if (btn) btn.click();
        return !!btn;
      })()`);
    };
    await send("I don't have a curry recipe in my Vault.");
    await session.waitFor(`document.body.innerText.includes('Here is a complete Thai Green Coconut Curry recipe.')`, 25000, 'proposal reply');
    await session.waitFor(`!document.querySelector('[data-testid="shiso-progress"]')`, 25000);
    await sleep(250);
    await send('Looks good. Generate the recipe with an image.');
    await session.waitFor(`!!document.querySelector('[data-testid="shiso-created-recipe-draft"]')`, 30000, 'working recipe');
    await session.waitFor(`!!document.querySelector('[data-testid="shiso-image-confirm"]')`, 30000, 'image quote confirmation');
    await session.waitFor(`!document.querySelector('[data-testid="shiso-progress"]')`, 30000);
    await sleep(300);

    const themes = ['obsidian', 'blood-moon', 'nordic', 'parchment'] as const;
    const switchTheme = async (theme: string) => {
      const current = await session.evaluate(`document.documentElement.getAttribute('data-theme')`);
      if (current === theme) return;
      const shisoOpen = await session.evaluate(`!!document.querySelector('.kc-shiso-workspace-shell')`);
      if (shisoOpen) await closeShiso();
      await clickButtonByTextId('nav-themes');
      await session.waitFor(`!!document.querySelector('#theme-card-${theme}')`, 10000);
      await session.evaluate(`(() => { const b = document.querySelector('#theme-card-${theme}'); if (b) b.click(); return !!b; })()`);
      await session.waitFor(`document.documentElement.getAttribute('data-theme') === ${JSON.stringify(theme)}`, 10000);
      await sleep(250);
      await openFullWorkspace();
      await session.waitFor(`!!document.querySelector('[data-testid="shiso-created-recipe-draft"]')`, 15000);
    };
    const ensureWorkingWorkspace = async () => {
      const open = await session.evaluate(`!!document.querySelector('.kc-shiso-workspace-shell')`);
      if (!open) await openFullWorkspace();
      await session.waitFor(`!!document.querySelector('[data-testid="shiso-created-recipe-draft"]')`, 15000);
      await session.waitFor(`!document.querySelector('[data-testid="shiso-progress"]')`, 15000);
      await sleep(300);
    };
    const captureConfirmation = async (theme: string) => {
      await setViewport(1440, 960, false);
      await ensureWorkingWorkspace();
      await session.waitFor(`!!document.querySelector('[data-testid="shiso-image-confirm"]')`, 15000);
      await sleep(350);
      const desktopPath = join(OUT, `desktop-${theme}-confirmation.png`);
      await session.screenshot(desktopPath);
      const desktopMetrics = await readWorkspaceMetrics();
      captures.push({ kind: 'confirmation-desktop', theme, path: desktopPath, metrics: desktopMetrics });

      await setViewport(390, 844, true);
      await ensureWorkingWorkspace();
      await session.waitFor(`!!document.querySelector('[data-testid="shiso-image-confirm"]')`, 15000);
      await sleep(350);
      const mobilePath = join(OUT, `mobile-${theme}-confirmation.png`);
      await session.screenshot(mobilePath);
      const mobileMetrics = await readWorkspaceMetrics();
      captures.push({ kind: 'confirmation-mobile', theme, path: mobilePath, metrics: mobileMetrics });

      // Compact modal presentation on mobile: open via the bottom nav SHISO
      // destination after closing the full-page workspace (state persists).
      await closeShiso();
      await session.evaluate(`(() => {
        const nav = document.querySelector('nav[aria-label="Mobile primary"]');
        const btn = nav && Array.from(nav.querySelectorAll('button')).find((b) => (b.textContent || '').includes('SHISO'));
        if (btn) btn.click();
        return !!btn;
      })()`);
      await session.waitFor(`!!document.querySelector('.kc-shiso-compact-head')`, 15000);
      await sleep(300);
      const compactHeaderMetrics = await readCompactHeaderMetrics();
      const compactPath = join(OUT, `mobile-${theme}-compact.png`);
      await session.screenshot(compactPath);
      captures.push({ kind: 'compact-mobile', theme, path: compactPath, metrics: compactHeaderMetrics });
      await closeShiso();
      await setViewport(1440, 960, false);
      await openFullWorkspace();
      await ensureWorkingWorkspace();

      // Preferences panel in Vault Settings for this theme.
      await closeShiso();
      await openVaultSettings();
      await session.waitFor(`document.querySelector('[data-testid="measurement-preference-metric"]')?.getAttribute('aria-checked') === 'true'`, 10000);
      const preferencesPath = join(OUT, `desktop-${theme}-preferences.png`);
      await session.screenshot(preferencesPath);
      const preferencesDesktopMetrics = await session.evaluate(`(() => ({
        viewport: { width: innerWidth, height: innerHeight },
        horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1,
        metricChecked: document.querySelector('[data-testid="measurement-preference-metric"]')?.getAttribute('aria-checked'),
        optionCount: document.querySelectorAll('[role="radiogroup"][aria-label="Measurement Preferences"] [role="radio"]').length,
        panelText: document.querySelector('#vault-panel-preferences')?.textContent?.slice(0, 400) ?? '',
      }))()`);
      captures.push({ kind: 'preferences-desktop', theme, path: preferencesPath, metrics: preferencesDesktopMetrics });
      await setViewport(390, 844, true);
      await session.evaluate(`(() => {
        const panel = document.getElementById('vault-panel-preferences');
        if (panel) panel.scrollIntoView({ block: 'start' });
        return !!panel;
      })()`);
      await sleep(350);
      const mobilePreferencesPath = join(OUT, `mobile-${theme}-preferences.png`);
      await session.screenshot(mobilePreferencesPath);
      const preferencesMobileMetrics = await session.evaluate(`(() => {
        const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom) }; };
        return {
          viewport: { width: innerWidth, height: innerHeight },
          horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1,
          metricChecked: document.querySelector('[data-testid="measurement-preference-metric"]')?.getAttribute('aria-checked'),
          optionCount: document.querySelectorAll('[role="radiogroup"][aria-label="Measurement Preferences"] [role="radio"]').length,
          options: Array.from(document.querySelectorAll('[data-testid^="measurement-preference-"]')).map((el) => ({ id: el.getAttribute('data-testid'), rect: rect(el) })),
        };
      })()`);
      captures.push({ kind: 'preferences-mobile', theme, path: mobilePreferencesPath, metrics: preferencesMobileMetrics });
      await setViewport(1440, 960, false);
      await closeVaultSettings();
    };

    for (const theme of themes) {
      await switchTheme(theme);
      await captureConfirmation(theme);
      console.log(`captured confirmation + preferences for ${theme}`);
    }

    // Confirm once and capture the preview/title-overlay state across themes.
    await setViewport(1440, 960, false);
    await ensureWorkingWorkspace();
    await session.evaluate(`(() => { const b = document.querySelector('[data-testid="shiso-image-confirm"]'); if (b) b.click(); return !!b; })()`);
    await session.waitFor(`(() => { const img = document.querySelector('[data-testid="shiso-image-preview"]'); return !!img && img.complete && img.naturalWidth > 0; })()`, 30000, 'preview loaded');
    await sleep(400);
    expectCounts(quoteCalls, generateCalls, 1, 1);
    for (const theme of themes) {
      await switchTheme(theme);
      await setViewport(1440, 960, false);
      await ensureWorkingWorkspace();
      await session.waitFor(`(() => { const img = document.querySelector('[data-testid="shiso-image-preview"]'); return !!img && img.complete && img.naturalWidth > 0; })()`, 15000);
      await sleep(400);
      const desktopPath = join(OUT, `desktop-${theme}-preview.png`);
      await session.screenshot(desktopPath);
      captures.push({ kind: 'preview-desktop', theme, path: desktopPath, metrics: await readWorkspaceMetrics() });
      await setViewport(390, 844, true);
      await ensureWorkingWorkspace();
      await session.waitFor(`(() => { const img = document.querySelector('[data-testid="shiso-image-preview"]'); return !!img && img.complete && img.naturalWidth > 0; })()`, 15000);
      await sleep(400);
      const mobilePath = join(OUT, `mobile-${theme}-preview.png`);
      await session.screenshot(mobilePath);
      captures.push({ kind: 'preview-mobile', theme, path: mobilePath, metrics: await readWorkspaceMetrics() });
      await setViewport(1440, 960, false);
      console.log(`captured preview for ${theme}`);
    }
    expectCounts(quoteCalls, generateCalls, 1, 1);
    evidence.quoteCalls = quoteCalls;
    evidence.generateCalls = generateCalls;
    evidence.themes = themes;
    evidence.viewports = { desktop: { width: 1440, height: 960 }, mobile: { width: 390, height: 844 } };
    writeFileSync(join(OUT, 'capture-evidence.json'), JSON.stringify(evidence, null, 2));
    console.log(`done quotes=${quoteCalls} generates=${generateCalls} out=${OUT}`);
  } finally {
    await session.close();
    server.kill();
  }
}

function expectCounts(quoteCalls: number, generateCalls: number, expectedQuotes: number, expectedGenerates: number) {
  if (quoteCalls !== expectedQuotes || generateCalls !== expectedGenerates) {
    throw new Error(`Unexpected provider calls: quotes=${quoteCalls} generates=${generateCalls}, expected ${expectedQuotes}/${expectedGenerates}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
