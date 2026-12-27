import { BlockEntities } from '@skelly/engine/internal/core/blockEntities.ts';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import type { Facing, Vec3 } from '@skelly/engine/world';
import { PowerInstruments } from '@skelly/presentation/internal/render/powerInstruments.ts';
import type { TurretLook } from '@skelly/presentation/internal/render/turretParts.ts';
import { contentLookup } from '@skelly/presentation/ui';
import { Line3, Quaternion, Vector3 } from 'three';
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

const turretAt = (pos: Vec3, facing: Facing = 'n') => ({ type: TURRET, pos, size: [1, 3, 1] as Vec3, facing });
const wiredFacing = (facing: Facing) => ({
  ...device(TURRET, [7, 1, 7], 'plant'),
  entitySpec: turretAt([7, 1, 7], facing),
});
/** As most cases stand it; the other facings stand on the same cell. */
const wired = wiredFacing('n');
/** The same piece in front of the same zombie, that no wiring or cable reaches. */
const loose = turretAt([9, 1, 8]);

/** The same content with so little fuel in the generator's tank that it runs out within a few shots. */
const running = content.furniture.get(generator.entitySpec!.type)!;
const nearlyDry = {
  ...content,
  furniture: new Map(content.furniture).set(running.id, {
    ...running,
    power: { ...running.power!, fuelLitres: 0.005 },
  }),
};

/** The same content with a head that can point almost straight down. */
const shallow = content.furniture.get(TURRET)!;
const steep = {
  ...content,
  furniture: new Map(content.furniture).set(TURRET, {
    ...shallow,
    turret: { ...shallow.turret!, wedge: { ...shallow.turret!.wedge, downDegrees: 85 } },
  }),
};

/** The same content with the gun slung beside the head. */
const GUN_RIGHT = 0.4;
const slung = shallow.power!.instruments as TurretLook;
const lopsided = {
  ...content,
  furniture: new Map(content.furniture).set(TURRET, {
    ...shallow,
    power: {
      ...shallow.power!,
      instruments: { ...slung, lens: { ...slung.lens, position: [GUN_RIGHT, 0, -0.3] as Vec3 } },
    },
    turret: { ...shallow.turret!, trunnionRightBlocks: GUN_RIGHT },
  }),
};

