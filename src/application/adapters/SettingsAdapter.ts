/**
 * The Kitchen Codex — SettingsAdapter contract (Phase 4C1).
 *
 * Application-facing port for generic, keyed user settings persistence (UI
 * preferences, filter state, theme, provider *preferences* — never secrets).
 * It deliberately does NOT encode localStorage semantics: concrete adapters may
 * be localStorage (standalone/PWA), Obsidian plugin settings, or hosted
 * settings, and they hide that behind this contract.
 *
 * This is a CONTRACT ONLY. No concrete implementation exists in this phase.
 *
 * Out of scope (deferred): migration/versioning machinery, schema validation,
 * namespaces/capabilities, sync of settings (settings are low-value to sync).
 */

/**
 * All methods are Promise-based for cross-platform consistency. Even a trivial
 * localStorage-backed adapter can implement these as `Promise.resolve(...)`
 * wrappers, so callers always `await` and never special-case sync vs async.
 */
export interface SettingsAdapter {
  /** Reads a setting value (or `undefined` when absent). */
  get<T = unknown>(key: string): Promise<T | undefined>;
  /** Writes a setting value. */
  set<T = unknown>(key: string, value: T): Promise<void>;
  /** Removes a setting value. */
  remove(key: string): Promise<void>;
  /**
   * OPTIONAL supported-backing-store identity.
   *
   * Coordinated conversation and metadata persistence use this identity to
   * share ordering, ownership and deletion state across adapter wrappers that
   * address the SAME store. Adapters that omit it are isolated to their own
   * instance (the safe default for disposable test stores, hosted adapters and
   * unknown implementations).
   *
   * The returned object must be stable for the adapter's lifetime and must be
   * the same object for every wrapper over the same supported store. It must
   * NOT be a serialized path or other value that can collide across unrelated
   * stores.
   */
  storageScope?(): object;
  /**
   * OPTIONAL synchronous-write declaration.
   *
   * `true` means `set`/`remove` perform the physical write synchronously before
   * returning (localStorage-shaped adapters). Conversation teardown flushes use
   * this to preserve immediate-remount durability. Omitted/false means writes
   * may settle asynchronously and must be ordered by the persistence authority.
   */
  readonly synchronousWrites?: boolean;
}
