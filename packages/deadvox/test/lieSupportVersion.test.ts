import type { FurnitureDef } from '@skelly/engine/content';
import { IDENTITY_POSE } from '@skelly/engine/internal/core/vehiclePose.ts';
import { createSession, IDLE } from '@skelly/engine/session';
import { BlockEntities, makeScale, type Vec3, World, worldSolid } from '@skelly/engine/world';
import { CorpseFigures } from '@skelly/presentation/internal/render/corpseFigures.ts';
import type { ModelLibrary } from '@skelly/presentation/render';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { loadFigureModels } from './figureModels.ts';

const base = baseRegistry();
const source = [...base.furniture.values()].find((row) => row.corpse)!;
const def: FurnitureDef = {
  ...source,
  id: 'fixture_support_corpse',
  corpse: { figure: source.corpse!.figure, worn: [] },
};
const registry = { ...base, furniture: new Map(base.furniture).set(def.id, def) };
const models = { version: 1, ...(await loadFigureModels(registry, def.corpse!.figure, [])) } as unknown as ModelLibrary;
const scale = makeScale(0.5);
const grass = registry.blockIds.get('grass')!;
const stone = registry.blockIds.get('stone')!;
const run = registry.blocks[grass]!.rampLength!;

/**
 * A session wired as play wires it (terrain and block entities solid, builds by occupancy) over grass with a bank
 * one block high where x < 0, whose slope falls along +x for `run` blocks.
 */
const arena = () => {
  const world = new World();
  for (let x = -2 * run; x < 3 * run; x++) {
    for (let z = -run; z < run; z++) {
      for (let y = -1; y <= (x < 0 ? 1 : 0); y++) {
        world.setBlock(x, y, z, grass);
      }
    }
  }
  const entities = new BlockEntities(registry);
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    entities,
    isSolid: worldSolid(world, registry, entities),
    isOpaque: () => false,
    scale,
    seed: 73,
    start: 43_200,
    spawn: [-20, 1, -20],
    ready: () => true,
    controls: {
      active: () => true,
      intent: () => IDLE,
      yaw: () => 0,
      pitch: () => 0,
      walking: () => false,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });
  const ground = { isSolid: session.physicalSolid, slopes: session.restingSlopes, version: session.lieSupportVersion };
  return { world, session, ground };
};

/** Where a drawn corpse lies: its position and turn, which a placement kept after its support went would leave as they were. */
const lieOf = (corpses: CorpseFigures): number[] => {
  const [drawn] = corpses.group.children;
  return [...drawn!.position.toArray(), ...drawn!.quaternion.toArray()];
};

type Arena = ReturnType<typeof arena>;

describe('a corpse held level over a slope by a support that goes away', () => {
  /**
   * The body lies along the slope's fall line, midway down it. A support one block high stands under its far edge and
   * holds it level; without it the body lies along the slope. Each case's support is one real owner's.
   */
  const cases: { owner: string; support: (here: Arena, centre: Vec3) => () => void }[] = [
    {
      owner: 'terrain dug away',
      support: ({ world }, [cx, , cz]) => {
        const cells: Vec3[] = [];
        for (let x = Math.floor(cx) + 1; x <= Math.floor(cx) + 3; x++) {
          for (let z = Math.floor(cz) - 1; z <= Math.floor(cz) + 1; z++) {
            cells.push([x, 1, z]);
          }
        }
        for (const cell of cells) {
          world.setBlock(...cell, stone);
        }
        return () => {
          for (const cell of cells) {
            world.setBlock(...cell, 0);
          }
        };
      },
    },
    {
      owner: 'furniture removed',
      support: ({ session }, [cx, , cz]) => {
        const stack = session.inventory.furnish({
          type: 'sheet_metal_stack',
          pos: [Math.floor(cx) + 1, 1, Math.floor(cz) - 1],
          size: [...registry.furniture.get('sheet_metal_stack')!.size],
          facing: 'n',
        })!;
        return () => session.inventory.entities.remove(stack);
      },
    },
    {
      owner: 'a vehicle driving off',
      support: ({ session }, [cx, , cz]) => {
        // The hatchback's flat roof reaches four blocks west of its origin and two blocks either side, and its top
        // stands three blocks above the origin: sunk into the grass so that it tops the one-block rim.
        const id = session.inventory.registerVehicle({
          blueprint: 'hatchback',
          placementKey: 'lie-support',
          origin: [Math.floor(cx) + 5, -1, Math.floor(cz)],
          facing: 'n',
        });
        return () =>
          session.inventory.vehicles.carry(id, {
            pose: { ...IDENTITY_POSE, translation: [0, 0, 20] },
            moving: true,
          });
      },
    },
  ];

  it.each(cases)('lies as if laid afresh after $owner', ({ support }) => {
    const here = arena();
    const { inventory } = here.session;
    inventory.furnish({ type: def.id, pos: [run / 2 - def.size[0] / 2, 1, 0], size: def.size, facing: 'e' });
    const record = [...inventory.deadBodies.values()][0]!;
    const remove = support(here, record.body.pos);
    const corpses = new CorpseFigures(scale.blockSize, registry, models, { ground: here.ground });
    corpses.sync(inventory);
    const held = lieOf(corpses);

    remove();
    corpses.sync(inventory);
    const afresh = new CorpseFigures(scale.blockSize, registry, models, { ground: here.ground });
    afresh.sync(inventory);
    expect(lieOf(corpses)).toEqual(lieOf(afresh));
    expect(lieOf(corpses)).not.toEqual(held);
    corpses.dispose();
    afresh.dispose();
  });
});