/** The cable cases' plant with a turret facing north at a zombie four cells off. */
const yard = (
  restore?: SaveSnapshot,
  {
    from = content,
    actorReady,
    facing = 'n',
    zombieAt = [7.5, 1, 2.5],
  }: {
    from?: typeof content;
    actorReady?: (x: number, z: number) => boolean;
    facing?: Facing;
    zombieAt?: Vec3;
  } = {},
) => {
  const shots: { uid: number; time: number; from: Vec3; to: Vec3 }[] = [];
  const noises: boolean[] = [];
  const placements = [...devices, wiredFacing(facing)];
  const made = fixture(restore, undefined, placements, {
    content: from,
    ...(actorReady ? { actorReady } : {}),
    furniture: [...placements.map(({ entitySpec }) => entitySpec!), loose],
    opaque: true,
    audio: {
      play: ({ event, emittedAsNoise }) => {
        if (event === TURRET_SOUND) {
          noises.push(emittedAsNoise);
        }
      },
    },
    onTurretShot: (shot) =>
      shots.push({ uid: shot.entityUid, time: made.session.sim.time, from: shot.from, to: shot.to }),
  });
  const { session, piece } = made;
  const zombie = restore
    ? [...session.actorStore.entries()][0]![0]
    : session.actors.add(content.actors.get('shambler')!, zombieAt, [0, 0, 1]);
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
  it('points its drawn head to the piece front at rest, part of the way mid-turn and along its shot, lens on it', () => {
    // Turned to face east, with the zombie ahead and off to one side so that the head has to turn to it.
    const { session, turret, shots, run } = yard(undefined, { from: lopsided, facing: 'e', zombieAt: [12.5, 1, 10.5] });
    const instruments = new PowerInstruments(0.5, []);
    const pivot = new Vector3(...turretSpec.pivot.map((value, axis) => (turret.pos[axis]! + value) * 0.5));
    /** Where the head over this turret's pivot points, as drawn. */
    const head = () => {
      instruments.sync(session.entities, (piece) => session.power!.instruments(piece), session.sim.time);
      instruments.group.updateMatrixWorld(true);
      const [nearest] = instruments.group.children
        .map((group) => group.getObjectByName('turret:pitch')!)
        .sort(
          (a, b) =>
            a.getWorldPosition(new Vector3()).distanceTo(pivot) - b.getWorldPosition(new Vector3()).distanceTo(pivot),
        );
      return new Vector3(0, 0, -1).applyQuaternion(nearest!.getWorldQuaternion(new Quaternion()));
    };
    const front = new Vector3(1, 0, 0);
    expect(head().angleTo(front)).toBeCloseTo(0);

    for (let step = 0; step < 100 && turret.turret?.target === undefined; step++) {
      run(STEP);
    }
    run(STEP);
    const turning = head();
    expect(shots).toEqual([]);

    for (let step = 0; step < 100 && shots.length === 0; step++) {
      run(STEP);
    }
    const [{ from, to }] = shots as [(typeof shots)[number]];
    const shot = new Vector3(...to).sub(new Vector3(...from)).normalize();
    expect(head().angleTo(shot)).toBeCloseTo(0, 1);
    const lens = instruments.group.getObjectByName('lens')!.getWorldPosition(new Vector3());
    const offLine = new Line3(new Vector3(...from), new Vector3(...to))
      .closestPointToPoint(lens, false, new Vector3())
      .distanceTo(lens);
    expect(offLine).toBeCloseTo(0, 3);
    expect(turning.angleTo(front)).toBeGreaterThan(0);
    expect(turning.angleTo(shot)).toBeGreaterThan(0.05);
    expect(turning.angleTo(front) + turning.angleTo(shot)).toBeCloseTo(front.angleTo(shot), 1);
  });

  /** A turret standing by itself, as a view is given it. */
  const standingAlone = () => {
    const entities = new BlockEntities(content);
    const piece = entities.add(turretAt([0, 0, 0]))!;
    const instruments = new PowerInstruments(0.5, []);
    const reading = () => ({ kind: 'turret', powered: true, yaw: 0, pitch: 0, lock: 0 }) as const;
    const sync = (hidden?: ReadonlySet<number>) => instruments.sync(entities, reading, 0, hidden);
    const shown = () => instruments.group.children.filter(({ visible }) => visible).length;
    sync();
    return { entities, piece, instruments, sync, shown };
  };

  it('draws no head on a piece that is drawn elsewhere, as a falling one is', () => {
    const { piece, sync, shown } = standingAlone();
    expect(shown()).toBe(1);
    sync(new Set([piece.uid]));
    expect(shown()).toBe(0);
    sync();
    expect(shown()).toBe(1);
  });

  it('drops the head of a piece that went longer ago than the journal reaches', () => {
    const { entities, piece, instruments, sync } = standingAlone();
    expect(instruments.group.children).toHaveLength(1);
    const drawn = entities.standing;
    entities.remove(piece);
    for (let at = 0; at < 4 && entities.standingChangesSince(drawn); at++) {
      entities.remove(entities.add(turretAt([4, 0, 0]))!);
    }
    expect(entities.standingChangesSince(drawn)).toBeUndefined();
    sync();
    expect(instruments.group.children).toEqual([]);
  });

  it('hurts the zombie while wired and powered, and the unwired one beside it never fires', () => {
    const { run, health, shots, turret } = yard();
    const before = health();
    run(3);
    expect(health()).toBeLessThan(before);
    expect(new Set(shots.map(({ uid }) => uid))).toEqual(new Set([turret.uid]));
  });

  it('hurts a crawler at its foot, on a line through the cells of its own post', () => {
    const { session, health, run } = yard(undefined, { from: steep, zombieAt: [7.5, 1, 6.2] });
    session.actors.injureLegs([...session.actorStore.entries()][0]![0], 1000);
    const before = health();
    run(3);
    expect(health()).toBeLessThan(before);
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
