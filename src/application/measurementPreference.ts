/**
 * Application settings authority for the persistent Measurement Preferences
 * setting. Storage stays behind the existing SettingsAdapter port.
 */
import type { SettingsAdapter } from './adapters/SettingsAdapter';
import {
  normalizeMeasurementPreference,
  type MeasurementPreference,
} from '../core/measurementPreference';

export const MEASUREMENT_PREFERENCE_SETTINGS_KEY = 'kitchen.codex.measurementPreference.v1';

export async function loadMeasurementPreference(
  settings: Pick<SettingsAdapter, 'get'>,
): Promise<MeasurementPreference> {
  try {
    return normalizeMeasurementPreference(await settings.get<unknown>(MEASUREMENT_PREFERENCE_SETTINGS_KEY));
  } catch {
    return 'none';
  }
}

export async function saveMeasurementPreference(
  settings: Pick<SettingsAdapter, 'set'>,
  preference: MeasurementPreference,
): Promise<MeasurementPreference> {
  const normalized = normalizeMeasurementPreference(preference);
  await settings.set(MEASUREMENT_PREFERENCE_SETTINGS_KEY, normalized);
  return normalized;
}
