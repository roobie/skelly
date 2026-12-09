import { posedHumanoidRegionBoxes } from '@skelly/engine/internal/core/actorRegions.ts';
import { actorPoseInputFor } from '@skelly/engine/pose';
import type { Actor } from '@skelly/engine/sim';
import { makeScale, type Vec3 } from '@skelly/engine/world';
import { type LineBasicMaterial, Scene } from 'three';
import { describe, expect, it } from 'vitest';
import { DebugAimOverlay } from '../src/debug/aimOverlay.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { dayStateAtHour } from './dayPhaseFixture.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { FISTS_MELEE } from './fixtures/unarmed.ts';
import { PLAYER, physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';
import { ActorSystem } from './zombieSystemFixture.ts';

const registry = baseRegistry();
const FIGURES = stackActorFigureFiles(registry);
const SCALE = makeScale(0.5);
const BLOCK_SIZE = SCALE.blockSize;
const FLOOR = (_x: number, y: number) => y === 0;

const standing = (position: Vec3, facing: Vec3) => {
  const system = new ActorSystem({
    player: () => ({
      pos: [100, 1, 100],
      facing: [1, 0, 0],
      movement: 'still',
      lit: false,
      lightSeenFrom: 40,
      eyeHeightMetres: 1.3,
      chestHeightMetres: FIXTURE_CHEST_METRES,
    }),
    isSolid: FLOOR,
    isOpaque: FLOOR,
    dayPhase: () => dayStateAtHour(12),
    blockSize: BLOCK_SIZE,
    physics: physicsFor(SCALE),
    tuning: TEST_SENSE_TUNING,
    actorFigureFiles: FIGURES,
    hurtPlayer: () => undefined,
  });
  const id = system.add(registry.actors.get('shambler')!, position, facing);
  return { system, id, actor: system.store.get(id)! };
};

const posed = (actor: Actor, id: number) =>
  posedHumanoidRegionBoxes(actorPoseInputFor(actor, id, { blockSize: BLOCK_SIZE, actorFigureFiles: FIGURES }));

const expectedVertices = (aim: NonNullable<ReturnType<ActorSystem['aimAt']>>) => {
  const edges = [
    [0, 1],
    [0, 2],
    [0, 4],
    [1, 3],
    [1, 5],
    [2, 3],
    [2, 6],
    [3, 7],
    [4, 5],
    [4, 6],
    [5, 7],
    [6, 7],
  ] as const;
  return aim.boxes.flatMap((box) => {
    const corners = Array.from({ length: 8 }, (_, index) => {
      const local = [
        index & 1 ? box.halfSize[0] : -box.halfSize[0],
        index & 2 ? box.halfSize[1] : -box.halfSize[1],
        index & 4 ? box.halfSize[2] : -box.halfSize[2],
      ];
      return [0, 1, 2].map(
        (axis) =>
          box.center[axis]! * BLOCK_SIZE +
          box.rotation[axis * 3]! * local[0]! +
          box.rotation[axis * 3 + 1]! * local[1]! +
          box.rotation[axis * 3 + 2]! * local[2]!,
      );
    });
    return edges.flatMap(([a, b]) => [...corners[a]!, ...corners[b]!]);
  });
};

describe('debug melee aim overlay', () => {
  it('draws exactly the aimed posed region boxes in range/out-of-range colors and clears on no target', () => {
    const { system, id, actor } = standing([4, 1, 4], [0, 0, -1]);
    const headBox = posed(actor, id).head[0]!;
    const origin: Vec3 = [headBox.center[0], headBox.center[1] + 0.45 / BLOCK_SIZE, headBox.center[2]];
    const aim = system.aimAt(origin, [0, -1, 0], FISTS_MELEE)!;
    expect(aim.region).toBe('head');

    const overlay = new DebugAimOverlay(new Scene(), BLOCK_SIZE);
    overlay.update(aim);
    expect(overlay.aimedBoxes).toEqual(aim.boxes);
    expect((overlay.line.material as LineBasicMaterial).color.getHex()).toBe(0x00_ff_50);
    const expected = expectedVertices(aim);
    const position = overlay.line.geometry.getAttribute('position');
    expect(position.count).toBe(expected.length / 3);
    expected.forEach((value, index) => {
      const vertex = Math.floor(index / 3);
      const coordinates = [position.getX(vertex), position.getY(vertex), position.getZ(vertex)];
      expect(Math.abs(coordinates[index % 3]! - value)).toBeLessThanOrEqual(0.001);
    });

    const { system: distantSystem, id: distantId, actor: distantActor } = standing([6 / BLOCK_SIZE, 1, 0], [1, 0, 0]);
    const distantOrigin: Vec3 = [0, 1 + PLAYER.eye / BLOCK_SIZE, 0];
    const distantHead = posed(distantActor, distantId).head[0]!;
    const distantDirection: Vec3 = [
      distantHead.center[0] - distantOrigin[0],
      distantHead.center[1] - distantOrigin[1],
      distantHead.center[2] - distantOrigin[2],
    ];
    const distantAim = distantSystem.aimAt(distantOrigin, distantDirection, FISTS_MELEE)!;
    expect(distantAim.inReach).toBe(false);
    overlay.update(distantAim);
    expect((overlay.line.material as LineBasicMaterial).color.getHex()).toBe(0xff_b5_00);

    overlay.update(undefined);
    expect(overlay.aimedBoxes).toEqual([]);
    expect(overlay.line.visible).toBe(false);
    expect(overlay.line.geometry.getAttribute('position').count).toBe(0);
    overlay.dispose();
  });
});
