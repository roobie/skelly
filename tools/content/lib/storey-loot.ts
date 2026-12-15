// Loot tiers by storey. A building whose storeys hold loot of different worth gives each storey its own assembly with
// the range this builds, and the range reaches every piece inside it, since the innermost range wins
// (`packages/engine/src/core/templates.ts`, `compileAssembly`). The rule that a storey's tier never falls with depth is
// held by `packages/deadvox/test/storeyLoot.test.ts`, against the engine's tier ladder, which this file does not copy.
// Why: `packages/deadvox/docs/building-pathway.md`, "Loot tiers by storey".
import type { LootContext, Tier } from './map-types.ts';

// The storey's context: its building's usage and abundance, and its own tier with every tier below it.
export function context(building: Pick<LootContext, 'usage' | 'abundance'>, tier: Tier): LootContext {
  return {
    usage: building.usage,
    tier,
    lowerTiers: true,
    ...(building.abundance === undefined ? {} : { abundance: building.abundance }),
  };
}
