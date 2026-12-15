/**
 * ASA-04-F1 — small shared conditional Markdown transaction helper for image
 * persistence (generated-image save/replacement and external localization).
 *
 * INVARIANTS:
 *   - The initial image-reference write is CONDITIONAL on the originally
 *     validated canonical Markdown. A concurrent writer's newer content can
 *     never be overwritten by a late plain write.
 *   - The exact pre-transaction Markdown and the exact Markdown produced by this
 *     transaction are retained.
 *   - Rollback is attempted ONLY while the current observed content still equals
 *     the exact content written by this transaction. If another writer changed
 *     the file, that newer content is preserved and the conflict is reported.
 *   - If readback fails, current state cannot be established: no destructive
 *     write is attempted and an unverified outcome is reported.
 *   - A rollback is reported as restored only after a readback verifies the
 *     exact pre-transaction content.
 */

import type { VaultAdapter } from './adapters/VaultAdapter';

export interface ImageMarkdownVerificationFailure {
  readonly reason: string;
  readonly message: string;
}

export interface ImageMarkdownCommitRequest {
  /** Exact canonical Markdown validated before the transaction began. */
  readonly expectedMarkdown: string;
  /** Exact Markdown produced by this image transaction. */
  readonly transactionMarkdown: string;
  /** Verifies the canonical readback (reference + asset health). */
  readonly verify: (readBackMarkdown: string) => Promise<
    { readonly ok: true } | ({ readonly ok: false } & ImageMarkdownVerificationFailure)
  >;
}

export type ImageMarkdownCommitOutcome =
  | { readonly ok: true; readonly readBack: string }
  | {
      readonly ok: false;
      readonly status:
        | 'unavailable'
        | 'write_failed'
        | 'conflict_before_write'
        | 'unverified_readback'
        | 'verification_failed_restored'
        | 'verification_failed_intact'
        | 'verification_failed_restore_unverified'
        | 'verification_failed_conflict';
      readonly message: string;
      readonly verificationReason?: string;
      readonly originalError?: unknown;
      readonly currentMarkdown?: string;
    };

/**
 * ASA-04-F2: clear user-facing reason when a Vault lacks the authoritative
 * conditional writes required by automatic Image Atelier mutations.
 */
export const AUTHORITATIVE_IMAGE_PERSISTENCE_REQUIREMENT_MESSAGE =
  'Image changes require the Desktop Vault workflow, which provides authoritative conditional writes that protect newer recipe edits. Browser Vault and Obsidian image mutations are unavailable.';

export function hasConditionalMarkdownWrite(vault: VaultAdapter): boolean {
  if (typeof vault.writeTextIfUnchanged !== 'function') return false;
  const capability = (vault as VaultAdapter & {
    supportsAuthoritativeConditionalWrite?: () => boolean;
    supportsConditionalWrite?: () => boolean;
  }).supportsAuthoritativeConditionalWrite
    ?? (vault as VaultAdapter & { supportsConditionalWrite?: () => boolean }).supportsConditionalWrite;
  if (typeof capability === 'function') {
    try {
      return capability.call(vault) === true;
    } catch {
      return false;
    }
  }
  // Legacy/custom test adapters that predate the explicit capability method.
  // All production adapters (native desktop, browser FSA, Obsidian) declare it.
  return true;
}

