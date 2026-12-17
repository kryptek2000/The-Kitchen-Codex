/**
 * SHISO — bounded structured application evidence ledger.
 *
 * The application produces verified facts from Vault, nutrition and kitchen
 * observations. They must survive multiple model decisions without arbitrary
 * string slicing. The browser sends this compact JSON ledger in task_evidence
 * (still bounded by SHISO_LIMITS.maxTaskEvidenceChars). The server parses it
 * and performs the final allocation inside the turn-data budget, preserving
 * complete records or disclosing omissions explicitly.
 *
 * All ledger text is UNTRUSTED application data, never instructions.
 */

export type ShisoLedgerVaultMode = 'd' | 'c' | 't';

/** Row layout follows the section mode: d=[id,title,cuisine,category], c=[id,title], t=[title]. */
export type ShisoLedgerVaultRow = ReadonlyArray<string | null>;

export interface ShisoLedgerVault {
  /** total_recipes */
  readonly t: number;
  /** complete collection */
  readonly c: 0 | 1;
  /** unknown_cuisine_count */
  readonly u: number;
  /** cuisines aggregate */
  readonly cu: string;
  /** categories aggregate */
  readonly ca: string;
  /** page requests */
  readonly p: number;
  /** unique pages */
  readonly up: number;
  /** last offset / limit / next offset */
  readonly lo: number | null;
  readonly ll: number | null;
  readonly no: number | null;
  /** unique rows accumulated in the browser store */
  readonly a: number;
  readonly m: ShisoLedgerVaultMode;
  readonly r: readonly ShisoLedgerVaultRow[];
  /** Explicit title-display limit when long titles were shortened to keep all rows. */
  readonly tn?: number;
  /** Compact compatibility summary for direct request inspections. */
  readonly h?: string;
}

export interface ShisoLedgerShopping {
  /** actual total entries in the live shopping list */
  readonly total: number;
  /** entries returned by the bounded kitchen-context read */
  readonly retrieved: number;
  /** entries captured in the browser evidence store */
  readonly accumulated: number;
  /** entries present in this bounded wire ledger */
  readonly entries: ReadonlyArray<readonly [string, string, 0 | 1]>;
}

export interface ShisoLedgerKitchen {
  readonly p: string;
  readonly s: string;
  readonly mp?: ReadonlyArray<readonly [string, string, string, number | null, 0 | 1]>;
  readonly a?: readonly string[];
  readonly sh?: readonly [number, number, number, number, number, readonly string[]];
  readonly st?: ShisoLedgerShopping;
  readonly ck?: readonly [string, number];
  readonly tm?: ReadonlyArray<readonly [string, string, number, 0 | 1]>;
  /** Compact compatibility summary for direct request inspections. */
  readonly h?: string;
}

export interface ShisoLedgerNutrition {
  readonly state: string;
  readonly summary: string;
  readonly coverage: string;
  readonly reviewOpen: 0 | 1;
  readonly reviewCurrent: 0 | 1;
  readonly unsavedWorkingReview: 0 | 1;
  readonly resolved: number | null;
  readonly unresolved: number | null;
  readonly sourceBacked: number | null;
  readonly aiEstimated: number | null;
  readonly partialKnown: number | null;
  readonly savedState: string;
  readonly workingState: string;
  /** Which observation supplied the top-level provenance counts. */
  readonly provenanceSource: string;
  readonly savedCoverage?: readonly [number | null, number | null, number | null, number | null, number | null] | null;
  readonly workingCoverage?: readonly [number | null, number | null, number | null, number | null, number | null] | null;
  readonly totals: string;
  readonly unresolvedLines: readonly string[];
}

export interface ShisoLedgerRecipe {
  readonly t: string;
  /** Canonical recipe ID bound by the active application/Vault. */
  readonly id?: string;
  /** Compact Vault scope fingerprint. */
  readonly v?: string;
  /** Compact verified recipe revision fingerprint. */
  readonly rv?: string;
  /** provenance path; optional only when the wire budget removes repeated paths */
  readonly p?: string;
  readonly s: string;
  readonly ti: string;
  readonly gi: readonly string[];
  readonly it: ReadonlyArray<readonly [number, string]>;
  /** Ingredient total reported by the application (source + capture). */
  readonly gt: number;
  /** Instruction total reported by the application (source + capture). */
  readonly nt: number;
  /** Source/capture truncation flags. */
  readonly gtr?: 0 | 1;
  readonly itr?: 0 | 1;
  /** Explicit truncation note for request-level compatibility. */
  readonly note?: string;
}

export interface ShisoLedgerSearch {
  readonly q: string;
  readonly f: string;
  readonly tm: number;
  readonly r: ReadonlyArray<readonly [string, string, string | null, string | null]>;
}

export interface ShisoEvidenceLedger {
  readonly v: 2;
  readonly k?: ShisoLedgerKitchen;
  readonly i?: ShisoLedgerVault;
  readonly s?: readonly ShisoLedgerSearch[];
  readonly n?: ShisoLedgerNutrition;
  readonly r?: readonly ShisoLedgerRecipe[];
  /** Bounded readable relation evidence from composite Vault investigation. */
  readonly x?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safeString(value: unknown, max = 4000): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function safeNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function safeNullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function safeStringArray(value: unknown, maxItems: number, maxChars: number): string[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, maxItems).map((entry) => safeString(entry, maxChars));
}

