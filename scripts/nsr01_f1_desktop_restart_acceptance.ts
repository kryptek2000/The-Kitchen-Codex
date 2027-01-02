/**
 * Compatibility launcher for the test-only NSR-01 desktop restart acceptance
 * harness. The implementation lives under `tests/harness/` so no production or
 * script surface imports the AI-5A product-access contract.
 *
 *   npx tsx scripts/nsr01_f1_desktop_restart_acceptance.ts
 */
import '../tests/harness/nsr01_f1_desktop_restart_acceptance';
