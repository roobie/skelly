import { actorFigureKey } from '@skelly/engine/content';
import { pickInteractionTarget } from '@skelly/engine/internal/core/interactionPick.ts';
import { type Body, stepBody } from '@skelly/engine/internal/core/physics.ts';
import { makeScale } from '@skelly/engine/internal/core/scale.ts';
import { actorBodyDimensions } from '@skelly/engine/internal/core/spawnClearance.ts';
import { Inventory } from '@skelly/engine/inventory';
import {
  bodySkeleton,
  boneTransforms,
  boneVoxelCentres,
  canonicalPronePose,
  mulMV,
  proneSearchBody,
  proneTorsoIndices,
  voxelBounds,
} from '@skelly/engine/pose';
import type { Vec3 } from '@skelly/engine/world';
import { RagdollWorld } from '@skelly/presentation/internal/render/ragdoll.ts';
import { expect, it } from 'vitest';
import { ragdollConfig } from '../src/product/ragdoll.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { physicsFor, WORLD_GRAVITY } from './playerFixture.ts';

const registry = baseRegistry();
const type = registry.actors.get('brute_shambler')!;
const figure = stackActorFigureFiles(registry).get(actorFigureKey(type.id, type.figureSeeds![0]!))!.body;
it('canonical reload contains every torso voxel without an authored drift margin', () => {
  const transforms = boneTransforms(bodySkeleton(figure), canonicalPronePose(figure));
  const proxy = proneSearchBody(figure, [0, 0, 0], 1, 0);
  const low = [-proxy.halfWidth, proxy.pos[1], -proxy.halfWidth];
  const high = [proxy.halfWidth, proxy.pos[1] + proxy.height, proxy.halfWidth];
  for (const index of proneTorsoIndices(figure)) {
    const transform = transforms.get(figure.bones[index]!.id)!;
    for (const corner of voxelBounds(boneVoxelCentres(figure, [index]), figure.voxelSize).corners) {
      const point = mulMV(transform.r, corner).map((value, axis) => (value + transform.t[axis]!) * figure.scale);
      for (let axis = 0; axis < 3; axis++) {
        expect(point[axis]!).toBeGreaterThanOrEqual(low[axis]! - 1e-8);
        expect(point[axis]!).toBeLessThanOrEqual(high[axis]! + 1e-8);
      }
    }
  }
});
const terrain = [
  { name: 'stairs', solid: (x: number, y: number, _z: number) => y < Math.max(0, Math.floor(x) + 1) },
  { name: 'slope', solid: (x: number, y: number, _z: number) => y < Math.max(0, Math.floor(x / 2) + 1) },
  { name: 'table edge', solid: (x: number, y: number, z: number) => y < 0 || (x === 0 && z === 0 && y === 2) },
];
it.each(terrain)(
  '$name keeps every torso voxel face searchable while the engine lowers its anchor',
  async ({ solid }) => {
    const world = new RagdollWorld(WORLD_GRAVITY, ragdollConfig);
    const position: Vec3 = [0.8, 4, 0.5];
    const body: Body = { pos: [...position], vel: [0, 0, 0], onGround: false, ...actorBodyDimensions(type, 1) };
    const indices = proneTorsoIndices(figure);
    const corners = new Map(
      indices.map((index) => [index, voxelBounds(boneVoxelCentres(figure, [index]), figure.voxelSize).corners]),
    );
    const bounds = () => {
      const proxy = proneSearchBody(figure, body.pos, 1, 0);
      const [x, y, z] = proxy.pos;
      return {
        proxy,
        low: [x - proxy.halfWidth, y, z - proxy.halfWidth] as Vec3,
        high: [x + proxy.halfWidth, y + proxy.height, z + proxy.halfWidth] as Vec3,
      };
    };
    const initialBounds = bounds();
    try {
      const corpse = world.spawn({
        body: figure,
        model: figure.model,
        pose: { root: [0, 0, 0], rotations: {} },
        position,
        yaw: 0,
        direction: -1,
        seed: 1,
        ground: { blockSize: 1, isSolid: solid },
        reach: 0,
        scale: figure.scale,
        launch: [1, 1, 1],
        motion: { launchSpeed: 100 },
        search: { low: initialBounds.low, high: initialBounds.high, indices },
      });
      await world.ready;
      expect(corpse.parts.length).toBeGreaterThan(0);
      let outer: Vec3 | undefined;
      for (let step = 0; step < ragdollConfig.stepBudget; step++) {
        stepBody(body, ragdollConfig.timestepRealSeconds, solid, physicsFor(makeScale(1)));
        const box = bounds();
        world.setSearch(corpse, box.low, box.high, body.pos);
        world.advance(ragdollConfig.timestepRealSeconds);
        const points = [...corners].flatMap(([index, localCorners]) => {
          const transform = corpse.transforms.get(index)!;
          return localCorners.map((point) => {
            const p = mulMV(transform.r, point.map((value) => value * figure.scale) as Vec3);
            return p.map((value, axis) => value + transform.t[axis]!) as Vec3;
          });
        });
        expect(points.length).toBeGreaterThan(0);
        for (const point of points) {
          for (let axis = 0; axis < 3; axis++) {
            expect(point[axis]!).toBeGreaterThanOrEqual(box.low[axis]! - 1e-8);
            expect(point[axis]!).toBeLessThanOrEqual(box.high[axis]! + 1e-8);
          }
        }
        outer = points.reduce((furthest, point) =>
          Math.hypot(point[0] - body.pos[0], point[2] - body.pos[2]) >
          Math.hypot(furthest[0] - body.pos[0], furthest[2] - body.pos[2])
            ? point
            : furthest,
        );
      }
      expect(body.pos[1]).toBeLessThan(position[1]);
      const inventory = new Inventory(registry);
      const target = pickInteractionTarget({
        inventory,
        entities: inventory.entities,
        origin: [outer![0], outer![1] + 1, outer![2]],
        direction: [0, -1, 0],
        maxDistance: 4,
        blockSize: 1,
        worldSeed: 1,
        isSolid: solid,
        isOpaque: solid,
        hasModel: () => false,
        deadBodies: [{ id: 1, anchor: body.pos, body: bounds().proxy }],
      });
      expect(target).toMatchObject({ kind: 'deadBody', id: 1 });
      expect(corpse.search!.position).toEqual(body.pos);
    } finally {
      world.dispose();
    }
  },
);