function parseVault(raw: unknown): ShisoLedgerVault | undefined {
  if (!isRecord(raw)) return undefined;
  const m = raw['m'];
  if (m !== 'd' && m !== 'c' && m !== 't') return undefined;
  if (!Array.isArray(raw['r'])) return undefined;
  const rows: ShisoLedgerVaultRow[] = [];
  for (const row of raw['r'].slice(0, 200)) {
    if (!Array.isArray(row)) continue;
    rows.push(row.slice(0, 4).map((part) => (typeof part === 'string' ? part.slice(0, 260) : null)));
  }
  return {
    t: safeNumber(raw['t']),
    c: raw['c'] === 1 ? 1 : 0,
    u: safeNumber(raw['u']),
    cu: safeString(raw['cu'], 1200),
    ca: safeString(raw['ca'], 1200),
    p: safeNumber(raw['p']),
    up: safeNumber(raw['up']),
    lo: safeNullableNumber(raw['lo']),
    ll: safeNullableNumber(raw['ll']),
    no: safeNullableNumber(raw['no']),
    a: safeNumber(raw['a'], rows.length),
    m,
    r: rows,
    ...(typeof raw['tn'] === 'number' && Number.isFinite(raw['tn']) ? { tn: Math.max(1, Math.min(200, Math.floor(raw['tn']))) } : {}),
    ...(typeof raw['h'] === 'string' ? { h: raw['h'].slice(0, 400) } : {}),
  };
}

function parseKitchen(raw: unknown): ShisoLedgerKitchen | undefined {
  if (!isRecord(raw)) return undefined;
  const mp = Array.isArray(raw['mp'])
    ? raw['mp'].slice(0, 24).flatMap((entry) => {
        if (!Array.isArray(entry)) return [];
        const day = safeString(entry[0], 30);
        const meal = safeString(entry[1], 30);
        const title = safeString(entry[2], 220);
        if (!day || !meal || !title) return [];
        return [[day, meal, title, safeNullableNumber(entry[3]), entry[4] === 1 ? 1 : 0] as const];
      })
    : undefined;
  const actions = Array.isArray(raw['a']) ? safeStringArray(raw['a'], 10, 340) : undefined;
  const shRaw = raw['sh'];
  const sh = Array.isArray(shRaw)
    ? [safeNumber(shRaw[0]), safeNumber(shRaw[1]), safeNumber(shRaw[2]), safeNumber(shRaw[3]), safeNumber(shRaw[4]), safeStringArray(shRaw[5], 12, 140)] as const
    : undefined;
  const stRaw = isRecord(raw['st']) ? raw['st'] : null;
  let st: ShisoLedgerShopping | undefined;
  if (stRaw !== null) {
    const entries: Array<readonly [string, string, 0 | 1]> = [];
    if (Array.isArray(stRaw['entries'])) {
      for (const entry of stRaw['entries'].slice(0, 160)) {
        if (!Array.isArray(entry)) continue;
        const category = safeString(entry[0], 120) || 'Shopping';
        const text = safeString(entry[1], 320);
        if (!text) continue;
        entries.push([category, text, entry[2] === 1 ? 1 : 0]);
      }
    }
    st = {
      total: safeNumber(stRaw['total'], entries.length),
      retrieved: safeNumber(stRaw['retrieved'], entries.length),
      accumulated: safeNumber(stRaw['accumulated'], entries.length),
      entries,
    };
  }
  const ckRaw = raw['ck'];
  const ck = Array.isArray(ckRaw)
    ? [safeString(ckRaw[0], 220), safeNumber(ckRaw[1])] as const
    : undefined;
  const tm = Array.isArray(raw['tm'])
    ? raw['tm'].slice(0, 12).flatMap((entry) => {
        if (!Array.isArray(entry)) return [];
        const label = safeString(entry[1], 140);
        if (!label) return [];
        return [[safeString(entry[0], 140), label, safeNumber(entry[2]), entry[3] === 1 ? 1 : 0] as const];
      })
    : undefined;
  return {
    p: safeString(raw['p'], 100),
    s: safeString(raw['s'], 100),
    ...(mp && mp.length > 0 ? { mp } : {}),
    ...(actions && actions.length > 0 ? { a: actions } : {}),
    ...(sh ? { sh } : {}),
    ...(st ? { st } : {}),
    ...(ck ? { ck } : {}),
    ...(tm && tm.length > 0 ? { tm } : {}),
    ...(typeof raw['h'] === 'string' ? { h: raw['h'].slice(0, 400) } : {}),
  };
}

function parseNutrition(raw: unknown): ShisoLedgerNutrition | undefined {
  if (!isRecord(raw)) return undefined;
  return {
    state: safeString(raw['state'], 60) || 'unknown',
    summary: safeString(raw['summary'], 900),
    coverage: safeString(raw['coverage'], 900),
    reviewOpen: raw['reviewOpen'] === 1 ? 1 : 0,
    reviewCurrent: raw['reviewCurrent'] === 1 ? 1 : 0,
    unsavedWorkingReview: raw['unsavedWorkingReview'] === 1 ? 1 : 0,
    resolved: safeNullableNumber(raw['resolved']),
    unresolved: safeNullableNumber(raw['unresolved']),
    sourceBacked: safeNullableNumber(raw['sourceBacked']),
    aiEstimated: safeNullableNumber(raw['aiEstimated']),
    partialKnown: safeNullableNumber(raw['partialKnown']),
    savedState: safeString(raw['savedState'], 60) || 'none',
    workingState: safeString(raw['workingState'], 60) || 'none',
    provenanceSource: safeString(raw['provenanceSource'], 40) || 'unknown',
    ...(Array.isArray(raw['savedCoverage']) && raw['savedCoverage'].length === 5
      ? { savedCoverage: raw['savedCoverage'].map((entry) => safeNullableNumber(entry)) as [number | null, number | null, number | null, number | null, number | null] }
      : {}),
    ...(Array.isArray(raw['workingCoverage']) && raw['workingCoverage'].length === 5
      ? { workingCoverage: raw['workingCoverage'].map((entry) => safeNullableNumber(entry)) as [number | null, number | null, number | null, number | null, number | null] }
      : {}),
    totals: safeString(raw['totals'], 1600),
    unresolvedLines: Array.isArray(raw['unresolvedLines'])
      ? safeStringArray(raw['unresolvedLines'], 24, 260)
      : [],
  };
}

