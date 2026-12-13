// Verification entry only: execute the original strict assertions under Vitest.
// The regression file and its runtime imports stay intact.
import { vi } from 'vitest';

vi.mock('node:test', async () => {
  const { it } = await import('vitest');
  return { test: it };
});

await import('./mockImportedGap.integration.mjs');
