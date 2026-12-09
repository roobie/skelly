import { claimed } from './capabilities.ts';
import type { Registry } from './content.ts';
import type { PlayerDef } from './schema.ts';

/** The player's body content. */
export const playerTuning = (registry: Registry): PlayerDef => {
  const tuning = claimed(registry.player, 'player');
  if (!tuning) {
    throw new Error('Missing player tuning');
  }
  return tuning;
};
