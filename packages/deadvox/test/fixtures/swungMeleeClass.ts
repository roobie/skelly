import type { MeleeClassDef } from '@skelly/engine/internal/core/content.ts';
import { isSwungMeleeClass, type SwungMeleeClassDef } from '@skelly/engine/internal/core/meleeStrike.ts';

/** The melee class a held weapon or the fists swing, by id; a missing or body-only class fails the test. */
export const swungMeleeClass = (classes: ReadonlyMap<string, MeleeClassDef>, id: string): SwungMeleeClassDef => {
  const found = classes.get(id);
  if (found === undefined || !isSwungMeleeClass(found)) {
    throw new Error(`No swung melee class "${id}"`);
  }
  return found;
};
