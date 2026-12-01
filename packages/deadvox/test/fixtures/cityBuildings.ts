import type { Registry } from '@skelly/engine/content';
import type { CityGrid, CityPlan } from '@skelly/engine/internal/core/cityPlan.ts';
import { admittedCandidates, lootSpawnPoint } from '@skelly/engine/internal/core/loot.ts';
import { bindReach, type ReachPlayer } from '@skelly/engine/internal/core/reach.ts';
import type { MapAssemblyDef } from '@skelly/engine/internal/core/schema.ts';
import { lootSourcesOf } from '@skelly/engine/internal/core/site.ts';
import { templateReachableStandingPositions } from '@skelly/engine/internal/core/templateSpatial.ts';
import { type CompiledTemplate, compileAssembly, kitSlotChoices } from '@skelly/engine/internal/core/templates.ts';
import { Inventory } from '@skelly/engine/inventory';
import { Rng } from '@skelly/engine/math';

export const cityBuildingDraws = (plan: CityPlan, grid: CityGrid, seed: number) => {
  const ordinals = new Map<string, number>();
  return plan.placements.map((placement) => {
    const i = Math.floor(placement.origin[0] / (grid.street + grid.blockX));
    const j = Math.floor(placement.origin[2] / (grid.street + grid.blockZ));
    const row = placement.turn === 0 ? 0 : 1;
    const key = `${i},${j},${row}`;
    const k = ordinals.get(key) ?? 0;
    ordinals.set(key, k + 1);
    return {
      id: placement.template.id,
      draw: Rng.stream(seed, `city:${i},${j}/row:${row}/building:${k}/type`).next(),
      remaining: (i + 1) * (grid.street + grid.blockX) - grid.pad - placement.origin[0],
    };
  });
};

const tableItems = (registry: Registry, root: string): string[] => {
  const pending = [root];
  const seen = new Set<string>();
  const items: string[] = [];
  while (pending.length > 0) {
    const table = pending.pop()!;
    if (seen.has(table)) {
      continue;
    }
    seen.add(table);
    for (const entry of registry.loot.get(table)!.entries) {
      if (entry.table) {
        pending.push(entry.table);
      }
      if (entry.item) {
        items.push(entry.item);
      }
    }
  }
  return items;
};

export const buildingLootEvidence = (registry: Registry, template: CompiledTemplate) => {
  const reachable = templateReachableStandingPositions(registry, template);
  const inventory = new Inventory(registry);
  const entities = template.pieces.map((piece) => ({
    piece,
    entity: inventory.entities.add({ type: piece.furniture, pos: piece.pos, size: piece.size, facing: piece.facing }),
  }));
  let position = reachable[0] ?? [0, 0, 0];
  const player: ReachPlayer = {
    inventory,
    get position() {
      return position;
    },
    blockSize: 0.5,
    clock: { ratio: 1, start: 0 },
    obstacles: {
      version: 0,
      isSolid: (x, y, z) => {
        const block = template.blocks[x + template.size[0] * (z + template.size[2] * y)];
        return block === undefined || registry.blocks[block]!.solid;
      },
    },
  };
  bindReach(player);
  const sources = lootSourcesOf(registry, 'building_contract', { template, origin: [0, 0, 0], turn: 0 });
  return {
    standing: reachable.length,
    sources: sources.map((source) => {
      const piece = template.pieces.find(({ pos }) => pos.join(',') === source.anchor.join(','))!;
      const [, feet] = piece.pos;
      const entity = entities.find(({ piece: candidate }) => candidate === piece)!.entity!;
      const accessible = reachable.some((candidate) => {
        position = candidate;
        return inventory.canReachEntity(entity);
      });
      const point = lootSpawnPoint(source);
      const candidates = point.supply.kind === 'table' ? tableItems(registry, point.supply.table) : [];
      const items = admittedCandidates(
        registry,
        point,
        candidates.map((type) => ({ type, weight: 1 })),
      ).map(({ type }) => type);
      return {
        label: `${template.id}: ${piece.furniture}`,
        stocked: point.supply.kind === 'fixed',
        rolled: point.supply.kind === 'table',
        onStorey: template.access?.storeys.some(({ floor }) => floor === feet) ?? false,
        accessible,
        items,
      };
    }),
  };
};

export const buildingVariants = (registry: Registry, assembly: MapAssemblyDef): CompiledTemplate[] => {
  const alternatives = Math.max(1, ...assembly.slots.map((slot) => kitSlotChoices(registry, slot).length));
  return Array.from({ length: alternatives }, (_, variant) =>
    compileAssembly(
      registry,
      {
        ...assembly,
        slots: assembly.slots.map(({ pool: _pool, ...slot }) => {
          const choices = kitSlotChoices(registry, { ...slot, pool: _pool });
          return { ...slot, choices: [choices[variant % choices.length]!] };
        }),
      },
      { seed: 1, siteId: 'building_contract' },
    ),
  );
};
