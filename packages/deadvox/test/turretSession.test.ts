import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import type { Vec3 } from '@skelly/engine/world';
import { contentLookup } from '@skelly/presentation/ui';
import { describe, expect, it } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { overlayContent } from './baseRegistry.ts';
import { breaker, device, devices, fixture, generator, registry } from './powerCableFixture.ts';
import { encodeFixture, formatVersion } from './snapshotTestSupport.ts';
import { TURRET, TURRET_SOUND, turretSpec, withTurret } from './turretFixture.ts';

const STEP = 1 / 20;

interface RawActor {
  readonly id: string;
  readonly speed: object;
}

const rawShambler = baseContentSources()
  .flatMap(({ data }) => (data as { actors?: RawActor[] }).actors ?? [])
  .findLast(({ id }) => id === 'shambler')!;
// A zombie that all but stays where it is put, so that only the turret changes between two readings. A speed must be
// more than none, and at this one it takes years to cross a cell.
const STILL = 1e-9;
const content = overlayContent({ ...withTurret(registry), actors: new Map(registry.actors) }, [
  {
    source: 'still-zombie',
    data: {
      actors: [
        {
          ...rawShambler,
          speed: {
            ...rawShambler.speed,
            wanderMetresPerSimSecond: STILL,
            chaseMetresPerSimSecond: STILL,
            crawlMetresPerSimSecond: STILL,
          },
        },
      ],
    },
  },
]);

const turretAt = (pos: Vec3) => ({ type: TURRET, pos, size: [1, 3, 1] as Vec3, facing: 'n' as const });
const wired = { ...device(TURRET, [7, 1, 7], 'plant'), entitySpec: turretAt([7, 1, 7]) };
/** The same piece in front of the same zombie, that no wiring or cable reaches. */
const loose = turretAt([9, 1, 8]);
const placements = [...devices, wired];

/** The same content with so little fuel in the generator's tank that it runs out within a few shots. */
const running = content.furniture.get(generator.entitySpec!.type)!;
const nearlyDry = {
  ...content,
  furniture: new Map(content.furniture).set(running.id, {
    ...running,
    power: { ...running.power!, fuelLitres: 0.005 },
  }),
};

/** The cable cases' plant with a turret facing north at a zombie four cells off. */
const yard = (
  restore?: SaveSnapshot,
  { from = content, actorReady }: { from?: typeof content; actorReady?: (x: number, z: number) => boolean } = {},
) => {
  const shots: { uid: number; time: number }[] = [];
  const noises: boolean[] = [];
  const made = fixture(restore, undefined, placements, {
    content: from,
    ...(actorReady ? { actorReady } : {}),
    furniture: [...placements.map(({ entitySpec }) => entitySpec!), loose],
    wallsOpaque: true,
    audio: {
      play: ({ event, emittedAsNoise }) => {
        if (event === TURRET_SOUND) {
          noises.push(emittedAsNoise);
        }
      },
    },
    onTurretShot: ({ entityUid }) => shots.push({ uid: entityUid, time: made.session.sim.time }),
  });
  const { session, piece } = made;
  const zombie = restore
    ? [...session.actorStore.entries()][0]![0]
    : session.actors.add(content.actors.get('shambler')!, [7.5, 1, 2.5], [0, 0, 1]);
  const turret = piece(wired);
  const health = () => Object.values(session.actorStore.get(zombie)?.regions ?? {}).reduce((sum, v) => sum + v, 0);
  const run = (seconds: number) => {
    for (let at = 0; at < Math.round(seconds / STEP); at++) {
      session.sim.scheduler.advance(STEP);
    }
  };
  /** Runs until the head has begun to lock; returns how long it has, and the shots so far. */
  const lock = () => {
    for (let step = 0; step < 100 && !((turret.turret?.lock ?? 0) > 0); step++) {
      run(STEP);
    }
    return { held: turret.turret?.lock ?? 0, fired: shots.length };
  };
  /** Switches a placed device off; returns the refusal, if any. */
  const off = (placed: Parameters<typeof piece>[0]) => session.powerControl(piece(placed).uid, false);
  const standing = () => session.actorStore.get(zombie)?.incapacitated === false;
  return { ...made, turret, shots, noises, health, standing, run, lock, off };
};

