/**
 * SHISO conversation authority scope.
 *
 * A conversation's ordering, ownership, deletion and metadata publication are
 * properties of the ACTUAL supported backing store, not of a transient adapter
 * wrapper. BrowserSettingsAdapter wrappers around the same localStorage object
 * must share them; unrelated stores must not.
 *
 * Adapters opt into a shared scope by exposing `storageScope()`. Adapters that
 * do not (including disposable in-memory test doubles) remain scoped to their
 * own instance, preserving isolation.
 *
 * Owners are non-revivable identities. A newer owner has a higher creation
 * sequence and can transfer ownership of a conversation; an older owner can
 * still read the newest transcript but can never publish over the newer owner.
 */

import type { SettingsAdapter } from './adapters/SettingsAdapter';

export interface ShisoConversationOwner {
  readonly id: symbol;
  readonly sequence: number;
}

let nextOwnerSequence = 1;

/** Creates a fresh, non-revivable owner identity for one mounted surface. */
export function createShisoConversationOwner(): ShisoConversationOwner {
  return Object.freeze({
    id: Symbol('shiso-conversation-owner'),
    sequence: nextOwnerSequence++,
  });
}

interface ConversationScopeMetadata {
  deletionRevision: number;
}

const scopeMetadata = new WeakMap<object, ConversationScopeMetadata>();

/**
 * Resolves the supported backing-store scope. A shared scope object means
 * wrappers address the same durable store and must coordinate; an adapter
 * without `storageScope()` is its own isolated scope.
 */
export function shisoConversationScope(settings: SettingsAdapter): object {
  try {
    const scope = typeof settings.storageScope === 'function' ? settings.storageScope() : null;
    if (scope !== null && (typeof scope === 'object' || typeof scope === 'function')) {
      return scope;
    }
  } catch {
    // A broken scope probe must fail closed to adapter isolation, never to a
    // shared global scope.
  }
  return settings;
}

function metadataFor(settings: SettingsAdapter): ConversationScopeMetadata {
  const scope = shisoConversationScope(settings);
  let metadata = scopeMetadata.get(scope);
  if (!metadata) {
    metadata = { deletionRevision: 0 };
    scopeMetadata.set(scope, metadata);
  }
  return metadata;
}

/** Monotonic deletion revision shared by every wrapper over the same store. */
export function shisoConversationDeletionRevision(settings: SettingsAdapter): number {
  return metadataFor(settings).deletionRevision;
}

/** Called synchronously when a conversation key is tombstoned. */
export function noteShisoConversationDeletion(settings: SettingsAdapter): number {
  const metadata = metadataFor(settings);
  metadata.deletionRevision += 1;
  return metadata.deletionRevision;
}