function parseRecipes(raw: unknown): ShisoLedgerRecipe[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const recipes: ShisoLedgerRecipe[] = [];
  for (const entry of raw.slice(0, 6)) {
    if (!isRecord(entry)) continue;
    const t = safeString(entry['t'], 220);
    if (!t) continue;
    const gi = safeStringArray(entry['gi'], 48, 320);
    const it: Array<readonly [number, string]> = [];
    if (Array.isArray(entry['it'])) {
      for (const step of entry['it'].slice(0, 30)) {
        if (!Array.isArray(step)) continue;
        const index = Math.max(0, Math.floor(safeNumber(step[0])));
        const text = safeString(step[1], 380);
        if (text) it.push([index, text]);
      }
    }
    recipes.push({
      t,
      ...(typeof entry['id'] === 'string' && entry['id'] ? { id: entry['id'].slice(0, 240) } : {}),
      ...(typeof entry['v'] === 'string' && entry['v'] ? { v: entry['v'].slice(0, 80) } : {}),
      ...(typeof entry['rv'] === 'string' && entry['rv'] ? { rv: entry['rv'].slice(0, 80) } : {}),
      ...(typeof entry['p'] === 'string' && entry['p'] ? { p: entry['p'].slice(0, 260) } : {}),
      s: safeString(entry['s'], 60) || 'not provided',
      ti: safeString(entry['ti'], 240) || 'not provided',
      gi,
      it,
      gt: Math.max(safeNumber(entry['gt'], gi.length), gi.length),
      nt: Math.max(safeNumber(entry['nt'], it.length), it.length),
      ...(entry['gtr'] === 1 ? { gtr: 1 } : {}),
      ...(entry['itr'] === 1 ? { itr: 1 } : {}),
      ...(typeof entry['note'] === 'string' ? { note: entry['note'].slice(0, 300) } : {}),
    });
  }
  return recipes.length > 0 ? recipes : undefined;
}

function parseSearches(raw: unknown): ShisoLedgerSearch[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const searches: ShisoLedgerSearch[] = [];
  for (const entry of raw.slice(0, 6)) {
    if (!isRecord(entry)) continue;
    const q = safeString(entry['q'], 140);
    if (!q) continue;
    const rows: Array<readonly [string, string, string | null, string | null]> = [];
    if (Array.isArray(entry['r'])) {
      for (const row of entry['r'].slice(0, 24)) {
        if (!Array.isArray(row)) continue;
        const id = safeString(row[0], 260);
        const title = safeString(row[1], 220);
        if (!id || !title) continue;
        rows.push([
          id,
          title,
          typeof row[2] === 'string' ? row[2].slice(0, 100) : null,
          typeof row[3] === 'string' ? row[3].slice(0, 100) : null,
        ]);
      }
    }
    searches.push({
      q,
      f: safeString(entry['f'], 60) || 'all',
      tm: safeNumber(entry['tm'], rows.length),
      r: rows,
    });
  }
  return searches.length > 0 ? searches : undefined;
}

/** Parses the compact structured ledger envelope; plain legacy text returns null. */
export function parseShisoEvidenceLedger(raw: string | undefined): ShisoEvidenceLedger | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text.startsWith('{') || !text.includes('"v":2')) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!isRecord(parsed) || parsed['v'] !== 2) return null;
    const k = parseKitchen(parsed['k']);
    const i = parseVault(parsed['i']);
    const n = parseNutrition(parsed['n']);
    const r = parseRecipes(parsed['r']);
    const s = parseSearches(parsed['s']);
    const x = typeof parsed['x'] === 'string' && parsed['x'].trim().length > 0
      ? parsed['x'].slice(0, 6000)
      : undefined;
    if (k === undefined && i === undefined && n === undefined && r === undefined && s === undefined && x === undefined) {
      return null;
    }
    return {
      v: 2,
      ...(k ? { k } : {}),
      ...(i ? { i } : {}),
      ...(s ? { s } : {}),
      ...(n ? { n } : {}),
      ...(r ? { r } : {}),
      ...(x ? { x } : {}),
    };
  } catch {
    return null;
  }
}

export function encodeShisoEvidenceLedger(ledger: ShisoEvidenceLedger): string {
  return JSON.stringify(ledger);
}

function selectEvenly<T>(items: readonly T[], count: number): T[] {
  if (count <= 0) return [];
  if (count >= items.length) return [...items];
  if (count === 1) return [items[0]!];
  const out: T[] = [];
  for (let index = 0; index < count; index += 1) {
    const pick = Math.round((index * (items.length - 1)) / (count - 1));
    out.push(items[pick]!);
  }
  return out;
}

function vaultRowParts(vault: ShisoLedgerVault, row: ShisoLedgerVaultRow): {
  id: string | null;
  title: string;
  cuisine: string | null;
  category: string | null;
} {
  if (vault.m === 'd') {
    return {
      id: typeof row[0] === 'string' ? row[0] : null,
      title: typeof row[1] === 'string' ? row[1] : 'Untitled recipe',
      cuisine: typeof row[2] === 'string' && row[2] ? row[2] : null,
      category: typeof row[3] === 'string' && row[3] ? row[3] : null,
    };
  }
  if (vault.m === 'c') {
    return {
      id: typeof row[0] === 'string' ? row[0] : null,
      title: typeof row[1] === 'string' ? row[1] : 'Untitled recipe',
      cuisine: null,
      category: null,
    };
  }
  return {
    id: null,
    title: typeof row[0] === 'string' ? row[0] : 'Untitled recipe',
    cuisine: null,
    category: null,
  };
}

type RenderState = {
  indexMode: ShisoLedgerVaultMode;
  indexCount: number;
  shoppingCount: number;
  recipeIngredients: number[];
  recipeSteps: number[];
  recipeProvenance: boolean[];
  searchLeads: number;
  searchRows: number[];
  kitchenSlots: number;
  kitchenActions: number;
  kitchenTimers: number;
  nutritionUnresolved: number;
  nutritionTotals: boolean;
  includeShoppingSample: boolean;
};

