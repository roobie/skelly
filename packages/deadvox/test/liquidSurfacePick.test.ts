import { pickInteractionTarget } from '@skelly/engine/internal/core/interactionPick.ts';
import {
  type LiquidSurfaceView,
  liquidSurfaceLoss,
  pickLiquidSurface,
} from '@skelly/engine/internal/core/liquidSurfacePick.ts';
import { raycast } from '@skelly/engine/internal/core/raycast.ts';
import { NOT_LOADED } from '@skelly/engine/internal/core/terrainRead.ts';
import { Inventory } from '@skelly/engine/inventory';
import { type Vec3, World, worldOpaque, worldSolid } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { medium, withBlocks } from './liquidSourceBlockFixture.ts';

const built = withBlocks([medium('fixture_pool', { collectsLiquid: 'fixture_brew' }), medium('fixture_wading')]);
if (built.issues.length > 0) {
  throw new Error(JSON.stringify(built.issues));
}
const { registry } = built;
const id = (name: string) => registry.blockIds.get(name)!;

/** A pool a block deep over solid ground, its surface at y = 1, and an eye above its near side. */
const pool = () => {
  const world = new World();
  for (let x = 0; x < 6; x++) {
    world.setBlock(x, -1, 0, id('fixture_ground'));
    world.setBlock(x, 0, 0, id('fixture_pool'));
  }
  const unloaded = new Set<string>();
  const view = (over: Partial<LiquidSurfaceView> = {}): LiquidSurfaceView => ({
    origin: [0.5, 2.5, 0.5],
    maxDistance: 5,
    blocks: registry.blocks,
    blockAt: (x, y, z) => (unloaded.has(`${x},${y},${z}`) ? NOT_LOADED : world.getBlock(x, y, z)),
    obstructionAlong: (origin, direction, maxDistance) =>
      raycast(origin, direction, maxDistance, (x, y, z) => world.getBlock(x, y, z) === id('fixture_ground'))?.distance,
    ...over,
  });
  return { world, unloaded, view };
};
/** Down and along, meeting the surface in cell x = 2. */
const AIM: Vec3 = [2, -1.5, 0];
const pinned = () => {
  const fixture = pool();
  return { ...fixture, surface: pickLiquidSurface(AIM, fixture.view())! };
};

describe('picking a liquid surface to fill from', () => {
  it('takes the top of the pool while the ordinary pick still reaches the ground behind it', () => {
    const { world, view } = pool();
    const surface = pickLiquidSurface(AIM, view());
    expect(surface).toMatchObject({ cell: [2, 0, 0], block: 'fixture_pool', liquid: 'fixture_brew' });
    expect(surface!.point[1]).toBe(1);
    const inventory = new Inventory(baseRegistry());
    const target = pickInteractionTarget({
      inventory,
      entities: inventory.entities,
      origin: view().origin,
      direction: AIM,
      maxDistance: 5,
      blockSize: 0.5,
      worldSeed: 1,
      isSolid: worldSolid(world, registry, inventory.entities),
      isOpaque: worldOpaque(world, registry, inventory.entities),
      hasModel: () => false,
    });
    expect(target).toMatchObject({ kind: 'cell', cell: [3, -1, 0] });
  });

  it.each([
    ['a block over its top', (world: World) => world.setBlock(2, 1, 0, id('fixture_ground'))],
    ['another medium lying on it', (world: World) => world.setBlock(2, 1, 0, id('fixture_wading'))],
    ['another medium crossed on the way', (world: World) => world.setBlock(1, 1, 0, id('fixture_wading'))],
    ['ground in the way', (world: World) => world.setBlock(1, 1, 0, id('fixture_ground'))],
    ['a medium that declares nothing', (world: World) => world.setBlock(2, 0, 0, id('fixture_wading'))],
  ])('offers nothing for %s', (_, change) => {
    const { world, view } = pool();
    change(world);
    expect(pickLiquidSurface(AIM, view())).toBeUndefined();
  });

  it('offers nothing to an eye level with the surface', () => {
    const { view } = pool();
    expect(pickLiquidSurface([0, -1, 0], view({ origin: [0.5, 1, 0.5] }))).toBeUndefined();
  });

  it.each([
    ['well above', 2.5, AIM],
    ['barely above', 1.001, [0, -1, 0] as Vec3],
    ['level with', 1, [0, -1, 0] as Vec3],
  ])('never offers a surface the same eye, %s it, has already lost', (_, height, aim) => {
    const { view } = pool();
    const eye = view({ origin: [0.5, height, 0.5] });
    const surface = pickLiquidSurface(aim, eye);
    expect(surface && liquidSurfaceLoss(surface, eye)).toBeUndefined();
  });

  it('offers nothing when something the caller supplies stands at the contact or before it', () => {
    const { view } = pool();
    const { point } = pickLiquidSurface(AIM, view())!;
    const distance = Math.hypot(...point.map((value, axis) => value - view().origin[axis]!));
    const withObstacle = (at: number) => pickLiquidSurface(AIM, view({ obstructionAlong: () => at }));
    expect(withObstacle(distance)).toBeUndefined();
    expect(withObstacle(distance / 2)).toBeUndefined();
    expect(withObstacle(distance + 0.1)).toBeDefined();
  });

  it('offers nothing past unknown terrain, to an eye inside the pool, or out of reach', () => {
    const { unloaded, view } = pool();
    expect(pickLiquidSurface(AIM, view({ origin: [0.5, 0.5, 0.5] }))).toBeUndefined();
    expect(pickLiquidSurface(AIM, view({ maxDistance: 1 }))).toBeUndefined();
    unloaded.add('1,1,0');
    expect(pickLiquidSurface(AIM, view())).toBeUndefined();
  });
});

describe('revalidating a pinned liquid surface', () => {
  it('keeps a contact on the edge between two cells, from the eye that picked it and from another', () => {
    const { view } = pool();
    // Meets the surface at x = 2 exactly, where cells 1 and 2 touch.
    const surface = pickLiquidSurface([1.5, -1.5, 0], view())!;
    expect(surface).toBeDefined();
    for (const origin of [
      [0.5, 2.5, 0.5],
      [3.5, 2.5, 0.5],
      [2, 3, 0.5],
    ] as Vec3[]) {
      expect(liquidSurfaceLoss(surface, view({ origin })), `${origin}`).toBeUndefined();
    }
  });

  it.each([
    ['gone', 'the cell is drained', (world: World) => world.setBlock(2, 0, 0, 0)],
    ['gone', 'the cell turns to another medium', (world: World) => world.setBlock(2, 0, 0, id('fixture_wading'))],
    ['gone', 'its top is covered', (world: World) => world.setBlock(2, 1, 0, id('fixture_ground'))],
    ['hidden', 'ground rises in the way', (world: World) => world.setBlock(1, 1, 0, id('fixture_ground'))],
  ] as const)('reports %s once %s, and never slides to the next cell', (loss, _, change) => {
    const { world, view, surface } = pinned();
    change(world);
    expect(liquidSurfaceLoss(surface, view())).toBe(loss);
  });

  it('asks the current eye for reach, for a view from above and for loaded terrain', () => {
    const { unloaded, view, surface } = pinned();
    expect(liquidSurfaceLoss(surface, view({ origin: [20, 2.5, 0.5] }))).toBe('out-of-reach');
    expect(liquidSurfaceLoss(surface, view({ origin: [0.5, 0.5, 0.5] }))).toBe('hidden');
    unloaded.add('2,0,0');
    expect(liquidSurfaceLoss(surface, view())).toBe('not-loaded');
  });
});
