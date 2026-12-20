import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  discoverChrome,
  launchBrowserSession,
  sleep,
  startProductionServer,
  waitForProductionServer,
} from './browserHarness/cdpBrowser';

const ROOT = resolve(import.meta.dirname, '..');
const OUT = process.env.KC_UI04_SCREENSHOT_DIR ?? '/tmp/kc-ui04-screenshots';
mkdirSync(OUT, { recursive: true });

const PORT = 4770;
const CDP_PORT = 9470;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const PREVIEW_JPEG_BASE64 = readFileSync(join(ROOT, 'public/app-images/starter/thai-green-coconut-curry.jpg')).toString('base64');

const CURRY_DRAFT = {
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
    { amount: 2, unit: 'tbsp', name: 'coconut oil' },
    { amount: 1, unit: 'lb', name: 'boneless chicken thighs', preparation: 'sliced' },
    { amount: 4, unit: 'tbsp', name: 'green curry paste' },
    { amount: 1, unit: 'can', name: 'coconut milk' },
    { amount: 1, unit: 'cup', name: 'chicken stock' },
    { amount: 1, name: 'red bell pepper', preparation: 'sliced' },
    { amount: 1, unit: 'cup', name: 'bamboo shoots' },
    { amount: 1, unit: 'tbsp', name: 'fish sauce' },
    { amount: 1, unit: 'tsp', name: 'palm sugar' },
    { amount: 0.5, unit: 'cup', name: 'Thai basil leaves', optional: true },
  ],
  steps: [
    { text: 'Heat the coconut oil in a wide pot over medium-high heat and sear the chicken until golden.' },
    { text: 'Stir in the green curry paste and cook until fragrant, about 1 minute.' },
    { text: 'Pour in the coconut milk and stock, then simmer gently for 10 minutes.' },
    { text: 'Add the bell pepper, bamboo shoots, fish sauce and palm sugar; cook until the vegetables are crisp-tender.' },
    { text: 'Fold in the Thai basil if using and serve hot with jasmine rice.' },
  ],
};