function initialState(ledger: ShisoEvidenceLedger): RenderState {
  return {
    indexMode: ledger.i?.m ?? 't',
    indexCount: ledger.i?.r.length ?? 0,
    shoppingCount: ledger.k?.st?.entries.length ?? 0,
    recipeIngredients: (ledger.r ?? []).map((recipe) => recipe.gi.length),
    recipeSteps: (ledger.r ?? []).map((recipe) => recipe.it.length),
    recipeProvenance: (ledger.r ?? []).map(() => true),
    searchLeads: Math.min(3, ledger.s?.length ?? 0),
    searchRows: (ledger.s ?? []).slice(-3).map((search) => Math.min(20, search.r.length)),
    kitchenSlots: ledger.k?.mp?.length ?? 0,
    kitchenActions: ledger.k?.a?.length ?? 0,
    kitchenTimers: ledger.k?.tm?.length ?? 0,
    nutritionUnresolved: Math.min(20, ledger.n?.unresolvedLines.length ?? 0),
    nutritionTotals: true,
    includeShoppingSample: true,
  };
}

function renderKitchen(kitchen: ShisoLedgerKitchen, state: RenderState): string {
  const lines = [
    'KITCHEN STATE (application receipts)',
    `plan_revision: ${kitchen.p || 'unknown'}`,
    `shopping_revision: ${kitchen.s || 'unknown'}`,
  ];
  const slots = kitchen.mp ?? [];
  if (slots.length > 0 && state.kitchenSlots > 0) {
    lines.push('Meal plan:');
    for (const slot of slots.slice(0, state.kitchenSlots)) {
      lines.push(`- ${slot[0]} ${slot[1]}: ${slot[2]}${slot[3] !== null ? ` (${slot[3]} servings)` : ''}${slot[4] === 1 ? '' : ' [unresolved recipe]'}`);
    }
    if (state.kitchenSlots < slots.length) {
      lines.push(`- ... ${slots.length - state.kitchenSlots} planned meal(s) omitted from prompt display.`);
    }
  } else if (slots.length > 0) {
    lines.push(`Meal plan: ${slots.length} planned meal(s) omitted from prompt display.`);
  }
  const actions = kitchen.a ?? [];
  if (actions.length > 0 && state.kitchenActions > 0) {
    lines.push('Recent kitchen receipts:');
    const shown = actions.slice(-Math.min(6, state.kitchenActions));
    for (const action of shown) lines.push(`- ${action}`);
    if (shown.length < actions.length) {
      lines.push(`- ... ${actions.length - shown.length} earlier kitchen receipt(s) omitted.`);
    }
  }
  if (kitchen.sh) {
    const [added, combined, preserved, skipped, ambiguous, sample] = kitchen.sh;
    lines.push(`Shopping: ${added} added, ${combined} combined, ${preserved} preserved categories, ${skipped} skipped, ${ambiguous} ambiguous`);
    if (state.includeShoppingSample && sample.length > 0) lines.push(`Sample items: ${sample.join('; ')}`);
  }
  if (kitchen.st) {
    const st = kitchen.st;
    const displayed = Math.min(state.shoppingCount, st.entries.length);
    const notRetrieved = Math.max(0, st.total - st.retrieved);
    const omitted = Math.max(0, st.total - displayed);
    const accumulatedNotDisplayed = Math.max(0, st.accumulated - displayed);
    lines.push(
      `Shopping list coverage: total_entries: ${st.total}; retrieved: ${st.retrieved}; accumulated: ${st.accumulated}; included_in_evidence: ${st.entries.length}; displayed: ${displayed}; omitted: ${omitted} (not_retrieved: ${notRetrieved}; accumulated_not_displayed: ${accumulatedNotDisplayed}).`,
    );
    if (displayed === st.total && st.retrieved === st.total && st.accumulated === st.total && st.entries.length === st.total) {
      lines.push(`Current shopping list (${st.total} item${st.total === 1 ? '' : 's'}):`);
    } else if (displayed > 0) {
      lines.push(`Current shopping list: showing ${displayed} of ${st.total} total entries (${omitted} omitted; omitted entries are not evidence of absence).`);
    } else {
      lines.push('Current shopping list: no entries displayed in this evidence; omitted entries are not evidence of absence.');
    }
    for (const entry of selectEvenly(st.entries, displayed)) {
      lines.push(`- ${entry[2] === 1 ? '[x]' : '[ ]'} ${entry[0]}: ${entry[1]}`);
    }
  }
  if (kitchen.ck) lines.push(`Cooking Mode: ${kitchen.ck[0]} at ${kitchen.ck[1]} servings`);
  const timers = kitchen.tm ?? [];
  if (timers.length > 0 && state.kitchenTimers > 0) {
    const shown = timers.slice(0, state.kitchenTimers);
    lines.push(`Timers: ${shown.map((timer) => `${timer[1]} (${timer[2]}s, ${timer[3] === 1 ? 'running' : 'paused'})`).join('; ')}`);
    if (shown.length < timers.length) lines.push(`- ... ${timers.length - shown.length} timer(s) omitted.`);
  }
  return lines.join('\n');
}

