// Loot tiers by storey. A building whose storeys hold loot of different worth gives each storey its own assembly with
// this context, and the storey's tier range reaches every piece inside it, since the innermost range wins
// (`packages/engine/src/core/templates.ts`, `compileAssembly`). The rule is that a storey's tier never falls with
// depth, so going down is always worth at least what the storey above holds; `packages/deadvox/test/storeyLoot.test.ts`
// proves it against the engine's tier ladder, which this file does not copy. Why: `packages/deadvox/docs/building-pathway.md`,
// "Loot tiers by storey".
{
  // The storey's context: its building's usage and abundance, and its own tier with every tier below it.
  context(building, tier):: { usage: building.usage, tier: tier, lowerTiers: true }
                            + (if std.objectHas(building, 'abundance') then { abundance: building.abundance } else {}),
}
