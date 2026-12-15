/**
 * The Kitchen Codex — SHISO turn-wide execution authority (ASA-02-F1).
 *
 * The browser drives multiple decision requests for one objective. Trusted
 * server authority must span all of them:
 *
 *   - one absolute deadline covering discovery, inference, backoff and validation;
 *   - one cumulative physical-attempt allowance;
 *   - separate model-decision accounting;
 *   - no reset when a decision request returns a tool request.
 *
 * This is a small in-memory lease ledger, not a durable job runner. A process
 * restart forgets the lease and the client must start a new objective. Tokens
 * are opaque random ids minted by the server; a client cannot extend or reset a
 * live lease by editing counters.
 */

import { randomUUID } from "node:crypto";
import { SHISO_LIMITS } from "../../src/core/shiso/protocol.js";

/**
 * One absolute objective-turn budget. ASA-03-R1 raises the wall-clock envelope
 * from 135s to 180s so the additional bounded decisions can finish without
 * resetting the lease or extending provider attempts.
 */
export const SHISO_EXECUTION_DEADLINE_MS = 180_000;
/**
 * Cumulative physical adapter attempts remain capped at the existing 12. The
 * nine permitted decisions normally use one attempt each; retries share the
 * same three remaining slots and cannot extend the cost envelope.
 */
export const SHISO_MAX_PHYSICAL_ATTEMPTS = 12;
const LEASE_IDLE_TTL_MS = 10 * 60_000;

export interface ShisoExecutionAuthority {
  readonly operation: string;
  readonly providerId: string;
  readonly model: string;
  readonly credentialSource: string;
  readonly credentialGeneration?: number;
  readonly nativeAccountKey?: string;
  readonly nativeEpoch?: number;
  readonly policyMode: "server_default" | "server_managed";
  readonly policyProviderId?: string;
  readonly policyModelId?: string;
  readonly selectedCostClass?: string;
}

function sameAuthority(left: ShisoExecutionAuthority, right: ShisoExecutionAuthority): boolean {
  return (
    left.operation === right.operation &&
    left.providerId === right.providerId &&
    left.model === right.model &&
    left.credentialSource === right.credentialSource &&
    left.credentialGeneration === right.credentialGeneration &&
    left.nativeAccountKey === right.nativeAccountKey &&
    left.nativeEpoch === right.nativeEpoch &&
    left.policyMode === right.policyMode &&
    left.policyProviderId === right.policyProviderId &&
    left.policyModelId === right.policyModelId &&
    left.selectedCostClass === right.selectedCostClass
  );
}

export interface ShisoExecutionLease {
  readonly id: string;
  readonly deadlineAt: number;
  /** Remaining cumulative physical adapter attempts. */
  remainingAttempts(): number;
  /** Atomically consumes one physical attempt. False when none remain. */
  consumeAttempt(): boolean;
  /** Adds attempts performed by a runner that did not use `consumeAttempt`. */
  recordAttempts(count: number): void;
  /** Atomically consumes one model-decision slot. */
  beginDecision(): boolean;
  /**
   * Binds the first admitted effective authority, or verifies that a
   * continuation carries exactly the same authority. A mismatch never creates a
   * replacement binding.
   */
  bindAuthority(authority: ShisoExecutionAuthority): "bound" | "matched" | "conflict";
  /** The authority admitted for the objective, if bound. */
  authority(): ShisoExecutionAuthority | undefined;
  /** Releases the lease when the objective turn is finished or failed. */
  release(): void;
}

interface LeaseState {
  readonly id: string;
  readonly createdAt: number;
  readonly deadlineAt: number;
  physicalUsed: number;
  decisionsUsed: number;
  lastUsedAt: number;
  authority?: ShisoExecutionAuthority;
}

const leases = new Map<string, LeaseState>();

function isExpired(state: LeaseState, now = Date.now()): boolean {
  return now >= state.deadlineAt || now - state.lastUsedAt > LEASE_IDLE_TTL_MS;
}

function purgeExpired(now = Date.now()): void {
  for (const [id, state] of leases) {
    if (isExpired(state, now)) leases.delete(id);
  }
}

function wrap(state: LeaseState | null): ShisoExecutionLease | null {
  if (!state) return null;
  return {
    id: state.id,
    deadlineAt: state.deadlineAt,
    remainingAttempts: () => Math.max(0, SHISO_MAX_PHYSICAL_ATTEMPTS - state.physicalUsed),
    consumeAttempt: () => {
      if (Date.now() >= state.deadlineAt) return false;
      if (state.physicalUsed >= SHISO_MAX_PHYSICAL_ATTEMPTS) return false;
      state.physicalUsed += 1;
      state.lastUsedAt = Date.now();
      return true;
    },
    recordAttempts: (count) => {
      if (!Number.isFinite(count) || count <= 0) return;
      state.physicalUsed = Math.min(
        SHISO_MAX_PHYSICAL_ATTEMPTS,
        state.physicalUsed + Math.floor(count),
      );
      state.lastUsedAt = Date.now();
    },
    beginDecision: () => {
      state.lastUsedAt = Date.now();
      if (Date.now() >= state.deadlineAt) return false;
      if (state.decisionsUsed >= SHISO_LIMITS.maxModelInvocationsPerTurn) return false;
      state.decisionsUsed += 1;
      return true;
    },
    bindAuthority: (authority) => {
      if (!state.authority) {
        state.authority = Object.freeze({ ...authority });
        state.lastUsedAt = Date.now();
        return "bound";
      }
      state.lastUsedAt = Date.now();
      return sameAuthority(state.authority, authority) ? "matched" : "conflict";
    },
    authority: () => (state.authority ? { ...state.authority } : undefined),
    release: () => {
      if (leases.get(state.id) === state) leases.delete(state.id);
    },
  };
}

/** Creates a new authoritative objective-turn lease. */
export function createShisoExecutionLease(options: { now?: number; deadlineMs?: number } = {}): ShisoExecutionLease {
  const now = typeof options.now === "number" && Number.isFinite(options.now) ? options.now : Date.now();
  const deadlineMs =
    typeof options.deadlineMs === "number" && Number.isFinite(options.deadlineMs) && options.deadlineMs > 0
      ? Math.floor(options.deadlineMs)
      : SHISO_EXECUTION_DEADLINE_MS;
  const state: LeaseState = {
    id: randomUUID(),
    createdAt: now,
    deadlineAt: now + deadlineMs,
    physicalUsed: 0,
    decisionsUsed: 0,
    lastUsedAt: now,
  };
  purgeExpired(now);
  leases.set(state.id, state);
  return wrap(state)!;
}

/**
 * Joins the lease named by the client token. An unknown/expired token returns
 * null; it never silently creates replacement authority.
 */
export function joinShisoExecutionLease(token: unknown): ShisoExecutionLease | null {
  if (typeof token !== "string" || token.length < 8 || token.length > 64) return null;
  purgeExpired();
  const state = leases.get(token);
  if (!state || isExpired(state)) {
    leases.delete(token);
    return null;
  }
  return wrap(state);
}

/** Test-only reset. */
export function resetShisoExecutionLeasesForTests(): void {
  leases.clear();
}