function renderVault(vault: ShisoLedgerVault, state: RenderState): string {
  const requestedMode = state.indexMode;
  const allowed: ShisoLedgerVaultMode[] =
    vault.m === 'd' ? ['d', 'c', 't'] : vault.m === 'c' ? ['c', 't'] : ['t'];
  const mode = allowed.includes(requestedMode) ? requestedMode : allowed[allowed.length - 1]!;
  const displayed = Math.min(state.indexCount, vault.r.length);
  const omittedAccumulated = Math.max(0, vault.a - displayed);
  const lines = [
    'VAULT COLLECTION EVIDENCE (application index; verified metadata only)',
    `total_recipes: ${vault.t}`,
    `unique_rows_accumulated: ${vault.a}; rows_in_evidence: ${vault.r.length}; displayed_rows: ${displayed}; omitted_rows: ${omittedAccumulated}; page_requests: ${vault.p}; unique_pages: ${vault.up}; complete: ${vault.c === 1 ? 'yes' : 'no'}`,
    `last_page: offset=${vault.lo ?? 'unknown'} limit=${vault.ll ?? 'unknown'} next_offset=${vault.no ?? 'none'}`,
    `unknown_cuisine_count: ${vault.u}`,
    `cuisines: ${vault.cu || 'not supplied'}`,
    `categories: ${vault.ca || 'not supplied'}`,
  ];
  const label = mode === 'd'
    ? 'id | title | cuisine | category'
    : mode === 'c'
      ? 'id | title (compact rows; cuisine/category aggregates above)'
      : `title only (${vault.tn !== undefined ? `titles truncated to ${vault.tn} characters with ellipsis; ` : ''}exact ids omitted; use a title search if an exact id is required)`;
  if (displayed > 0) lines.push(`rows (${label}):`);
  const rows = selectEvenly(vault.r, displayed);
  for (const row of rows) {
    const parts = vaultRowParts(vault, row);
    if (mode === 'd') {
      lines.push(`- ${parts.id ?? 'unknown'} | ${parts.title} | ${parts.cuisine ?? 'unknown'} | ${parts.category ?? 'uncategorized'}`);
    } else if (mode === 'c') {
      lines.push(`- ${parts.id ?? 'unknown'} | ${parts.title}`);
    } else {
      lines.push(`- ${parts.title}`);
    }
  }
  if (omittedAccumulated > 0) {
    lines.push(`- ... ${omittedAccumulated} accumulated row(s) not shown in this evidence; use a title search to locate a specific recipe${vault.c === 0 ? ', or get_vault_index with the next offset to complete collection coverage' : ''}.`);
  }
  if (vault.c === 0 && vault.t > vault.a) {
    lines.push(`- coverage is incomplete: ${vault.a} of ${vault.t} recipes accumulated.`);
  }
  return lines.join('\n');
}

function renderRecipe(
  recipe: ShisoLedgerRecipe,
  ingredientsWanted: number,
  stepsWanted: number,
  includeProvenance: boolean,
): string {
  const ingredients = recipe.gi.slice(0, Math.max(0, ingredientsWanted));
  const steps = recipe.it.slice(0, Math.max(0, stepsWanted));
  const stepText = steps.map(([index, step]) => `${index + 1}. ${step}`).join(' ');
  const ingredientText = ingredients.join('; ');
  const ingredientNote = ingredients.length < recipe.gt
    ? `; showing ${ingredients.length}; ${recipe.gt - ingredients.length} omitted from evidence${recipe.gtr === 1 ? '; source list truncated' : ''}`
    : recipe.gtr === 1
      ? '; TRUNCATED to the captured ingredients'
      : '';
  const instructionNote = steps.length < recipe.nt
    ? `; showing ${steps.length} complete step(s); ${recipe.nt - steps.length} omitted from evidence${recipe.itr === 1 ? '; source list truncated' : ''}`
    : recipe.itr === 1
      ? `; shown ${steps.length} complete captured step(s); source list truncated`
      : '';
  return [
    `RECIPE: ${recipe.t}`,
    ...(includeProvenance && recipe.p ? [`provenance: ${recipe.p}`] : []),
    `servings: ${recipe.s}`,
    `timing: ${recipe.ti}`,
    `ingredients (${recipe.gt} total${ingredientNote}): ${ingredientText || 'not provided'}`,
    `instructions (${recipe.nt} total${instructionNote}): ${stepText || 'not provided'}`,
  ].join('\n');
}

function renderSearches(searches: readonly ShisoLedgerSearch[], state: RenderState): string {
  const selected = searches.slice(-Math.max(0, state.searchLeads));
  const lines = ['VAULT SEARCH LEADS (application search results; verified metadata only)'];
  const rowBudgets = state.searchRows.slice(-Math.max(0, state.searchLeads));
  selected.forEach((search, index) => {
    const wanted = rowBudgets[index] ?? Math.min(20, search.r.length);
    const rows = selectEvenly(search.r, Math.min(wanted, search.r.length));
    lines.push(`- query "${search.q}" (${search.f}) -> ${search.tm} match${search.tm === 1 ? '' : 'es'}`);
    for (const row of rows) {
      lines.push(`  - ${row[0]} | ${row[1]} | ${row[2] ?? 'unknown'} | ${row[3] ?? 'uncategorized'}`);
    }
    if (rows.length < search.tm) {
      lines.push(`  - ... ${search.tm - rows.length} further match(es) not shown in this evidence.`);
    }
  });
  return lines.join('\n');
}

