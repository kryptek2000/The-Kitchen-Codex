/**
 * Compatibility re-export for the shared, domain-neutral canonical digest.
 *
 * The implementation moved to `src/core/digest.ts` so non-USDA authority code
 * (for example SHISO Vault identity) can use the exact same serialization and
 * SHA-256 behavior without importing the isolated USDA Phase 1 domain.
 */
export * from '../../digest';
