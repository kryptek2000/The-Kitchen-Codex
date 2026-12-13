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

/** One absolute objective-turn budget. */
export const SHISO_EXECUTION_DEADLINE_MS = 135_000;
/** Two physical attempts per permitted model decision. */
export const SHISO_MAX_PHYSICAL_ATTEMPTS = SHISO_LIMITS.maxModelInvocationsPerTurn * 2;
const LEASE_IDLE_TTL_MS = 10 * 60_000;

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
