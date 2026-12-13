/**
 * The Kitchen Codex — bounded local execution diagnostics (ASA-02).
 *
 * Operational metadata only. Never prompts, conversation content, recipes,
 * credential values, account identifiers, secret-bearing URLs or raw payloads.
 * This is an in-process ring buffer; nothing is sent off the machine.
 */

import { randomUUID } from "node:crypto";
import type { ProviderFailure, ProviderFailureStage } from "./providerFailure.js";
import type { AiOperation } from "./operations.js";

const MAX_TRACES = 200;
const MAX_ATTEMPTS_PER_TRACE = 8;

export interface ExecutionAttemptTrace {
  readonly attempt: number;
  readonly startedAt: number;
  readonly elapsedMs: number;
  readonly providerId?: string;
  readonly model?: string;
  readonly outcome: "success" | "failure" | "cancelled";
  readonly stage?: ProviderFailureStage;
  readonly domainCode?: string;
  readonly status?: number;
  readonly retryable?: boolean;
  readonly completion?: string;
}

export interface ExecutionTrace {
  readonly correlationId: string;
  readonly operation: AiOperation | "connection_test" | "image";
  readonly startedAt: number;
  readonly providerId?: string;
  readonly model?: string;
  readonly credentialSource?: string;
  readonly attempts: ExecutionAttemptTrace[];
  completedAt?: number;
  elapsedMs?: number;
  outcome?: "success" | "failure" | "cancelled";
  finalStage?: ProviderFailureStage;
  domainCode?: string;
  /** ASA-02-F1: truthful processing stage (never ahead of validation). */
  processingStage?: "transport" | "response_received" | "parsed" | "validated" | "application_verified";
  verifiedCompletionStage?: "validated" | "not_completed" | "uncertain";
}

const traces: ExecutionTrace[] = [];

function push(trace: ExecutionTrace): void {
  traces.push(trace);
  if (traces.length > MAX_TRACES) traces.splice(0, traces.length - MAX_TRACES);
}

/** Starts one bounded trace. The correlation id is anonymous and local. */
export function startExecutionTrace(input: {
  operation: ExecutionTrace["operation"];
  providerId?: string;
  model?: string;
  credentialSource?: string;
}): {
  trace: ExecutionTrace;
  recordAttempt(input: {
    providerId?: string;
    model?: string;
    outcome: ExecutionAttemptTrace["outcome"];
    failure?: ProviderFailure;
    startedAt?: number;
  }): void;
  settle(input: {
    outcome: "success" | "failure" | "cancelled";
    failure?: ProviderFailure;
    verifiedCompletionStage?: ExecutionTrace["verifiedCompletionStage"];
  }): void;
  /** Advances the truthful processing stage without asserting completion. */
  markStage(stage: NonNullable<ExecutionTrace["processingStage"]>): void;
} {
  const startedAt = Date.now();
  const trace: ExecutionTrace = {
    correlationId: randomUUID(),
    operation: input.operation,
    startedAt,
    ...(input.providerId ? { providerId: input.providerId } : {}),
    ...(input.model ? { model: input.model } : {}),
    ...(input.credentialSource ? { credentialSource: input.credentialSource } : {}),
    attempts: [],
  };
  push(trace);

  return {
    trace,
    recordAttempt(attempt) {
      if (trace.attempts.length >= MAX_ATTEMPTS_PER_TRACE) return;
      const attemptStart = attempt.startedAt ?? Date.now();
      trace.attempts.push({
        attempt: trace.attempts.length + 1,
        startedAt: attemptStart,
        elapsedMs: Math.max(0, Date.now() - attemptStart),
        ...(attempt.providerId ? { providerId: attempt.providerId } : {}),
        ...(attempt.model ? { model: attempt.model } : {}),
        outcome: attempt.outcome,
        ...(attempt.failure ? {
          stage: attempt.failure.stage,
          domainCode: attempt.failure.domainCode,
          ...(typeof attempt.failure.status === "number" ? { status: attempt.failure.status } : {}),
          retryable: attempt.failure.retryable,
          completion: attempt.failure.completion,
        } : {}),
      });
    },
    settle(settle) {
      const completedAt = Date.now();
      trace.completedAt = completedAt;
      trace.elapsedMs = Math.max(0, completedAt - startedAt);
      trace.outcome = settle.outcome;
      if (settle.failure) {
        trace.finalStage = settle.failure.stage;
        trace.domainCode = settle.failure.domainCode;
      }
      trace.verifiedCompletionStage = settle.verifiedCompletionStage ??
        (settle.outcome === "success" ? "validated" : settle.outcome === "cancelled" ? "uncertain" : "not_completed");
    },
    markStage(stage) {
      trace.processingStage = stage;
    },
  };
}

/** Returns a defensive, sanitized copy of the recent trace buffer. */
export function getRecentExecutionDiagnostics(limit = 50): ExecutionTrace[] {
  const bounded = Number.isInteger(limit) ? Math.max(1, Math.min(limit, MAX_TRACES)) : 50;
  return traces.slice(-bounded).map((trace) => ({
    ...trace,
    attempts: trace.attempts.map((attempt) => ({ ...attempt })),
  }));
}

/** Test-only reset. */
export function resetExecutionDiagnosticsForTests(): void {
  traces.length = 0;
}
