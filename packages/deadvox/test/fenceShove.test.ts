import { type FurnitureMover, shoveFurniture } from '@skelly/engine/internal/core/furnitureMove.ts';
import { resolveBodyStrike } from '@skelly/engine/internal/core/meleeStrike.ts';
import { Inventory } from '@skelly/engine/inventory';
import type { Vec3 } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { buildFixtureRegistry } from './economyFixtures.ts';

const { registry } = buildFixtureRegistry(baseContentSources());

/** The hardest single blow a shipped actor lands on a piece in its way. */
const strongest = Math.max(
  0,
  ...[...registry.actors.values()].flatMap(({ bashStrike, attributes }) =>
    bashStrike === undefined ? [] : [resolveBodyStrike(registry, bashStrike, { attributes }).impulse],
  ),
);

/** Whether one blow moves a free piece of the type, standing on open floor, from where it stands. */
const shoved = (type: string, strength: number): boolean => {
  const inventory = new Inventory(registry);
  const { size } = registry.furniture.get(type)!;
  const entity = inventory.furnish({ type, pos: [4, 1, 0], size, facing: 'n' })!;
  const striker = { pos: [5, 1, 3] as Vec3 };
  const mover: FurnitureMover = {
    inventory,
    player: { ...striker, vel: [0, 0, 0], halfWidth: 0.4, height: 3.6, onGround: true },
    blockSize: 0.5,
    others: [],
    stamina: 100,
    terrainSolid: (_x, y) => y === 0,
  };
  return shoveFurniture(mover, entity, { strength, kind: 'blunt' }, striker);
};

it('keeps every movable piece of a shipped fence in its run under the hardest shipped actor blow', () => {
  const movable = [...registry.furniture.values()].filter(
    ({ fence, door, massKg }) => fence && !door && massKg !== undefined,
  );
  expect(movable.length).toBeGreaterThan(0);
  expect(strongest).toBeGreaterThan(0);

  for (const { id } of movable) {
    // The yard lets the piece move, so a blow that leaves it standing was too weak for it.
    expect(shoved(id, Number.MAX_SAFE_INTEGER), id).toBe(true);
    expect(shoved(id, strongest), id).toBe(false);
  }
});
