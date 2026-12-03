import type { PerceptionInput } from '@skelly/engine/internal/core/actorSense.ts';
import { seesPlayer, visibleLightTarget } from '@skelly/engine/internal/core/agentPerception.ts';
import { Smoke } from '@skelly/engine/internal/core/smoke.ts';
import { makeScale, type Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { dayStateAtHour } from './dayPhaseFixture.ts';
import { physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';
import { ActorSystem } from './zombieSystemFixture.ts';

const registry = baseRegistry();
const scale = makeScale(0.5);
const definition = { ...registry.actors.get('shambler')!, eyeHeightMetres: 1.5 };
const tuning = [...registry.fireTuning.values()][0]!.smoke;
const source = {
  pos: [0, 1, -8] as Vec3,
  seenFrom: 50,
  heightMetres: 1.5,
  carried: false,
  body: { min: [-1, 1, -9] as Vec3, max: [1, 6, -7] as Vec3 },
};
const fixture = (cells: Vec3[] = []) => {
  const smoke = new Smoke();
  smoke.restoreState(
    {
      noiseSeed: 1,
      transportPhase: 0,
      remainderGameSeconds: 0,
      pending: [],
      entries: cells.map((cell) => ({
        cell,
        density: (tuning.sightDepth * 4) / scale.blockSize,
      })),
    },
    tuning,
  );
  const smokeClear = (origin: Vec3, target: Vec3) =>
    smoke.opticalDepth(origin, target, tuning.grainBlocks, scale.blockSize) < tuning.sightDepth;
  const input: PerceptionInput = {
    def: definition,
    from: [0.5, 1, 0.5],
    facing: [0, 0, -1],
    player: {
      pos: [0.5, 1, -8],
      facing: [0, 0, 1],
      movement: 'still',
      lit: true,
      lightSeenFrom: 50,
      eyeHeightMetres: 1.5,
      lightSources: [{ ...source, pos: [0.5, 1, -8] }],
    },
    dayPhase: 'night',
    sightBlend: 1,
    blockSize: scale.blockSize,
    isSolid: () => false,
    smokeClear,
    tuning: TEST_SENSE_TUNING,
  };
  const light = (isOpaque = (_x: number, _y: number, _z: number) => false) =>
    visibleLightTarget({ ...input, isOpaque }, input.player.lightSources, () => false);
  return { input, light, smokeClear };
};

describe('shared smoke sight', () => {
  it('obscures actor and lamp rays including observer/source endpoints, without inheriting hard-wall endpoint exemptions', () => {
    const clear = fixture();
    expect(seesPlayer(clear.input)).toBe(true);
    expect(clear.light()).toBeDefined();
    for (const cell of [
      [0, 4, 0],
      [0, 4, -4],
      [0, 4, -8],
    ] as Vec3[]) {
      const obscured = fixture([cell]);
      expect(seesPlayer(obscured.input)).toBe(false);
      expect(obscured.light()).toBeUndefined();
    }
    const endpoint = fixture([[0, 4, -8]]);
    const bodyOpaque = (x: number, y: number, z: number) => x >= -1 && x < 1 && y >= 1 && y < 6 && z >= -9 && z < -7;
    expect(clear.light(bodyOpaque)).toBeDefined();
    expect(endpoint.light(bodyOpaque)).toBeUndefined();
    const alternate = fixture([[2, 4, -4]]);
    expect(seesPlayer(alternate.input)).toBe(true);
    expect(alternate.light()).toBeDefined();
  });

  it.each(['active', 'background'] as const)(
    'applies optical sight in %s decisions without removing sound investigation',
    (tier) => {
      const create = (obscured: boolean, audible: boolean) => {
        const f = fixture(obscured ? [[0, 4, -4]] : []);
        const player = {
          ...f.input.player,
          lit: false,
          lightSources: [],
          ...(audible ? { vocalNoise: { id: 1, pos: f.input.player.pos, radiusMetres: 100, expiresAt: 10 } } : {}),
        };
        const system = new ActorSystem({
          activeActorRadiusMetres: tier === 'active' ? 20 : 1,
          actorFigureFiles: stackActorFigureFiles(registry),
          isSolid: (_x, y) => y === 0,
          isOpaque: () => false,
          smokeClear: f.smokeClear,
          blockSize: scale.blockSize,
          physics: physicsFor(scale),
          tuning: TEST_SENSE_TUNING,
          player: () => player,
          dayPhase: () => dayStateAtHour(12),
          hurtPlayer: () => undefined,
        });
        const id = system.add(definition, f.input.from, f.input.facing);
        if (tier === 'active') {
          system.tickActive(0.1, 0.1);
        } else {
          system.tickBackground(0.5, 0.5);
        }
        return system.store.get(id)!;
      };
      const visible = create(false, false);
      expect(visible.tier).toBe(tier);
      expect(visible.agent!.mode).toBe('chase');
      expect(create(true, false).agent!.mode).toBe('idle');
      expect(create(true, true).agent!.mode).toBe('investigate');
    },
  );
});
