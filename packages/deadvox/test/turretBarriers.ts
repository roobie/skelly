// What may stand between a turret's lens and its target: a window, a see-through panel and a shut door.

import type { Registry } from '@skelly/engine/content';
import type { BlockEntities } from '@skelly/engine/internal/core/blockEntities.ts';
import type { Vec3, World } from '@skelly/engine/world';
import { baseRegistry, overlayContent } from './baseRegistry.ts';

const breach = { minimumStrength: 1, durability: 100 };
const slab = (id: string, extra: object) => ({
  id,
  name: id,
  size: [5, 4, 1],
  color: '#777777',
  material: 'steel',
  breach,
  ...extra,
});

export const barrierRegistry = (): Registry => {
  const base = baseRegistry();
  const registry = overlayContent(
    { ...base, furniture: new Map(base.furniture), contentOrigins: new Map(base.contentOrigins) },
    [
      {
        source: 'turret-barriers',
        data: {
          furniture: [
            slab('fixture_panel', { seeThrough: true }),
            slab('fixture_window', {
              window: {
                inside: 'back',
                hinge: 'low',
                thicknessBlocks: 0.1,
                frameWidthBlocks: 0.1,
                sashWidthBlocks: 0.1,
                passageLeewayMetres: 0.02,
                openTurnRadians: -Math.PI / 2,
                handlingSimSeconds: 0.1,
                initialPane: 'intact',
                initialLatched: true,
                minimumForce: 2,
                breakForce: 12,
                forceTaken: 7,
                shards: { item: 'stick', count: 1 },
                impactSound: 'bash_no_damage',
                shatterSound: 'bash_damage',
                glass: { color: '#ddeeff', opacity: 0.2, thicknessBlocks: 0.01 },
                hardwareColor: '#aaaabb',
                hardwareSizeBlocks: 0.1,
                remnantHeightBlocks: 0.1,
              },
            }),
          ],
        },
      },
    ],
  );
  const door = [...base.furniture.values()].find(
    ({ door: leaf, size }) => leaf && !leaf.hatch && size[0] === 2 && size[2] === 1,
  )!;
  registry.furniture.set('fixture_door', { ...door, id: 'fixture_door' });
  return registry;
};

/** Stands one piece facing north with its lowest corner at `pos`. */
export const standPiece =
  (type: string, pos: Vec3) =>
  (_world: World, entities: BlockEntities): void => {
    const { size } = entities.registry.furniture.get(type)!;
    entities.add({ type, pos, size, facing: 'n' });
  };
