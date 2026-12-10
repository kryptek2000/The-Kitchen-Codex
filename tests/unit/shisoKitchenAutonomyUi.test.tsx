// @vitest-environment jsdom
/**
 * ACI-06 — in-app kitchen approval and explicit standing autonomy.
 *
 * These tests use the real SHISO conversation loop and the real kitchen
 * capability. Only the network provider is a deterministic fixture; no Vault
 * write or live provider request is made.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';

import { ShisoModal, type ShisoKitchenAuthorityControl } from '../../src/components/ShisoModal';
import { ShisoEntryProvider, useShiso } from '../../src/application-ui/shisoEntryPoints';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import { createShisoKitchenCapability, type ShisoKitchenHost } from '../../src/application/shisoKitchen';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import type { ActiveTimer, MealPlanDay, ObsidianRecipe, ShoppingCategoryGroup } from '../../src/types';
import {
  EMPTY_KITCHEN_AUTHORITY_SCOPES,
  type ShisoKitchenAuthorityScopes,
} from '../../src/core/shiso/kitchenAuthority';

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => null });
});

afterEach(cleanup);

function memorySettings(): SettingsAdapter {
  const values = new Map<string, unknown>();
  return {
    get: async (key) => values.get(key) as never,
    set: async (key, value) => { values.set(key, value); },
    remove: async (key) => { values.delete(key); },
  };
}

const PASTA: ObsidianRecipe = {
  id: 'Recipes/Pasta.md',
  title: 'Pasta',
  fileName: 'Pasta.md',
  filePath: 'Recipes/Pasta.md',
  rawMarkdown: '',
  tags: [],
  category: 'Dinner',
  servings: 2,
  cuisine: '',
  difficulty: 'Easy',
  rating: 0,
  ingredients: [{ original: '1 lb pasta', name: 'pasta', amount: 1, unit: 'lb' }],
  instructions: [{ text: 'Boil the pasta.', stepNumber: 1 }],
  callouts: [],
  dataviewFields: {},
  wikilinks: [],
};

function makeKitchen(): {
  readonly capability: ReturnType<typeof createShisoKitchenCapability>;
  plan(): MealPlanDay[];
  shopping(): ShoppingCategoryGroup[];
  timers(): ActiveTimer[];
} {
  let plan: MealPlanDay[] = [];
  let shopping: ShoppingCategoryGroup[] = [];
  let timers: ActiveTimer[] = [];
  const host: ShisoKitchenHost = {
    getRecipes: () => [PASTA],
    getMealPlan: () => plan,
    getShopping: () => shopping,
    getCookingRecipe: () => null,
    getTimers: () => timers,
    now: () => 1_000,
    getVaultState: () => ({ connected: true, writable: true }),
    setMealPlan: (next) => { plan = next; },
    setShopping: (next) => { shopping = next; },
    setCookingRecipe: () => {},
    setTimers: (next) => { timers = next; },
    persistMealPlan: async () => ({ persisted: true }),
    persistShopping: async () => ({ persisted: true }),
  };
  return {
    capability: createShisoKitchenCapability(host),
    plan: () => plan,
    shopping: () => shopping,
    timers: () => timers,
  };
}

function proposalNetwork(): { adapter: NetworkAdapter; turns: () => number } {
  let step = 0;
  let turns = 0;
  const adapter = {
    post: vi.fn(async (path: string, body?: unknown) => {
      if (path !== '/api/shiso/turn') {
        return {
          status: 200,
          ok: true,
          data: path === '/api/providers' ? { providers: [] } : { ok: true, access: 'entitled', available: true },
        };
      }
      turns += 1;
      const request = (body ?? {}) as Record<string, unknown>;
      const observation = request['observation'] as Record<string, unknown> | undefined;
      const data = (observation?.['data'] ?? {}) as Record<string, unknown>;
      if (step === 0) {
        step += 1;
        return {
          status: 200,
          ok: true,
          data: {
            ok: true,
            kind: 'tool_request',
            tool: 'get_kitchen_context',
            args: { tool: 'get_kitchen_context' },
            model_invocations_used: 1,
            tool_calls_used: 0,
          },
        };
      }
      if (step === 1) {
        step += 1;
        return {
          status: 200,
          ok: true,
          data: {
            ok: true,
            kind: 'tool_request',
            tool: 'propose_kitchen_task',
            args: {
              tool: 'propose_kitchen_task',
              expected_plan_revision: data['plan_revision'],
              expected_shopping_revision: data['shopping_revision'],
              plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Pasta', servings: 2 }],
            },
            model_invocations_used: 2,
            tool_calls_used: 1,
          },
        };
      }
      return {
        status: 200,
        ok: true,
        data: {
          ok: true,
          kind: 'reply',
          text: 'Monday dinner is set to Pasta for two.',
          proposals: [],
          model_invocations_used: 3,
          tool_calls_used: 2,
        },
      };
    }),
    get: vi.fn(async () => ({ status: 404, ok: false, data: {} })),
    request: vi.fn(async (request: { path: string; body?: unknown }) => (await adapter.post(request.path, request.body)) as never),
  } as unknown as NetworkAdapter;
  return { adapter, turns: () => turns };
}

function authorityHost(initial: {
  active?: boolean;
  scopes?: ShisoKitchenAuthorityScopes;
} = {}) {
  const state = {
    active: initial.active ?? false,
    scopes: initial.scopes ?? EMPTY_KITCHEN_AUTHORITY_SCOPES,
  };
  return state;
}

function Host({
  settings,
  network,
  kitchen,
  authority,
}: {
  readonly settings: SettingsAdapter;
  readonly network: NetworkAdapter;
  readonly kitchen: ReturnType<typeof createShisoKitchenCapability>;
  readonly authority: ReturnType<typeof authorityHost>;
}) {
  return (
    <ShisoEntryProvider>
      <HostInner
        settings={settings}
        network={network}
        kitchen={kitchen}
        authority={authority}
      />
    </ShisoEntryProvider>
  );
}

function HostInner({
  settings,
  network,
  kitchen,
  authority,
}: {
  readonly settings: SettingsAdapter;
  readonly network: NetworkAdapter;
  readonly kitchen: ReturnType<typeof createShisoKitchenCapability>;
  readonly authority: ReturnType<typeof authorityHost>;
}) {
  const shiso = useShiso();
  const [, rerender] = useState(0);
  const control: ShisoKitchenAuthorityControl = {
    active: authority.active,
    scopes: authority.scopes,
    available: true,
    onChange: async (scopes) => {
      authority.scopes = scopes;
      authority.active = scopes.plan || scopes.shopping || scopes.cooking || scopes.timers;
      rerender((value) => value + 1);
    },
    onRevoke: async () => {
      authority.scopes = EMPTY_KITCHEN_AUTHORITY_SCOPES;
      authority.active = false;
      rerender((value) => value + 1);
    },
  };
  return (
    <>
      <button onClick={() => shiso.open('global')}>open shiso</button>
      <ShisoModal
        isOpen={shiso.isOpen}
        onClose={shiso.close}
        network={network}
        kitchen={kitchen}
        kitchenAuthority={control}
        recipe={null}
        settings={settings}
        nutritionSession={null}
        nutritionRows={[]}
        nutritionReviewRows={[]}
        nutritionSummary={null}
        nutritionUnsaved={false}
      />
    </>
  );
}

async function openAndSend() {
  fireEvent.click(screen.getByText('open shiso'));
  const composer = await screen.findByPlaceholderText('Ask Shiso…');
  fireEvent.change(composer, { target: { value: 'Plan Monday dinner with Pasta for two.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
}

describe('ACI-06 — contextual kitchen approval', () => {
  it('shows the exact application summary and executes only after approval', async () => {
    const settings = memorySettings();
    const kitchen = makeKitchen();
    const network = proposalNetwork();
    const authority = authorityHost();
    render(<Host settings={settings} network={network.adapter} kitchen={kitchen.capability} authority={authority} />);

    await openAndSend();
    const card = await screen.findByTestId('shiso-kitchen-approval', {}, { timeout: 15000 });
    expect(card.textContent).toContain('Monday dinner: Pasta [Pasta.md] (2 servings)');
    expect(kitchen.plan()).toEqual([]);

    fireEvent.click(screen.getByTestId('shiso-kitchen-approval-approve'));
    await screen.findByText('Monday dinner is set to Pasta for two.', {}, { timeout: 15000 });
    await waitFor(() => expect(kitchen.plan().find((day) => day.dayName === 'Monday')?.dinner?.recipeTitle).toBe('Pasta'));
    expect(screen.queryByTestId('shiso-kitchen-approval')).toBeNull();
    const receipt = screen.getByTestId('shiso-kitchen-receipt');
    expect(receipt.textContent).toContain('Approved by you');
    expect(receipt.textContent).toContain('Applied 1 planner edit');
  });

  it('never mutates when the approval is declined', async () => {
    const settings = memorySettings();
    const kitchen = makeKitchen();
    const network = proposalNetwork();
    const authority = authorityHost();
    render(<Host settings={settings} network={network.adapter} kitchen={kitchen.capability} authority={authority} />);

    await openAndSend();
    await screen.findByTestId('shiso-kitchen-approval', {}, { timeout: 15000 });
    fireEvent.click(screen.getByTestId('shiso-kitchen-approval-cancel'));
    await waitFor(() => expect(screen.queryByTestId('shiso-kitchen-approval')).toBeNull());
    expect(kitchen.plan()).toEqual([]);
    expect(screen.getByText(/did not approve|Nothing was changed|prepared/i)).toBeTruthy();
  });

  it('runs a covered task without another approval when the grant is active', async () => {
    const settings = memorySettings();
    const kitchen = makeKitchen();
    const network = proposalNetwork();
    const authority = authorityHost({
      active: true,
      scopes: { plan: true, shopping: false, cooking: false, timers: false },
    });
    render(<Host settings={settings} network={network.adapter} kitchen={kitchen.capability} authority={authority} />);

    await openAndSend();
    await screen.findByText('Monday dinner is set to Pasta for two.', {}, { timeout: 15000 });
    expect(screen.queryByTestId('shiso-kitchen-approval')).toBeNull();
    expect(screen.getByTestId('shiso-kitchen-receipt').textContent).toContain('Your Vault grant');
    expect(kitchen.plan().find((day) => day.dayName === 'Monday')?.dinner?.recipeTitle).toBe('Pasta');
  });

  it('lets the owner delegate the exact requested scopes from the approval card', async () => {
    const settings = memorySettings();
    const kitchen = makeKitchen();
    const network = proposalNetwork();
    const authority = authorityHost();
    render(<Host settings={settings} network={network.adapter} kitchen={kitchen.capability} authority={authority} />);

    await openAndSend();
    const remember = await screen.findByRole('checkbox', {}, { timeout: 15000 });
    fireEvent.click(remember);
    fireEvent.click(screen.getByTestId('shiso-kitchen-approval-approve'));
    await screen.findByText('Monday dinner is set to Pasta for two.', {}, { timeout: 15000 });
    expect(authority.active).toBe(true);
    expect(authority.scopes).toEqual({ plan: true, shopping: false, cooking: false, timers: false });
  });

  it('shows an inspectable grant and revokes it explicitly', async () => {
    const settings = memorySettings();
    const kitchen = makeKitchen();
    const network = proposalNetwork();
    const authority = authorityHost();
    render(<Host settings={settings} network={network.adapter} kitchen={kitchen.capability} authority={authority} />);

    fireEvent.click(screen.getByText('open shiso'));
    const toggle = await screen.findByTestId('shiso-kitchen-autonomy-toggle');
    fireEvent.click(toggle);
    const planSwitch = await screen.findByTestId('shiso-kitchen-autonomy-plan');
    expect(planSwitch.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(planSwitch);
    await waitFor(() => expect(authority.scopes.plan).toBe(true));
    await waitFor(() => expect(planSwitch.getAttribute('aria-checked')).toBe('true'));

    fireEvent.click(screen.getByTestId('shiso-kitchen-autonomy-revoke'));
    await waitFor(() => expect(authority.active).toBe(false));
    expect(authority.scopes).toEqual(EMPTY_KITCHEN_AUTHORITY_SCOPES);
  });

  it('stops the turn and declines the pending task without mutating', async () => {
    const settings = memorySettings();
    const kitchen = makeKitchen();
    const network = proposalNetwork();
    const authority = authorityHost();
    render(<Host settings={settings} network={network.adapter} kitchen={kitchen.capability} authority={authority} />);

    await openAndSend();
    await screen.findByTestId('shiso-kitchen-approval', {}, { timeout: 15000 });
    fireEvent.click(screen.getByTestId('shiso-stop'));
    await waitFor(() => expect(screen.queryByTestId('shiso-kitchen-approval')).toBeNull());
    expect(kitchen.plan()).toEqual([]);
    expect(screen.getByText(/cancelled|stopped/i)).toBeTruthy();
  });

  it('resolves a pending approval as declined when the surface closes', async () => {
    const settings = memorySettings();
    const kitchen = makeKitchen();
    const network = proposalNetwork();
    const authority = authorityHost();
    render(<Host settings={settings} network={network.adapter} kitchen={kitchen.capability} authority={authority} />);

    await openAndSend();
    await screen.findByTestId('shiso-kitchen-approval', {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Shiso' }));
    await waitFor(() => expect(screen.queryByTestId('shiso-kitchen-approval')).toBeNull());
    expect(kitchen.plan()).toEqual([]);
  });
});
