/**
 * The Kitchen Codex — VaultAdapter contract (Phase 4C1).
 *
 * Application-facing port for recipe/vault file access. It is deliberately
 * SCOPED TO CURRENT NEEDS: listing, reading, writing, deleting and checking
 * Markdown recipe/note files in the user's vault. It is implementation-agnostic
 * (no File System Access API, no Obsidian Vault API, no Node fs, no IndexedDB) —
 * concrete platform adapters (browser FSA / Obsidian / PWA storage) implement it
 * later.
 *
 * This is a CONTRACT ONLY. No concrete implementation exists in this phase.
 *
 * Out of scope (deferred, do not add here):
 *   - sync / CRDT / conflict engine / cloud / collaboration / permissions matrix
 *   - watch()/change-notification (not required by the first seam)
 *   - media/asset byte handling (image resolution + saving currently lives in the
 *     browser-specific `vaultAssets` registry and will be a separate AssetAdapter
 *     or a later VaultAdapter extension; not included here to keep the first seam
 *     small and avoid a god interface).
 */

/** A Markdown file discovered in the vault. */
export interface VaultMarkdownFile {
  /** Vault-relative path (e.g. "Recipes/Japanese/Tonkotsu Ramen.md"). */
  path: string;
  /** File name with extension (e.g. "Tonkotsu Ramen.md"). */
  name: string;
}

/**
 * The minimal vault-access port. All methods are Promise-based because cross-
 * platform implementations (browser File System Access API, Obsidian Vault API,
 * PWA storage) are inherently async.
 */
export interface VaultAdapter {
  /** Lists every Markdown file in the vault (recipes + notes). */
  listMarkdownFiles(): Promise<VaultMarkdownFile[]>;
  /** Reads the raw Markdown text of a vault file by path. */
  readText(path: string): Promise<string>;
  /** Writes raw Markdown text to a vault file, creating or overwriting it. */
  writeText(path: string, content: string): Promise<void>;
  /**
   * Optional guarded write for an existing file. `beforeCommit` runs at each
   * application-controlled reversible checkpoint (before a staging stream is
   * opened and immediately before the platform commit). If it throws, no
   * commit is performed and staged resources are aborted where supported.
   * Callers that require a final authority check must fail closed when this
   * method is unavailable.
   */
  writeTextGuarded?(path: string, content: string, beforeCommit: () => void): Promise<void>;
  /**
   * Optional conditional write. Commits `content` only when the current file
   * content exactly equals `expected`. This is the general adapter contract;
   * image persistence separately requires authoritative conditional authority
   * (see `supportsAuthoritativeConditionalWrite`).
   *
   * LIMITATION (ASA-04-F1/F2): only the desktop native descriptor-relative
   * implementation provides authoritative conditional writes. Browser File
   * System Access and Obsidian adapters provide read/compare-then-write
   * behavior and cannot exclude a concurrent writer between the check and
   * commit. Automatic Image Atelier mutations reject those paths before any
   * download or asset allocation.
   */
  writeTextIfUnchanged?(path: string, content: string, expected: string): Promise<void>;
  /**
   * ASA-04-F2: true ONLY when this adapter has an authoritative conditional
   * write that can safely guard automatic image-reference mutations to existing
   * recipe Markdown. Browser FSA and Obsidian report false. Adapters that omit
   * this method are legacy/custom contracts; `hasConditionalMarkdownWrite`
   * treats legacy test adapters with `writeTextIfUnchanged` as authoritative
   * while all production adapters declare their capability explicitly.
   */
  supportsAuthoritativeConditionalWrite?(): boolean;
  /** Deletes a vault file by path. */
  delete(path: string): Promise<void>;
  /** Returns whether a vault file exists at the given path. */
  exists(path: string): Promise<boolean>;
}
