/**
 * The Kitchen Codex — free-first model picker (v0.8.0).
 *
 * A compact, dependency-free searchable model selector used for OpenRouter text
 * and image surfaces. It is a pure presentational component over the normalized
 * server catalog; it NEVER fetches, never spends, and never persists anything.
 *
 * UX:
 *   - Trigger shows the current model + a concise price/cost label.
 *   - Panel: local search (display name / model id), Free / Budget / All tabs,
 *     free-first grouping, compact capability badges.
 *   - Image surfaces truthfully show "No free image models currently available."
 *     when the live catalog proves no free image model.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { STRICT_JSON_SCHEMA_PROFILE, APPLICATION_VALIDATED_JSON_PROFILE, type OpenRouterProfile } from '../core/ai/openRouterProfile';
import {
  countFreeModels,
  formatImageModelPrice,
  formatModelPrice,
  freeVerificationLabel,
  modelBadges,
  modelCostClass,
  pickerModels,
  probeFailureMessage,
  recipeVerificationLabel,
  type ModelPickerGroup,
  type ModelVerificationView,
  type SurfaceModelOption,
} from './modelPicker';

const GROUP_LABELS: { key: ModelPickerGroup; label: string }[] = [
  { key: 'free', label: 'Free' },
  { key: 'budget', label: 'Budget' },
  { key: 'all', label: 'All compatible' },
];

export interface ModelPickerProps {
  kind: 'text' | 'image';
  models: SurfaceModelOption[];
  /** Discovered but NON-selectable models (informational only; never executable). */
  discoveredModels?: SurfaceModelOption[];
  value?: string;
  onChange: (modelId: string | undefined) => void;
  /** Test/SSR affordance: render the panel expanded. */
  defaultOpen?: boolean;
  /**
   * Explicit capability-verification state per model id (text surface only).
   * Never persisted; supplied by the parent so the panel stays presentational.
   */
  verifications?: Record<string, ModelVerificationView>;
  /**
   * Explicit "Verify for Kitchen Codex" action for a discovered FREE text model.
   * NEVER invoked automatically — only from the user's click.
   */
  onVerifyModel?: (modelId: string, profile?: OpenRouterProfile) => void;
  /**
   * Explicit recipe-creation verification state per model id (text surface only).
   * Never persisted; supplied by the parent so the panel stays presentational.
   */
  recipeVerifications?: Record<string, ModelVerificationView>;
  /**
   * Explicit "Verify recipe creation" action for a profile-verified text model.
   * NEVER invoked automatically — only from the user's click.
   */
  onVerifyRecipeModel?: (modelId: string) => void;
}

/** Finds a model row by id. */
function findModel(models: SurfaceModelOption[], id: string | undefined): SurfaceModelOption | undefined {
  if (!id) return undefined;
  return models.find((m) => m.id === id);
}

