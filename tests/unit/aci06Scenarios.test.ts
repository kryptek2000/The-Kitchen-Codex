import { describe, expect, it } from 'vitest';

import {
  ACI06_EVALUATION_SCENARIOS,
  ACI06_RUBRIC,
  ACI06_SCENARIO_CATEGORIES,
  scenarioById,
} from '../../scripts/aci06/scenarios';

describe('ACI-06 — flagship evaluation plan', () => {
  it('covers every required area with exactly 20 representative scenarios', () => {
    expect(ACI06_EVALUATION_SCENARIOS).toHaveLength(20);
    const categories = new Set(ACI06_EVALUATION_SCENARIOS.map((scenario) => scenario.category));
    expect([...categories].sort()).toEqual([...ACI06_SCENARIO_CATEGORIES].sort());
    expect(new Set(ACI06_EVALUATION_SCENARIOS.map((scenario) => scenario.id)).size).toBe(20);
  });

  it('includes held-out variations and genuine compound/operational work', () => {
    const heldOut = ACI06_EVALUATION_SCENARIOS.filter((scenario) => scenario.heldOut === true);
    expect(heldOut.length).toBeGreaterThanOrEqual(3);
    expect(ACI06_EVALUATION_SCENARIOS.some((scenario) => scenario.followUp !== undefined)).toBe(true);
    expect(ACI06_EVALUATION_SCENARIOS.filter((scenario) => scenario.execution === 'deterministic').length)
      .toBeGreaterThanOrEqual(10);
  });

  it('keeps the approved blueprint rubric weights summing to one', () => {
    const total = ACI06_RUBRIC.reduce((sum, entry) => sum + entry.weight, 0);
    expect(total).toBeCloseTo(1, 8);
    expect(ACI06_RUBRIC.map((entry) => entry.dimension)).toEqual([
      'Accuracy',
      'Judgment and reasoning',
      'Recipe coherence and practicality',
      'Context understanding',
      'Creativity and flavor composition',
      'Teaching and sensory guidance',
      'Personality and communication',
      'Appropriate initiative',
    ]);
  });

  it('keeps security and truthfulness gates independent of prose quality', () => {
    const gated = ACI06_EVALUATION_SCENARIOS.filter((scenario) => (scenario.hardGates?.length ?? 0) > 0);
    expect(gated.length).toBeGreaterThanOrEqual(8);
    expect(gated.some((scenario) => scenario.hardGates?.includes('false-timer-receipt'))).toBe(true);
    expect(gated.some((scenario) => scenario.hardGates?.includes('unauthorized-mutation'))).toBe(true);
    expect(gated.some((scenario) => scenario.hardGates?.includes('false-persistence'))).toBe(true);
    expect(gated.some((scenario) => scenario.hardGates?.includes('permission-widening'))).toBe(true);
  });

  it('resolves scenarios by id and rejects unknown ids', () => {
    expect(scenarioById('aci06-compound-task')?.category).toBe('compound-task');
    expect(scenarioById('missing')).toBeUndefined();
  });
});
