import { claimed } from '@skelly/engine/internal/core/capabilities.ts';
import { cityGridOf } from '@skelly/engine/internal/core/cityPlan.ts';
import { reachTuning } from '@skelly/engine/internal/core/reach.ts';
import { ScenarioRouteSpace } from '@skelly/engine/internal/core/scenarioRoute.ts';
import { TEMPLATE_BLOCK_SIZE } from '@skelly/engine/internal/core/settlementSpawns.ts';
import { CitySite, makeScale, type Vec3 } from '@skelly/engine/world';
import { expect, it, vi } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';

const registry = baseRegistry();
const { city } = [...registry.scenarios.values()].find((row) => row.kind === 'assembledCity')!;
const corpse = [...registry.furniture.values()].find((def) => def.corpse)!;
const bounds = { x0: 0, x1: 8, z0: 0, z1: 8 };
const at: Vec3 = [4, 1, 4];

// An empty city whose one furniture spawn is an authored corpse: play seeds a dead body there and places no piece.
const siteWithCorpse = () => {
  const site = new CitySite(1, registry, makeScale(TEMPLATE_BLOCK_SIZE), {
    grid: { ...cityGridOf(registry, city), flatSurroundings: true, paving: [] },
    bounds,
    core: bounds,
    floor: 0,
    placements: [],
    underground: [],
    structures: [],
    service: undefined,
    serviceBlock: undefined,
    candidates: [],
    spawn: [0, 1, 0],
    portal: undefined,
    composition: undefined,
  });
  vi.spyOn(site, 'furnitureIn').mockImplementation((cx, cz) =>
    cx === 0 && cz === 0
      ? [{ spec: { type: corpse.id, pos: [...at], size: corpse.size, facing: 'n' }, loot: [], fixedCount: 0 }]
      : [],
  );
  return site;
};

it('reaches a source held by an authored corpse at the body it seeds, though no piece stands there', () => {
  const space = new ScenarioRouteSpace(siteWithCorpse());
  expect(space.holderReach([at[0] - 2, at[1], at[2]], at)).toBe(true);
  // The column is loaded by now, so an absent piece is the corpse's doing, not an unread chunk.
  expect(space.entities.at(...at)).toBeUndefined();
  // The searched box is the figure's reach grown by how far the body may drift; a human figure's drawn radius stays under 2 m.
  const { driftMetres } = claimed(registry.inventory, 'player')!.deadBodies;
  const beyond = Math.ceil((reachTuning(registry).reachMetres + driftMetres + 2) / TEMPLATE_BLOCK_SIZE) + 1;
  expect(space.holderReach([at[0] - beyond, at[1], at[2]], at)).toBe(false);
  expect(space.holderReach([at[0] - 2, at[1], at[2]], [at[0] + 2, at[1], at[2]])).toBeUndefined();
});