describe('a turret in play', () => {
  it('hurts the zombie while wired and powered, and the unwired one beside it never fires', () => {
    const { run, health, shots, turret } = yard();
    const before = health();
    run(3);
    expect(health()).toBeLessThan(before);
    expect(new Set(shots.map(({ uid }) => uid))).toEqual(new Set([turret.uid]));
  });

  it('gives every shot as a noise that actors hear', () => {
    const { run, shots, noises } = yard();
    run(3);
    expect(shots.length).toBeGreaterThan(1);
    expect(noises).toEqual(shots.map(() => true));
  });

  it.each([
    ['its own switch', wired],
    ['the generator', generator],
  ])('never fires when %s is off before it looks', (_, placed) => {
    const { run, off, shots } = yard();
    expect(off(placed)).toBeUndefined();
    run(3);
    expect(shots).toEqual([]);
  });

  it('stops firing once the generator has run dry', () => {
    const { run, shots, standing } = yard(undefined, { from: nearlyDry });
    run(5);
    const beforeDry = shots.length;
    expect(beforeDry).toBeGreaterThan(0);
    run(4);
    expect(shots.length).toBe(beforeDry);
    // Otherwise the shooting would have stopped for want of a target.
    expect(standing()).toBe(true);
  });

  it.each([
    ['the turret', (_x: number, z: number) => z < 7],
    ['the zombie', (_x: number, z: number) => z > 3],
  ])('does not fire while the ground under %s is not ready', (_, actorReady) => {
    const { run, health, shots, turret } = yard(undefined, { actorReady });
    const before = health();
    run(3);
    expect(shots).toEqual([]);
    expect(turret.turret).toBeUndefined();
    expect(health()).toBe(before);
  });

  it('gives no shot when the breaker opens during the lock', () => {
    const { run, lock, off, shots } = yard();
    const { held, fired } = lock();
    expect(held).toBeGreaterThan(0);
    expect(fired).toBe(0);
    expect(off(breaker)).toBeUndefined();
    run(3);
    expect(shots).toEqual([]);
  });

  it('gives no shot when something closes the view during the lock', () => {
    const { run, lock, wall, shots } = yard();
    const { held, fired } = lock();
    expect(held).toBeGreaterThan(0);
    expect(fired).toBe(0);
    for (let x = 4; x < 12; x++) {
      for (let y = 1; y < 6; y++) {
        wall([x, y, 4], true);
      }
    }
    run(3);
    expect(shots).toEqual([]);
  });

  it('fires the same next shot after a save in the middle of a lock and a reload', async () => {
    const first = yard();
    expect(first.lock().held).toBeGreaterThan(0);
    first.run(STEP * 4);
    expect(first.shots).toEqual([]);
    const bytes = await encodeFixture(first.snapshot());
    const { snapshot } = await decodeSave(bytes, {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(content, ...query),
    });
    const second = yard(snapshot);
    expect(second.turret.turret).toEqual(first.turret.turret);
    first.run(turretSpec.lockSimSeconds);
    second.run(turretSpec.lockSimSeconds);
    expect(first.shots.length).toBeGreaterThan(0);
    expect(second.shots.map(({ time }) => time)).toEqual(first.shots.map(({ time }) => time));
    expect(second.health()).toBe(first.health());
  });

  it('forgets its target when it is picked up', () => {
    const { session, lock, turret } = yard();
    expect(lock().held).toBeGreaterThan(0);
    expect(session.liftFurniture(turret.uid)).toBeUndefined();
    expect(turret.turret).toBeUndefined();
  });
});