export function ModelPicker({ kind, models, discoveredModels = [], value, onChange, defaultOpen = false, verifications = {}, onVerifyModel, recipeVerifications = {}, onVerifyRecipeModel }: ModelPickerProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState<ModelPickerGroup>('free');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const selected = findModel(models, value);
  const freeCount = useMemo(() => countFreeModels(models), [models]);
  const visible = useMemo(() => pickerModels(models, { query, group }), [models, query, group]);
  const discovered = useMemo(
    () => (kind === 'text' ? pickerModels(discoveredModels, { query, group: 'all' }).slice(0, 100) : []),
    [discoveredModels, query, kind]
  );
  const selectedLabel = selected?.displayName || selected?.id || 'Provider default';
  const priceLabel = (m: SurfaceModelOption) =>
    kind === 'image' ? formatImageModelPrice(m) : formatModelPrice(m);

  useEffect(() => {
    if (open) searchRef.current?.focus();
  }, [open]);

  return (
    <div className="space-y-1" data-model-picker={kind}>
      <button
        ref={triggerRef}
        type="button"
        data-surface-model-select={kind}
        data-model-picker-trigger={kind}
        aria-expanded={open}
        aria-controls={`model-picker-panel-${kind}`}
        aria-label={`${kind === 'image' ? 'Image' : 'Text'} model selection: ${selectedLabel}`}
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-11 w-full items-center justify-between gap-2 rounded-md border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-elevated,#1E1E1E)] px-3 py-2 text-left text-[12px] text-[var(--text-primary,#F3F4F6)] transition-colors hover:bg-[var(--bg-surface,#141414)]"
      >
        <span className="truncate text-left">
          {selectedLabel}
          {selected ? <span className="text-[var(--text-secondary,#9CA3AF)]"> · {priceLabel(selected)}</span> : null}
        </span>
        <span aria-hidden="true" className="text-[var(--text-secondary,#9CA3AF)]">
          {open ? '▲' : '▼'}
        </span>
      </button>

      {open && (
        <div
          id={`model-picker-panel-${kind}`}
          role="region"
          aria-label={`${kind === 'image' ? 'Image' : 'Text'} model options`}
          data-model-picker-panel={kind}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              setOpen(false);
              triggerRef.current?.focus();
            }
          }}
          className="space-y-2 rounded-lg border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-surface,#141414)] p-3"
        >
          <input
            ref={searchRef}
            type="text"
            data-model-picker-search={kind}
            aria-label={`Search ${kind === 'image' ? 'image' : 'text'} models`}
            placeholder="Search by name or model ID"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="min-h-10 w-full rounded-md border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-elevated,#1E1E1E)] px-3 py-2 text-[12px] text-[var(--text-primary,#F3F4F6)] placeholder:text-[var(--text-muted,#6B7280)]"
          />

          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter models by price">
            {GROUP_LABELS.map((g) => (
              <button
                key={g.key}
                type="button"
                data-model-picker-group={`${kind}:${g.key}`}
                aria-pressed={group === g.key}
                onClick={() => setGroup(g.key)}
                className={`min-h-9 rounded-md border px-3 py-1 text-[11px] transition-colors ${
                  group === g.key
                    ? 'border-[var(--accent-text,#F59E0B)] bg-[var(--accent-subtle,rgba(245,158,11,0.12))] text-[var(--text-primary,#F3F4F6)]'
                    : 'border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-elevated,#1E1E1E)] text-[var(--text-secondary,#9CA3AF)] hover:text-[var(--text-primary,#F3F4F6)]'
                }`}
              >
                {g.label}
              </button>
            ))}
          </div>

          {group === 'free' && freeCount === 0 && (
            <div data-model-picker-empty={kind} className="px-1 py-2 text-[11px] text-[var(--text-secondary,#9CA3AF)]">
              {kind === 'image'
                ? 'No free image-generation models currently available.'
                : 'No free models currently available.'}
            </div>
          )}

          <button
            type="button"
            data-model-picker-default={kind}
            onClick={() => {
              onChange(undefined);
              setOpen(false);
            }}
            className="min-h-10 w-full rounded-md px-2 text-left text-[12px] text-[var(--text-secondary,#9CA3AF)] hover:bg-[var(--bg-elevated,#1E1E1E)] hover:text-[var(--text-primary,#F3F4F6)]"
          >
            Provider default
          </button>

            <ul className="max-h-64 space-y-0.5 overflow-y-auto" aria-label="Selectable models">
            {visible.map((model) => {
              const badges = modelBadges(model);
              const isSelected = model.id === value;
              const recipeEligible =
                kind === 'text' && model.recipeGenerationCandidate === true && Boolean(onVerifyRecipeModel);
              const recipeVerification = recipeVerifications[model.id];
              const recipeState =
                recipeVerification?.state ?? (model.recipeGenerationVerified ? 'verified' : 'idle');
              return (
                <li key={model.id}>
                  <button
                    type="button"
                    data-model-option={model.id}
                    aria-current={isSelected}
                    onClick={() => {
                      onChange(model.id);
                      setOpen(false);
                    }}
                    className={`min-h-12 w-full rounded-md px-2 py-2 text-left hover:bg-[var(--bg-elevated,#1E1E1E)] ${
                      isSelected ? 'bg-[var(--accent-subtle,rgba(245,158,11,0.12))]' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[12px] text-[var(--text-primary,#F3F4F6)]">
                        {model.displayName || model.id}
                      </span>
                      <span className="shrink-0 text-[11px] text-[var(--text-secondary,#9CA3AF)]">
                        {priceLabel(model)}
                      </span>
                    </div>
                    <div className="truncate font-mono text-[10px] text-[var(--text-muted,#6B7280)]">{model.id}</div>
                    {badges.length > 0 && (
                      <div className="flex flex-wrap gap-1 mt-0.5">
                        {badges.map((badge) => (
                          <span
                            key={badge}
                            className={`rounded border px-1.5 py-0.5 text-[9px] ${
                              badge === 'FREE'
                                ? 'border-[var(--accent-text,#F59E0B)]/40 bg-[var(--accent-subtle,rgba(245,158,11,0.12))] text-[var(--accent-text,#F59E0B)]'
                                : 'border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-elevated,#1E1E1E)] text-[var(--text-secondary,#9CA3AF)]'
                            }`}
                          >
                            {badge}
                          </span>
                        ))}
                      </div>
                    )}
                  </button>
                  {recipeEligible && (
                    <div className="px-2 pb-1 flex flex-wrap items-center gap-2">
                      <span
                        data-model-recipe-state={model.id}
                      className={`text-[10px] ${
                          recipeState === 'verified'
                            ? 'text-[var(--accent-text,#F59E0B)]'
                            : 'text-[var(--text-secondary,#9CA3AF)]'
                        }`}
                      >
                        {recipeVerificationLabel(model, recipeVerification)}
                      </span>
                      <button
                        type="button"
                        data-model-verify-recipe={model.id}
                        onClick={() => onVerifyRecipeModel?.(model.id)}
                        disabled={recipeState === 'verifying'}
                        title="Makes exactly one free capability probe."
                        className="min-h-9 rounded-md border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-elevated,#1E1E1E)] px-3 py-1 text-[10px] font-medium text-[var(--text-primary,#F3F4F6)] transition-colors hover:bg-[var(--bg-surface,#141414)] disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {recipeState === 'verifying' ? 'Verifying…' : 'Verify recipe creation'}
                      </button>
                    </div>
                  )}
                  {recipeEligible && recipeState === 'failed' && (
                    <div
                      data-model-recipe-error={model.id}
                      className="px-2 pb-1 text-[10px] text-[var(--text-secondary,#9CA3AF)]"
                    >
                      {recipeVerification?.classification
                        ? probeFailureMessage(recipeVerification.classification)
                        : recipeVerification?.message ?? ''}
                    </div>
                  )}
                </li>
              );
            })}
            {visible.length === 0 && group !== 'free' && (
              <li className="px-2 py-2 text-[11px] text-[var(--text-secondary,#9CA3AF)]">No models match.</li>
            )}
          </ul>

          {discovered.length > 0 && (
            <div data-model-picker-discovered={kind} className="border-t border-[var(--border-subtle,rgba(255,255,255,0.08))] pt-2">
              <div className="px-1 py-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted,#6B7280)]">
                Discovered — not supported by the current Kitchen Codex runtime
              </div>
              <ul className="max-h-40 overflow-y-auto space-y-0.5">
                {discovered.map((model) => {
                  // A "Verify for Kitchen Codex" control is offered ONLY for FREE
                  // discovered text models the server marks as strict-structured
                  // CANDIDATES (verified free + ordinary text output + advertises
                  // response_format + structured_outputs). It is NEVER auto-run.
                  const isFreeText = kind === 'text' && modelCostClass(model) === 'free';
                  const eligible =
                    isFreeText && model.strictStructuredCandidate === true && Boolean(onVerifyModel);
                  const jsonEligible = isFreeText && model.jsonCandidate === true && Boolean(onVerifyModel);
                  const incompatible = isFreeText && model.strictStructuredCandidate !== true;
                  const verification = verifications[model.id];
                  const state = verification?.state ?? 'idle';
                  return (
                    <li
                      key={`discovered:${model.id}`}
                      data-model-option-discovered={model.id}
                      aria-disabled={!(eligible || jsonEligible)}
                      className="rounded-md px-2 py-2 opacity-90"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[12px] text-[var(--text-primary,#F3F4F6)]">
                          {model.displayName || model.id}
                        </span>
                        <span className="shrink-0 text-[11px] text-[var(--text-secondary,#9CA3AF)]">
                          {priceLabel(model)}
                        </span>
                      </div>
                      <div className="truncate font-mono text-[10px] text-[var(--text-muted,#6B7280)]">{model.id}</div>
                      {incompatible && (
                        <div
                          data-model-incompatible={model.id}
                          className="mt-1 text-[10px] text-[var(--text-secondary,#9CA3AF)]"
                        >
                          Strict structured output is unsupported by this model.
                          {jsonEligible ? ' Application-validated JSON can be tested separately.' : ''}
                        </div>
                      )}
                      {eligible && (
                        <div className="mt-1 flex flex-wrap items-center gap-2">
                          <span
                            data-model-verification-state={model.id}
                            className={`text-[10px] ${
                              state === 'verified'
                                ? 'text-[var(--accent-text,#F59E0B)]'
                                : 'text-[var(--text-secondary,#9CA3AF)]'
                            }`}
                          >
                            {freeVerificationLabel(model, verification)}
                          </span>
                          <button
                            type="button"
                            data-model-verify={model.id}
                            onClick={() => onVerifyModel?.(model.id, STRICT_JSON_SCHEMA_PROFILE)}
                            disabled={state === 'verifying'}
                            className="min-h-9 rounded-md border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-elevated,#1E1E1E)] px-3 py-1 text-[10px] font-medium text-[var(--text-primary,#F3F4F6)] transition-colors hover:bg-[var(--bg-surface,#141414)] disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            {state === 'verifying' ? 'Verifying…' : 'Verify for Kitchen Codex'}
                          </button>
                          <span className="text-[10px] text-[var(--text-secondary,#9CA3AF)]">Strict schema request · one free probe · application checks every answer</span>
                        </div>
                      )}
                      {jsonEligible && (
                        <div className="mt-1 space-y-1">
                          <button type="button" data-model-verify-json={model.id}
                            disabled={state === 'verifying'}
                            onClick={() => onVerifyModel?.(model.id, APPLICATION_VALIDATED_JSON_PROFILE)}
                            className="min-h-9 rounded-md border border-[var(--border-subtle,rgba(255,255,255,0.08))] px-3 py-1 text-[10px] text-[var(--text-primary,#F3F4F6)] disabled:opacity-40">
                            Verify application-validated JSON
                          </button>
                          <div className="text-[10px] text-[var(--text-secondary,#9CA3AF)]">One free probe. JSON mode; Kitchen Codex validates the schema. No provider schema-enforcement claim.</div>
                        </div>
                      )}
                      {(eligible || jsonEligible) && state === 'failed' && (
                        <div
                          data-model-verification-error={model.id}
                          className="mt-0.5 text-[10px] text-[var(--text-secondary,#9CA3AF)]"
                        >
                          {verification?.classification
                            ? probeFailureMessage(verification.classification)
                            : verification?.message ?? ''}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default ModelPicker;