const PROPOSAL = `Here is a complete Thai Green Coconut Curry recipe.

Yield: 4 servings

## Ingredients
- 2 tbsp coconut oil
- 1 lb boneless chicken thighs, sliced
- 4 tbsp green curry paste
- 1 can coconut milk
- 1 cup chicken stock
- 1 red bell pepper, sliced
- 1 cup bamboo shoots
- 1 tbsp fish sauce
- 1 tsp palm sugar
- 1/2 cup Thai basil leaves (optional)

## Instructions
1. Heat the coconut oil in a wide pot over medium-high heat and sear the chicken until golden.
2. Stir in the green curry paste and cook until fragrant, about 1 minute.
3. Pour in the coconut milk and stock, then simmer gently for 10 minutes.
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
                args: { tool: 'create_recipe_draft', draft: CURRY_DRAFT },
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

    await session.cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
    await session.cdp.send('Page.navigate', { url: ORIGIN });
    await session.waitFor(`!!document.body && document.body.innerText.includes('Connect Vault')`, 30000, 'app boot');

    await session.evaluate(SYNTHETIC_VAULT);
    await session.evaluate(`(() => {
      const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent || '').trim() === 'Connect Vault');
      if (b) b.click();
      return !!b;
    })()`);
    await session.waitFor(`!!document.querySelector('#connect-vault-modal-card')`, 15000);
    await session.evaluate(`(() => {
      const b = Array.from(document.querySelectorAll('#connect-vault-modal-card button')).find((x) => (x.textContent || '').includes('Live Directory Sync'));
      if (b) b.click();
      return !!b;
    })()`);
    await session.waitFor(`!!Array.from(document.querySelectorAll('#connect-vault-modal-card button')).find((x) => (x.textContent || '').includes('Choose Local Obsidian Vault Folder'))`, 10000);
    await session.evaluate(`(() => {
      const b = Array.from(document.querySelectorAll('#connect-vault-modal-card button')).find((x) => (x.textContent || '').includes('Choose Local Obsidian Vault Folder'));
      if (b) b.click();
      return !!b;
    })()`);
    await session.waitFor(`(document.querySelector('#connect-vault-modal-card')?.innerText || '').includes('Connected')`, 25000);
    await session.evaluate(`(() => {
      const modal = document.querySelector('#connect-vault-modal-card')?.closest('[role="dialog"]') || document.querySelector('#connect-vault-modal-card');
      const close = modal?.querySelector('button[aria-label="Close Vault settings"]') || modal?.querySelector('button[aria-label^="Close"]');
      if (close) close.click();
      return !!close || true;
    })()`);
    await sleep(400);
    await session.evaluate(`(() => { const b = document.querySelector('#nav-chat-with-shiso'); if (b) b.click(); return !!b; })()`);
    await session.waitFor(`!!document.querySelector('[data-testid="shiso-working-recipe-workspace"], .kc-shiso-workspace')`, 15000, 'workspace open');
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
    await sleep(300);

    await send('Looks good. Generate the recipe with an image.');
    await session.waitFor(`!!document.querySelector('[data-testid="shiso-created-recipe-draft"]')`, 30000, 'working recipe');
    await session.waitFor(`!!document.querySelector('[data-testid="shiso-image-confirm"]')`, 30000, 'image quote confirmation');
    await session.waitFor(`!document.querySelector('[data-testid="shiso-progress"]')`, 30000);
    await sleep(300);
    await session.evaluate(`(() => { const b = document.querySelector('[data-testid="shiso-image-confirm"]'); if (b) b.click(); return !!b; })()`);
    await session.waitFor(`(() => { const img = document.querySelector('[data-testid="shiso-image-preview"]'); return !!img && img.complete && img.naturalWidth > 0; })()`, 30000, 'preview loaded');
    await sleep(500);

    const themes = ['obsidian', 'blood-moon', 'nordic', 'parchment'] as const;
    for (const theme of themes) {
      // Switch themes through the real Themes view; the working recipe state is
      // preserved by the single SHISO session and reopened unchanged.
      await session.evaluate(`(() => { const b = document.querySelector('button[aria-label="Close SHISO workspace"]'); if (b) b.click(); return !!b; })()`);
      await session.waitFor(`!document.querySelector('.kc-shiso-workspace')`, 10000);
      await session.evaluate(`(() => { const b = document.querySelector('#nav-themes'); if (b) b.click(); return !!b; })()`);
      await session.waitFor(`!!document.querySelector('#theme-card-${theme}')`, 10000);
      await session.evaluate(`(() => { const b = document.querySelector('#theme-card-${theme}'); if (b) b.click(); return !!b; })()`);
      await session.waitFor(`document.documentElement.getAttribute('data-theme') === ${JSON.stringify(theme)}`, 10000);
      await sleep(250);
      await session.evaluate(`(() => { const b = document.querySelector('#nav-chat-with-shiso'); if (b) b.click(); return !!b; })()`);
      await session.waitFor(`!!document.querySelector('[data-testid="shiso-working-recipe-workspace"]')`, 15000);
      await session.waitFor(`(() => { const img = document.querySelector('[data-testid="shiso-image-preview"]'); return !!img && img.complete && img.naturalWidth > 0; })()`, 15000);
      await session.cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
      await sleep(450);
      await session.waitFor(`!!document.querySelector('[data-testid="shiso-created-recipe-draft"]')`, 10000);
      const desktopPath = join(OUT, `desktop-${theme}.png`);
      await session.screenshot(desktopPath);
      await session.cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      await sleep(600);
      const mobilePath = join(OUT, `mobile-${theme}.png`);
      await session.screenshot(mobilePath);
      await session.cdp.send('Emulation.clearDeviceMetricsOverride');
      await sleep(350);
      console.log(`captured ${theme}: desktop=${desktopPath} mobile=${mobilePath}`);
    }
    console.log(`done quotes=${quoteCalls} generates=${generateCalls}`);
    writeFileSync(join(OUT, 'capture-evidence.json'), JSON.stringify({
      capturedAt: new Date().toISOString(),
      origin: ORIGIN,
      quoteCalls,
      generateCalls,
      themes,
      viewports: { desktop: { width: 1440, height: 960 }, mobile: { width: 390, height: 844 } },
      title: 'UI-04 SHISO Culinary Studio production build screenshots',
      preview: 'controlled provider response using repository starter food photograph',
    }, null, 2));
  } finally {
    await session.close();
    server.kill();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