function renderNutrition(nutrition: ShisoLedgerNutrition, state: RenderState): string {
  const lines = [
    'NUTRITION READ EVIDENCE (application result; read-only)',
    `state: ${nutrition.state}; review_open: ${nutrition.reviewOpen === 1 ? 'yes' : 'no'}; review_current: ${nutrition.reviewCurrent === 1 ? 'yes' : 'no'}; unsaved_working_review: ${nutrition.unsavedWorkingReview === 1 ? 'yes' : 'no'}`,
    `saved_state: ${nutrition.savedState}; working_state: ${nutrition.workingState}`,
    `provenance_source: ${nutrition.provenanceSource}`,
  ];
  if (nutrition.savedCoverage) {
    lines.push(`saved_coverage: resolved=${nutrition.savedCoverage[0] ?? 'unknown'}; source_backed=${nutrition.savedCoverage[1] ?? 'unknown'}; ai_estimated=${nutrition.savedCoverage[2] ?? 'unknown'}; unresolved=${nutrition.savedCoverage[3] ?? 'unknown'}; partial_known=${nutrition.savedCoverage[4] ?? 'unknown'}`);
  }
  if (nutrition.workingCoverage) {
    lines.push(`working_coverage: resolved=${nutrition.workingCoverage[0] ?? 'unknown'}; source_backed=${nutrition.workingCoverage[1] ?? 'unknown'}; ai_estimated=${nutrition.workingCoverage[2] ?? 'unknown'}; unresolved=${nutrition.workingCoverage[3] ?? 'unknown'}; partial_known=${nutrition.workingCoverage[4] ?? 'unknown'}`);
  }
  lines.push(
    `summary: ${nutrition.summary || 'not supplied'}`,
    `coverage: ${nutrition.coverage || 'not supplied'}`,
    `resolved: ${nutrition.resolved ?? 'unknown'}; unresolved: ${nutrition.unresolved ?? 'unknown'}; source_backed: ${nutrition.sourceBacked ?? 'unknown'}; ai_estimated: ${nutrition.aiEstimated ?? 'unknown'}; partial_known: ${nutrition.partialKnown ?? 'unknown'}`,
  );
  const unresolved = nutrition.unresolvedLines.slice(0, Math.max(0, state.nutritionUnresolved));
  if (unresolved.length > 0) {
    lines.push(`unresolved lines:\n${unresolved.join('\n')}`);
    if (unresolved.length < nutrition.unresolvedLines.length) {
      lines.push(`- ... ${nutrition.unresolvedLines.length - unresolved.length} unresolved line label(s) omitted from evidence.`);
    }
  }
  if (nutrition.totals && state.nutritionTotals) lines.push(`totals: ${nutrition.totals}`);
  return lines.join('\n');
}

function renderState(ledger: ShisoEvidenceLedger, state: RenderState, includeKitchen: boolean): string {
  const blocks: string[] = [];
  if (includeKitchen && ledger.k) blocks.push(renderKitchen(ledger.k, state));
  if (ledger.i) {
    blocks.push(renderVault(ledger.i, state));
  } else if (ledger.s && ledger.s.length > 0 && state.searchLeads > 0) {
    blocks.push(renderSearches(ledger.s, state));
  }
  if (ledger.n) blocks.push(renderNutrition(ledger.n, state));
  if (ledger.r) {
    ledger.r.slice(0, 6).forEach((recipe, index) => {
      blocks.push(renderRecipe(
        recipe,
        state.recipeIngredients[index] ?? recipe.gi.length,
        state.recipeSteps[index] ?? recipe.it.length,
        state.recipeProvenance[index] !== false,
      ));
    });
  }
  if (ledger.x) blocks.push(ledger.x);
  return blocks.join('\n\n');
}

function halveBalanced(values: number[]): boolean {
  const max = Math.max(...values);
  if (max <= 0) return false;
  const index = values.findIndex((value) => value === max);
  if (index < 0) return false;
  values[index] = Math.max(0, max - 1);
  return true;
}

function reduceIndexRows(state: RenderState): boolean {
  if (state.indexCount <= 0) return false;
  state.indexCount = Math.max(0, state.indexCount - 1);
  return true;
}

function reduceShopping(state: RenderState): boolean {
  if (state.shoppingCount <= 0) return false;
  state.shoppingCount = Math.max(0, state.shoppingCount - 1);
  return true;
}

function reduceRecipeSteps(state: RenderState): boolean {
  return halveBalanced(state.recipeSteps);
}

function reduceRecipeIngredients(state: RenderState): boolean {
  return halveBalanced(state.recipeIngredients);
}

function reduceRecipeProvenance(state: RenderState): boolean {
  const index = state.recipeProvenance.findIndex((entry) => entry);
  if (index < 0) return false;
  state.recipeProvenance[index] = false;
  return true;
}

function reduceSearchRows(state: RenderState): boolean {
  const max = Math.max(...state.searchRows, 0);
  if (max <= 0) {
    if (state.searchLeads <= 0) return false;
    state.searchLeads -= 1;
    return true;
  }
  const index = state.searchRows.findIndex((value) => value === max);
  state.searchRows[index] = Math.max(0, max - 1);
  return true;
}

function reduceKitchenSlots(state: RenderState): boolean {
  if (state.kitchenSlots <= 0) return false;
  state.kitchenSlots -= 1;
  return true;
}

function reduceKitchenActions(state: RenderState): boolean {
  if (state.kitchenActions <= 0) return false;
  state.kitchenActions -= 1;
  return true;
}

function reduceKitchenTimers(state: RenderState): boolean {
  if (state.kitchenTimers <= 0) return false;
  state.kitchenTimers -= 1;
  return true;
}

function reduceNutritionUnresolved(state: RenderState): boolean {
  if (state.nutritionUnresolved <= 0) return false;
  state.nutritionUnresolved -= 1;
  return true;
}

function reduceNutritionTotals(state: RenderState): boolean {
  if (!state.nutritionTotals) return false;
  state.nutritionTotals = false;
  return true;
}

function reduceShoppingSample(state: RenderState): boolean {
  if (!state.includeShoppingSample) return false;
  state.includeShoppingSample = false;
  return true;
}

/**
 * Renders the structured ledger into bounded human-readable evidence.
 * Full records are always preferred. When degradation is required, detail is
 * removed in complete records/steps only and every reduction is disclosed.
 */
export interface ShisoLedgerRecipeRenderCoverage {
  readonly index: number;
  readonly complete: boolean;
  readonly displayedIngredients: number;
  readonly displayedSteps: number;
  readonly completeIngredients: number;
  readonly completeSteps: number;
}

export interface ShisoEvidenceLedgerRenderResult {
  readonly text: string;
  readonly recipes: readonly ShisoLedgerRecipeRenderCoverage[];
}