export async function commitImageMarkdownTransaction(
  vault: VaultAdapter,
  path: string,
  request: ImageMarkdownCommitRequest,
): Promise<ImageMarkdownCommitOutcome> {
  if (!hasConditionalMarkdownWrite(vault)) {
    return {
      ok: false,
      status: 'unavailable',
      message: `${AUTHORITATIVE_IMAGE_PERSISTENCE_REQUIREMENT_MESSAGE} Nothing was changed.`,
    };
  }

  const readCurrent = async (): Promise<string | undefined> => {
    try {
      return await vault.readText(path);
    } catch {
      return undefined;
    }
  };

  const restoreIfTransactionContentCurrent = async (): Promise<'restored' | 'conflict' | 'unverified' | 'write_failed'> => {
    try {
      await vault.writeTextIfUnchanged!(path, request.expectedMarkdown, request.transactionMarkdown);
    } catch {
      const currentAfterFailure = await readCurrent();
      if (currentAfterFailure === undefined) return 'unverified';
      if (currentAfterFailure === request.expectedMarkdown) return 'restored';
      if (currentAfterFailure === request.transactionMarkdown) {
        // Still our exact content: the restore write itself failed.
        return 'write_failed';
      }
      return 'conflict';
    }
    const afterRestore = await readCurrent();
    if (afterRestore === request.expectedMarkdown) return 'restored';
    if (afterRestore === undefined) return 'unverified';
    return afterRestore === request.transactionMarkdown ? 'write_failed' : 'conflict';
  };

  // 1. Conditional initial write.
  try {
    await vault.writeTextIfUnchanged(path, request.transactionMarkdown, request.expectedMarkdown);
  } catch (error) {
    const current = await readCurrent();
    if (current === undefined) {
      // The write may or may not have committed and current state cannot be
      // established. Never issue a blind write.
      return {
        ok: false,
        status: 'unverified_readback',
        originalError: error,
        message: 'The recipe update could not be verified after a failed conditional write. Check the recipe before retrying.',
      };
    }
    if (current === request.expectedMarkdown) {
      return {
        ok: false,
        status: 'write_failed',
        originalError: error,
        message: 'The recipe Markdown could not be updated. The recipe was not changed by this image operation.',
      };
    }
    if (current === request.transactionMarkdown) {
      const restored = await restoreIfTransactionContentCurrent();
      if (restored === 'restored') {
        return {
          ok: false,
          status: 'verification_failed_restored',
          originalError: error,
          message: 'The conditional write did not report success. The previous recipe content was restored and verified.',
        };
      }
      if (restored === 'conflict') {
        return {
          ok: false,
          status: 'verification_failed_conflict',
          originalError: error,
          message: 'The conditional write did not report success, and another writer changed the recipe. The newer recipe content was preserved.',
        };
      }
      return {
        ok: false,
        status: 'verification_failed_restore_unverified',
        originalError: error,
        message: 'The conditional write did not report success, and the recipe state could not be verified. Check the recipe before retrying.',
      };
    }
    return {
      ok: false,
      status: 'conflict_before_write',
      originalError: error,
      currentMarkdown: current,
      message: 'The recipe changed before the image reference could be saved. The newer recipe content was preserved; the image was not saved.',
    };
  }

  // 2. Read back the exact canonical file.
  const readBack = await readCurrent();
  if (readBack === undefined) {
    return {
      ok: false,
      status: 'unverified_readback',
      message: 'The recipe update could not be verified after writing. The recipe may contain the new image reference; it was not reported as saved.',
    };
  }

  // 3. Verify canonical reference and asset health.
  const verification = await request.verify(readBack);
  if (!('reason' in verification)) return { ok: true, readBack };
  const verificationReason = verification.reason;
  const verificationMessage = verification.message;

  // 4. Verification failed with a known current readback. Preserve any newer
  //    writer; only roll back while current content is exactly our transaction.
  if (readBack === request.transactionMarkdown) {
    const restored = await restoreIfTransactionContentCurrent();
    if (restored === 'restored') {
      return {
        ok: false,
        status: 'verification_failed_restored',
        verificationReason: verificationReason,
        message: `${verificationMessage} The previous recipe content was restored and verified.`,
      };
    }
    if (restored === 'conflict') {
      return {
        ok: false,
        status: 'verification_failed_conflict',
        verificationReason: verificationReason,
        message: `${verificationMessage} Another writer changed the recipe during recovery; the newer recipe content was preserved.`,
      };
    }
    return {
      ok: false,
      status: 'verification_failed_restore_unverified',
      verificationReason: verificationReason,
      message: `${verificationMessage} The previous recipe content could not be confirmed as restored.`,
    };
  }
  if (readBack === request.expectedMarkdown) {
    return {
      ok: false,
      status: 'verification_failed_intact',
      verificationReason: verificationReason,
      message: `${verificationMessage} The previous recipe content is unchanged.`,
      currentMarkdown: readBack,
    };
  }
  return {
    ok: false,
    status: 'verification_failed_conflict',
    verificationReason: verificationReason,
    message: `${verificationMessage} Another writer changed the recipe after this write; the newer recipe content was preserved.`,
    currentMarkdown: readBack,
  };
}
