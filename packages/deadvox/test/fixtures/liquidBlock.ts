import type { BlockDef } from '@skelly/engine/internal/core/schema.ts';
import { simRate } from '@skelly/engine/internal/core/time.ts';

export const fixtureLiquid: NonNullable<BlockDef['liquid']> = {
  pace: [0.8, 0.6, 0.4],
  verticalMetresPerSimSecond: simRate(1.2),
  eyeClearanceMetres: 0.2,
  surface: {
    shelf: { brightness: 1.1, pattern: 'rough' },
    deep: { brightness: 0.6, pattern: 'none' },
  },
};