function recipeRenderCoverage(
  ledger: ShisoEvidenceLedger,
  state: RenderState,
): readonly ShisoLedgerRecipeRenderCoverage[] {
  return (ledger.r ?? []).map((recipe, index) => {
    const displayedIngredients = Math.min(
      Math.max(0, state.recipeIngredients[index] ?? recipe.gi.length),
      recipe.gi.length,
    );
    const displayedSteps = Math.min(
      Math.max(0, state.recipeSteps[index] ?? recipe.it.length),
      recipe.it.length,
    );
    const storedComplete = recipe.gi.length >= recipe.gt
      && recipe.it.length >= recipe.nt
      && recipe.gtr !== 1
      && recipe.itr !== 1
      && recipe.p !== undefined;
    return {
      index,
      complete: storedComplete
        && displayedIngredients >= recipe.gi.length
        && displayedSteps >= recipe.it.length
        && state.recipeProvenance[index] !== false,
      displayedIngredients,
      displayedSteps,
      completeIngredients: recipe.gi.length,
      completeSteps: recipe.it.length,
    };
  });
}

/**
 * Renders the structured ledger into bounded human-readable evidence and also
 * reports which recipe records were actually delivered completely in the final
 * text. Full records are always preferred; degradation removes complete
 * records/steps only and discloses every reduction.
 */
export function renderShisoEvidenceLedgerWithReport(
  ledger: ShisoEvidenceLedger,
  options: { readonly maxChars: number; readonly includeKitchen?: boolean },
): ShisoEvidenceLedgerRenderResult {
  const maxChars = Math.max(0, Math.floor(options.maxChars));
  const includeKitchen = options.includeKitchen !== false;
  const state = initialState(ledger);
  const finish = (text: string): ShisoEvidenceLedgerRenderResult => ({
    text,
    recipes: recipeRenderCoverage(ledger, state),
  });
  let rendered = renderState(ledger, state, includeKitchen);
  if (rendered.length <= maxChars) return finish(rendered);

  // First try carrying every record while reducing only the index row detail.
  if (ledger.i && ledger.i.m === 'd') {
    state.indexMode = 'c';
    rendered = renderState(ledger, state, includeKitchen);
    if (rendered.length <= maxChars) return finish(rendered);
  }
  if (ledger.i && ledger.i.m !== 't') {
    state.indexMode = 't';
    rendered = renderState(ledger, state, includeKitchen);
    if (rendered.length <= maxChars) return finish(rendered);
  }

  // Keep useful recipe evidence before dropping collection rows/detail.
  if (ledger.i && ledger.i.m === 'd') state.indexMode = 'c';
  const reducers: Array<(current: RenderState) => boolean> = [
    reduceIndexRows,
    reduceShopping,
    reduceSearchRows,
    reduceShoppingSample,
    reduceRecipeProvenance,
    reduceRecipeSteps,
    reduceRecipeIngredients,
    reduceKitchenActions,
    reduceKitchenSlots,
    reduceKitchenTimers,
    reduceNutritionUnresolved,
    reduceNutritionTotals,
  ];
  for (const reduce of reducers) {
    while (rendered.length > maxChars && reduce(state)) {
      rendered = renderState(ledger, state, includeKitchen);
    }
    if (rendered.length <= maxChars) return finish(rendered);
  }

  // Last resort: no detailed records remain. Emit only truthful section
  // skeletons that fit; never slice mid-record.
  if (rendered.length > maxChars) {
    const minimal = ['EVIDENCE BUDGET LIMIT: verified application evidence was accumulated but its detailed records could not fit the remaining prompt budget.'];
    return finish(minimal.join('\n').length <= maxChars ? minimal.join('\n') : '');
  }
  return finish(rendered);
}

export function renderShisoEvidenceLedger(
  ledger: ShisoEvidenceLedger,
  options: { readonly maxChars: number; readonly includeKitchen?: boolean },
): string {
  return renderShisoEvidenceLedgerWithReport(ledger, options).text;
}

function cloneLedger(ledger: ShisoEvidenceLedger): {
  v: 2;
  k?: {
    p: string; s: string;
    mp?: Array<[string, string, string, number | null, 0 | 1]>;
    a?: string[];
    sh?: [number, number, number, number, number, string[]];
    st?: { total: number; retrieved: number; accumulated: number; entries: Array<[string, string, 0 | 1]> };
    ck?: [string, number];
    tm?: Array<[string, string, number, 0 | 1]>;
    h?: string;
  };
  i?: {
    t: number; c: 0 | 1; u: number; cu: string; ca: string;
    p: number; up: number; lo: number | null; ll: number | null; no: number | null;
    a: number; m: ShisoLedgerVaultMode; r: Array<Array<string | null>>; tn?: number; h?: string;
  };
  s?: Array<{ q: string; f: string; tm: number; r: Array<[string, string, string | null, string | null]> }>;
  n?: {
    state: string; summary: string; coverage: string;
    reviewOpen: 0 | 1; reviewCurrent: 0 | 1; unsavedWorkingReview: 0 | 1;
    resolved: number | null; unresolved: number | null;
    sourceBacked: number | null; aiEstimated: number | null; partialKnown: number | null;
    savedState: string; workingState: string; provenanceSource: string;
    savedCoverage?: [number | null, number | null, number | null, number | null, number | null] | null;
    workingCoverage?: [number | null, number | null, number | null, number | null, number | null] | null;
    totals: string; unresolvedLines: string[];
  };
  r?: Array<{
    t: string; id?: string; v?: string; rv?: string; p?: string; s: string; ti: string;
    gi: string[]; it: Array<[number, string]>;
    gt: number; nt: number; gtr?: 0 | 1; itr?: 0 | 1; note?: string;
  }>;
  x?: string;
} {
  return JSON.parse(JSON.stringify(ledger)) as ReturnType<typeof cloneLedger>;
}

/**
 * Ensures the serialized structured ledger fits the existing 10,000-character
 * task-evidence bound. Reductions are structural and preserve all coverage
 * counts so the server can disclose exactly what was omitted.
 */
