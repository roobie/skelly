// A building's loot tier never falls with depth: each storey hands its tier range to its pieces, and a storey below
// ranks at least as high as the storey over it (`tools/jsonnet/lib/storey-loot.libsonnet`). Why:
// `docs/building-pathway.md`, "Loot tiers by storey".
import { LOOT_TIERS, withLootDepth } from '@skelly/engine/internal/core/loot.ts';
import type { MapAssemblyDef } from '@skelly/engine/internal/core/schema.ts';
import { compileAssembly, kitSlotChoices } from '@skelly/engine/internal/core/templates.ts';
import { expect, it } from 'vitest';
import { startupContent } from './baseRegistry.ts';

const { registry } = startupContent();

const ranged = (assembly: MapAssemblyDef | undefined): boolean => assembly?.lootContext.lowerTiers === true;

/** The assemblies an assembly's slots may build. */
const nestedIn = (assembly: MapAssemblyDef): string[] =>
  assembly.slots.flatMap((slot) =>
    kitSlotChoices(registry, slot).flatMap(({ ref }) => (ref.kind === 'assembly' ? [ref.id] : [])),
  );

/** Whether a tier range is handed down anywhere in the assembly, itself included. */
const handsDown = (assembly: MapAssemblyDef): boolean =>
  ranged(assembly) || nestedIn(assembly).some((id) => handsDown(registry.mapAssemblies.get(id)!));

/**
 * Whole buildings: the assemblies nested in no other, such as a site or the gauntlet lab, whose levels are ranged
 * inside an unranged whole, that hand a tier range down somewhere inside.
 */
const roots = (() => {
  const nested = new Set([...registry.mapAssemblies.values()].flatMap(nestedIn));
  return [...registry.mapAssemblies.values()].filter((assembly) => !nested.has(assembly.id) && handsDown(assembly));
})();

/** Each loot source a tier range reaches, by its height and the rank of the tier it rolls up to, lowest first. */
const tiersByHeight = (assembly: MapAssemblyDef) => {
  const template = compileAssembly(registry, assembly, { seed: 1, siteId: 'storey-loot' });
  return [...template.pieces, ...(template.groundLoot ?? [])]
    .map(({ pos, lootDepth }) => ({ y: pos[1], context: withLootDepth(template.lootContext, lootDepth) }))
    .filter(({ context }) => context.lowerTiers === true)
    .map(({ y, context }) => ({ y, rank: LOOT_TIERS.indexOf(context.tier) }))
    .sort((a, b) => a.y - b.y);
};

const climbs = roots.map((assembly) => ({ id: assembly.id, sources: tiersByHeight(assembly) }));

it('ranks every loot source of a building at least as high as any source above it', () => {
  expect(roots.length, 'some building hands its storeys tier ranges').toBeGreaterThan(0);
  const falls = climbs.flatMap(({ id, sources }) =>
    sources.flatMap((source) => {
      const below = sources.filter(({ y }) => y < source.y);
      const lowest = Math.min(...below.map(({ rank }) => rank));
      return source.rank > lowest
        ? [`${id}: ${LOOT_TIERS[source.rank]} at y ${source.y} over ${LOOT_TIERS[lowest]}`]
        : [];
    }),
  );
  expect(falls).toEqual([]);
});

it('lets some building rank its lower storeys above its upper ones, so the order is walked at all', () => {
  const rising = climbs.filter(({ sources }) => new Set(sources.map(({ rank }) => rank)).size > 1);
  expect(rising.length).toBeGreaterThan(0);
});