export function fitShisoEvidenceLedgerForWire(
  ledger: ShisoEvidenceLedger,
  maxChars: number,
): ShisoEvidenceLedger {
  const out = cloneLedger(ledger);
  const size = () => JSON.stringify(out).length;
  if (size() <= maxChars) return out as ShisoEvidenceLedger;

  const downgradeVault = (mode: ShisoLedgerVaultMode) => {
    if (!out.i) return false;
    if (out.i.m === 't' && mode !== 't') return false;
    if (out.i.m === mode) return false;
    const full = out.i.r;
    if (mode === 'c') {
      out.i.r = full.map((row) => out.i!.m === 'd' ? [row[0], row[1]] : [...row]);
    } else if (mode === 't') {
      out.i.r = full.map((row) => [out.i!.m === 'd' ? row[1] : out.i!.m === 'c' ? row[1] : row[0]]);
    }
    out.i.m = mode;
    return true;
  };
  if (out.i && out.i.m === 'd') {
    downgradeVault('c');
    if (size() <= maxChars) return out as ShisoEvidenceLedger;
  }
  if (out.i && out.i.m !== 't') {
    downgradeVault('t');
    if (size() <= maxChars) return out as ShisoEvidenceLedger;
  }

  // Preserve all collection rows, when possible, by shortening only the
  // display titles with an explicit ellipsis and title-display limit.
  if (out.i && out.i.r.length > 0 && size() > maxChars) {
    const originalRows = out.i.r.map((row) => [...row]);
    const titles = out.i.r.map((row) => String(row[0] ?? ''));
    const longest = Math.max(...titles.map((title) => title.length));
    // Leave modest room for the prompt wrapper and surrounding turn context so
    // shortening long titles does not immediately force row omissions later.
    const target = maxChars > 400 ? maxChars - 300 : maxChars;
    for (let limit = Math.min(longest, 140); limit >= 16; limit -= 1) {
      if (titles.every((title) => title.length <= limit)) continue;
      out.i.r = originalRows.map((row) => {
        const title = String(row[0] ?? '');
        return [title.length > limit ? `${title.slice(0, Math.max(0, limit - 1))}…` : title];
      });
      out.i.tn = limit;
      if (size() <= target) return out as ShisoEvidenceLedger;
    }
    out.i.r = originalRows;
    delete out.i.tn;
  }

  // Optional repeated recipe provenance is the first non-record detail removed.
  if (out.r) {
    let changed = true;
    while (changed) {
      changed = false;
      for (const recipe of out.r) {
        if (recipe.p !== undefined) {
          delete recipe.p;
          changed = true;
          if (size() <= maxChars) return out as ShisoEvidenceLedger;
        }
      }
    }
  }

  const shrinkBalancedRecipeArray = (key: 'gi' | 'it'): boolean => {
    if (!out.r) return false;
    let best = -1;
    let bestLength = 0;
    out.r.forEach((recipe, index) => {
      if (recipe[key].length > bestLength) {
        bestLength = recipe[key].length;
        best = index;
      }
    });
    if (best < 0 || bestLength <= 0) return false;
    out.r[best]![key].pop();
    return true;
  };

  // Drop optional search leads before core recipe/kitchen evidence.
  while (size() > maxChars && out.s && out.s.length > 0) {
    const last = out.s[out.s.length - 1]!;
    if (last.r.length > 0) last.r.pop();
    else out.s.pop();
  }
  if (size() <= maxChars) return out as ShisoEvidenceLedger;

  // Reduce collection rows evenly while retaining coverage metadata.
  while (size() > maxChars && out.i && out.i.r.length > 0) {
    out.i.r = selectEvenly(out.i.r, Math.max(0, out.i.r.length - 1));
  }
  if (size() <= maxChars) return out as ShisoEvidenceLedger;

  // Reduce shopping entries evenly while retaining total/retrieved/accumulated.
  while (size() > maxChars && out.k?.st && out.k.st.entries.length > 0) {
    out.k.st.entries = selectEvenly(out.k.st.entries, Math.max(0, out.k.st.entries.length - 1));
  }
  if (size() <= maxChars) return out as ShisoEvidenceLedger;

  // Reduce recipe instruction and ingredient lists fairly across records.
  while (size() > maxChars && shrinkBalancedRecipeArray('it')) {}
  if (size() <= maxChars) return out as ShisoEvidenceLedger;
  while (size() > maxChars && shrinkBalancedRecipeArray('gi')) {}
  if (size() <= maxChars) return out as ShisoEvidenceLedger;

  while (size() > maxChars && out.k?.a && out.k.a.length > 0) {
    out.k.a.pop();
  }
  while (size() > maxChars && out.k?.mp && out.k.mp.length > 0) {
    out.k.mp.pop();
  }
  while (size() > maxChars && out.k?.tm && out.k.tm.length > 0) {
    out.k.tm.pop();
  }
  while (size() > maxChars && out.n && out.n.unresolvedLines.length > 0) {
    out.n.unresolvedLines.pop();
  }
  if (size() <= maxChars) return out as ShisoEvidenceLedger;

  // Final worst-case: omit optional non-count detail fields. Coverage totals
  // remain in each surviving section.
  if (out.k?.sh) delete out.k.sh;
  if (out.k?.h) delete out.k.h;
  if (out.i?.h) delete out.i.h;
  if (out.i) {
    out.i.cu = out.i.cu.slice(0, 160);
    out.i.ca = out.i.ca.slice(0, 160);
  }
  if (out.n) {
    out.n.totals = '';
    out.n.summary = out.n.summary.slice(0, 160);
    out.n.coverage = out.n.coverage.slice(0, 160);
  }
  if (out.r) {
    for (const recipe of out.r) {
      recipe.gi = [];
      recipe.it = [];
      recipe.ti = recipe.ti.slice(0, 80);
    }
  }
  if (out.k?.st) out.k.st.entries = [];
  if (out.i) out.i.r = [];
  if (out.s) out.s = [];
  if (out.x && size() > maxChars) out.x = out.x.slice(0, Math.min(out.x.length, 2000));
  return out as ShisoEvidenceLedger;
}
