import { rayBoxEntry } from '@skelly/engine/internal/core/actorRegions.ts';
import type { SightLine } from '@skelly/engine/internal/core/actorSystem.ts';
import { BlockEntities } from '@skelly/engine/internal/core/blockEntities.ts';
import { bodyCentre } from '@skelly/engine/internal/core/explosive.ts';
import { rotatedPoint, rotatedSize, rotationOf, type Tip } from '@skelly/engine/internal/core/orientation.ts';
import type { Body } from '@skelly/engine/internal/core/physics.ts';
import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import { type TurretContacts, Turrets } from '@skelly/engine/internal/core/turret.ts';
import type { Facing, Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { TURRET, turretSpec, WALL_TURRET, withTurret } from './turretFixture.ts';

const BLOCK = 0.5;
const DT = 1 / 20;
const UNEVEN_TURRET = 'fixture_uneven_turret';
/** No whole number of steps. */
const UNEVEN_INTERVAL = simSeconds(0.83);

const registry = withTurret(baseRegistry());
const even = registry.furniture.get(TURRET)!;
registry.furniture.set(UNEVEN_TURRET, {
  ...even,
  id: UNEVEN_TURRET,
  turret: { ...even.turret!, intervalSimSeconds: UNEVEN_INTERVAL },
});

const SIDE_TURRET = 'fixture_side_turret';
/** Far enough out that the gun's line and a line from the turn centre pass well apart. */
const OFFSET = 2;
registry.furniture.set(SIDE_TURRET, {
  ...even,
  id: SIDE_TURRET,
  size: [5, 3, 5],
  turret: { ...even.turret!, pivot: [2.5, 2.5, 2.5], trunnionRightBlocks: OFFSET },
});

const bodyAt = (pos: Vec3): Body => ({ pos, vel: [0, 0, 0], halfWidth: 0.6, height: 3.4, onGround: true });

interface Placing {
  readonly type?: string;
  readonly facing?: Facing;
  readonly tip?: Tip;
}

/** Feet `ahead` and `right` blocks from the middle of the cell of a turret that faces north, on its floor. */
const feet = (ahead: number, right = 0): Vec3 => [0.5 + right, 0, 0.5 - ahead];

/** Turrets and enemies with no world between them; an enemy is hidden or down only when a case says so. */
const range = ({ type = TURRET, facing = 'n', tip }: Placing = {}, origins: Vec3[] = [[0, 0, 0]]) => {
  let entities = new BlockEntities(registry);
  const def = registry.furniture.get(type)!;
  const rotation = rotationOf({ facing, tip });
  const size = rotatedSize(def.size, rotation);
  const pieces = origins.map((pos) => entities.add({ type, pos, size, facing, ...(tip ? { tip } : {}) })!);
  const pivot = rotatedPoint(def.turret!.pivot, def.size, rotation).map((value, axis) => value + origins[0]![axis]!);
  let turrets = new Turrets(entities);
  const enemies = new Map<number, Body>();
  const hidden = new Set<number>();
  const shot: { id: number; time: number }[] = [];
  const origin: { sight: Vec3[]; fire: Vec3[] } = { sight: [], fire: [] };
  /** What each shot was given to fly. */
  const flown: Omit<SightLine, 'origin'>[] = [];
  const player = bodyAt([100, 0, 100]);
  /** What a case changes while it runs: where an enemy shows, what a shot meets and what a shot does. */
  const world = {
    powered: true,
    ready: true,
    point: (id: number): Vec3 => bodyCentre(enemies.get(id)!),
    struck: undefined as number | undefined,
    onFire: (_id: number): void => undefined,
    /** The line a look walks, where a case sets one; else the line to the point shown. */
    line: undefined as SightLine | undefined,
    /** Boxes in the air that hide whatever a line reaches through them. */
    blocks: [] as { centre: Vec3; half: number }[],
  };
  let time = 0;
  let aimedAt = 0;
  const contacts: TurretContacts = {
    get nowSimSeconds() {
      return time;
    },
    blockSize: BLOCK,
    player,
    ready: () => world.ready,
    powered: () => world.powered,
    enemies: () => enemies,
    enemy: (id) => enemies.get(id),
    sight: (viewpoint, id, { admits }) => {
      const from = enemies.has(id) ? viewpoint(world.point(id)) : undefined;
      if (from) {
        origin.sight.push(from);
      }
      if (!from || hidden.has(id) || !admits!(world.point(id))) {
        return;
      }
      const to = world.point(id).map((value, axis) => value - from[axis]!) as Vec3;
      const distance = Math.hypot(...to);
      const direction = to.map((value) => value / distance) as Vec3;
      const blocked = world.blocks.some(({ centre, half }) => {
        const entry = rayBoxEntry(from.map((value, axis) => value - centre[axis]!) as Vec3, direction, [
          half,
          half,
          half,
        ]);
        return entry !== undefined && entry <= distance;
      });
      if (blocked) {
        return;
      }
      aimedAt = id;
      return world.line ?? { origin: from, direction, distance };
    },
    fire: ({ from, direction, rangeBlocks }) => {
      origin.fire.push(from);
      flown.push({ direction, distance: rangeBlocks });
      shot.push({ id: aimedAt, time });
      world.onFire(aimedAt);
      return world.struck;
    },
  };
  return {
    pieces,
    pivot,
    /** A save and a load of the pieces; `pieces` then holds the loaded ones. */
    reload: () => {
      entities = BlockEntities.restoreState(registry, structuredClone(entities.snapshotState()));
      pieces.splice(0, pieces.length, ...entities.turretPieces().sort((a, b) => a.uid - b.uid));
      turrets = new Turrets(entities);
    },
    enemies,
    hidden,
    shot,
    whines: () => turrets.whines(),
    origin,
    player,
    world,
    flown,
    add: (id: number, pos: Vec3) => enemies.set(id, bodyAt(pos)),
    /** An enemy whose middle stands this far from the pivot in the piece's own axes, whose front is -z. */
    place: (id: number, { ahead, right = 0, up = 0 }: { ahead: number; right?: number; up?: number }) => {
      const [x, y, z] = rotation;
      const centre = pivot.map((value, axis) => value + x[axis]! * right + y[axis]! * up - z[axis]! * ahead) as Vec3;
      enemies.set(id, bodyAt([centre[0], centre[1] - 1.7, centre[2]]));
    },
    run: (seconds: number) => {
      const fired: ReturnType<Turrets['step']> = [];
      for (let step = 0; step < Math.round(seconds / DT); step++) {
        time += DT;
        fired.push(...turrets.step(DT, contacts));
      }
      return fired;
    },
    now: () => time,
  };
};

describe('choosing a target', () => {
  it.each([
    ['faces north', {}],
    ['faces east', { facing: 'e' }],
    ['faces south', { facing: 's' }],
    ['faces west', { facing: 'w' }],
    ['lies tipped onto its front', { facing: 'e', tip: 'front' }],
    ['hangs on a wall', { type: WALL_TURRET, facing: 'w' }],
  ] as const)('fires into its own wedge when it %s, and nowhere else', (_, placing) => {
    const fires = (at: { ahead: number; right?: number; up?: number }) => {
      const yard = range(placing);
      yard.place(1, at);
      yard.run(3);
      return yard.shot.length > 0;
    };
    expect(fires({ ahead: 8 })).toBe(true);
    expect(fires({ ahead: 8, right: 6 })).toBe(true);
    expect(fires({ ahead: 8, right: 10 })).toBe(false);
    expect(fires({ ahead: -8 })).toBe(false);
    expect(fires({ ahead: 0, right: 8 })).toBe(false);
    // The wedge reaches further below the head than above it, as the piece counts below and above.
    expect(fires({ ahead: 8, up: -7 })).toBe(true);
    expect(fires({ ahead: 8, up: 7 })).toBe(false);
  });

  it('leaves what is beyond its range or too far below its wedge', () => {
    const limit = turretSpec.rangeMetres / BLOCK;
    for (const [pos, fired] of [
      [feet(limit - 2), true],
      [feet(limit + 2), false],
      [[0.5, -8, -3.5], false],
    ] as const) {
      const yard = range();
      yard.add(1, [...pos]);
      yard.run(3);
      expect(yard.shot.length > 0).toBe(fired);
    }
  });

  it('takes the nearest, and of equals the lower id', () => {
    const nearer = range();
    nearer.add(1, feet(10));
    nearer.add(2, feet(6));
    nearer.run(1);
    expect(nearer.shot[0]!.id).toBe(2);
    const equal = range();
    equal.add(9, feet(8, 2));
    equal.add(4, feet(8, -2));
    equal.run(2);
    expect(equal.shot[0]!.id).toBe(4);
  });

  it('passes over any number of hidden nearer enemies for one it can see', () => {
    const yard = range();
    for (let id = 1; id <= 12; id++) {
      yard.add(id, feet(4 + id / 4));
      yard.hidden.add(id);
    }
    yard.add(20, feet(14));
    yard.run(2);
    expect(yard.shot[0]?.id).toBe(20);
  });
});

describe('the line a turret looks and fires along', () => {
  it('starts at the pivot, and draws the beam from the lens on it, short of whatever it struck', () => {
    const yard = range();
    yard.add(1, feet(8));
    const first = yard.run(2)[0]!;
    for (const from of [...yard.origin.sight, ...yard.origin.fire]) {
      expect(from).toEqual(yard.pivot);
    }
    const share = turretSpec.lensBlocks / Math.hypot(...first.to.map((value, axis) => value - yard.pivot[axis]!));
    for (const [axis, value] of first.from.entries()) {
      expect(value).toBeCloseTo(yard.pivot[axis]! + (first.to[axis]! - yard.pivot[axis]!) * share, 9);
    }
    yard.world.struck = turretSpec.lensBlocks / 2;
    const close = yard.run(2)[0]!;
    expect(close.from).toEqual(close.to);
  });

  it('gives a shot the direction and distance the look walked, to the last bit', () => {
    // Far from the origin, where a line worked out again from the point it met rounds differently: along this
    // diagonal that decides which of two cells a shot enters first.
    const yard = range({}, [[1000, 0, 0]]);
    yard.add(1, [1004.5, 0, -3.5]);
    const line: SightLine = {
      origin: yard.pivot as Vec3,
      direction: [Math.SQRT1_2, 0, -Math.SQRT1_2],
      distance: 3.7 * Math.SQRT2,
    };
    yard.world.line = line;
    yard.run(3);
    expect(yard.flown.length).toBeGreaterThan(0);
    expect(yard.flown.at(-1)).toEqual({ direction: line.direction, distance: line.distance });
    expect(yard.origin.fire.at(-1)).toEqual(line.origin);
  });

  it('leaves an enemy that shows only outside the wedge, though its middle is inside', () => {
    const yard = range();
    yard.add(1, feet(8));
    yard.world.point = () => [0.5, 12, -7.5];
    yard.run(3);
    expect(yard.shot).toEqual([]);
    expect(yard.origin.sight.length).toBeGreaterThan(0);
  });
});

describe('a gun that stands beside the turn centre', () => {
  /** A point `ahead` and `right` of the turn centre, level with it, on a turret that faces north. */
  const at = (pivot: readonly number[], ahead: number, right: number): Vec3 => [
    pivot[0]! + right,
    pivot[1]!,
    pivot[2]! - ahead,
  ];

  it.each([
    ['left', -6],
    ['right', 8],
  ])(
    'passes its shot through the trunnion the head carries there and through the aim point, off to the %s',
    (_, right) => {
      const yard = range({ type: SIDE_TURRET });
      yard.place(1, { ahead: 10, right });
      const shot = yard.run(3)[0]!;
      const { yaw } = yard.pieces[0]!.turret!;
      const trunnion = at(yard.pivot, -OFFSET * Math.sin(yaw), OFFSET * Math.cos(yaw));
      const target = at(yard.pivot, 10, right);
      const origin = yard.origin.fire.at(-1)!;
      const direction = shot.to.map((value, axis) => value - origin[axis]!);
      for (let axis = 0; axis < 3; axis++) {
        expect(origin[axis]).toBeCloseTo(trunnion[axis]!, 9);
        expect(shot.to[axis]).toBeCloseTo(target[axis]!, 9);
      }
      // The head's own axis: along its yaw, with the trunnion square to it.
      expect(Math.atan2(direction[0]!, -direction[2]!)).toBeCloseTo(yaw, 9);
    },
  );

  // A target straight down the gun's line at rest, and a place on that line or on the turn centre's line to it.
  const onGunLine = { ahead: 6, right: OFFSET };
  const onCentreLine = { ahead: 6, right: (OFFSET * 6) / 16 };
  const shots = (arrange: (yard: ReturnType<typeof range>) => void) => {
    const yard = range({ type: SIDE_TURRET });
    yard.place(1, { ahead: 16, right: OFFSET });
    arrange(yard);
    yard.run(3);
    return yard.shot.length;
  };

  it('is stopped by what hides the target from the trunnion, not by what hides it from the turn centre', () => {
    const blocking = ({ ahead, right }: { ahead: number; right: number }) =>
      shots((yard) => yard.world.blocks.push({ centre: at(yard.pivot, ahead, right), half: 0.2 }));
    expect(blocking(onGunLine)).toBe(0);
    expect(blocking(onCentreLine)).toBeGreaterThan(0);
  });

  it('holds fire for a player in the trunnion’s line, not for one in the turn centre’s', () => {
    // The player is wide, so each stands far enough to its own side to be clear of the other line.
    const standing = (right: number) =>
      shots((yard) => {
        yard.player.pos = [yard.pivot[0]! + right, 0, yard.pivot[2]! - 6];
      });
    expect(standing(OFFSET + 1)).toBe(0);
    expect(standing(0)).toBeGreaterThan(0);
  });

  it('leaves alone what is nearer the turn axis than the gun is, its head never leaving rest', () => {
    const yard = range({ type: SIDE_TURRET });
    yard.add(1, [yard.pivot[0]!, 0, yard.pivot[2]! - OFFSET / 2]);
    yard.run(3);
    expect(yard.shot).toEqual([]);
    expect(yard.pieces[0]!.turret).toBeUndefined();
  });
});

/** Runs to the end of a look on which the lock has begun, so that the next step is no look step. */
const stopAfterALook = (yard: ReturnType<typeof range>): number => {
  for (let step = 0; step < (2 * turretSpec.lockSimSeconds) / DT; step++) {
    const sights = yard.origin.sight.length;
    yard.run(DT);
    const lock = yard.pieces[0]!.turret?.lock ?? 0;
    if (lock > 0 && yard.origin.sight.length > sights) {
      return lock;
    }
  }
  throw new Error('No look found the head on a target');
};

describe('turning, locking and firing', () => {
  it('fires only after a whole lock, later when the head has to turn, then once an interval', () => {
    const firstShot = (right: number) => {
      const yard = range();
      yard.add(1, feet(8, right));
      yard.run(5);
      return yard.shot.map(({ time }) => time);
    };
    const ahead = firstShot(0);
    const aside = firstShot(6);
    expect(ahead[0]).toBeGreaterThanOrEqual(turretSpec.lockSimSeconds - 1e-6);
    const turnSeconds = (Math.atan2(6, 8) * 180) / Math.PI / turretSpec.turnDegreesPerSimSecond;
    expect(aside[0]! - ahead[0]!).toBeGreaterThan(turnSeconds - 0.3);
    expect(ahead.length).toBeGreaterThan(2);
    for (let at = 1; at < ahead.length; at++) {
      expect(ahead[at]! - ahead[at - 1]!).toBeCloseTo(turretSpec.intervalSimSeconds, 6);
    }
  });

  it('keeps its rate over many shots though its interval is no whole number of steps, and through loads', () => {
    const times = (load: boolean) => {
      const yard = range({ type: UNEVEN_TURRET });
      yard.add(1, feet(8));
      for (let step = 0; step < (40 * UNEVEN_INTERVAL) / DT; step++) {
        yard.run(DT);
        // A save refuses a wait below zero.
        expect(yard.pieces[0]!.turret?.wait ?? 0).toBeGreaterThanOrEqual(0);
        if (load) {
          yard.reload();
        }
      }
      return yard.shot.map(({ time }) => time);
    };
    const shots = times(false);
    expect(shots.length).toBeGreaterThan(30);
    for (const [count, time] of shots.entries()) {
      // A shot waits for the step it falls into, and never longer.
      const late = time - shots[0]! - count * UNEVEN_INTERVAL;
      expect(late).toBeGreaterThan(-1e-6);
      expect(late).toBeLessThan(DT);
    }
    expect(times(true)).toEqual(shots);
  });

  it('waits a whole interval after the first shot since a rest', () => {
    const yard = range({ type: UNEVEN_TURRET });
    yard.add(1, feet(8));
    yard.run(3);
    expect(yard.shot.length).toBeGreaterThan(1);
    yard.hidden.add(1);
    yard.run(2);
    yard.hidden.delete(1);
    yard.shot.length = 0;
    yard.run(3);
    expect(yard.shot[1]!.time - yard.shot[0]!.time).toBeGreaterThan(UNEVEN_INTERVAL - 1e-6);
  });

  it('gives no shot when power is cut in the wind-up, and locks from the start again', () => {
    const yard = range();
    yard.add(1, feet(8));
    yard.run(turretSpec.lockSimSeconds - 0.1);
    yard.world.powered = false;
    yard.run(2);
    expect(yard.shot).toEqual([]);
    const restored = yard.now();
    yard.world.powered = true;
    yard.run(2);
    expect(yard.shot[0]!.time - restored).toBeGreaterThanOrEqual(turretSpec.lockSimSeconds - 1e-6);
  });

  it('never fires on a target that goes behind a wall between two looks', () => {
    const yard = range();
    // Level with the pivot, so the head is on it from the first look and its lock fills between two looks.
    yard.place(1, { ahead: 8 });
    // Stopped one step short of the shot, which a turret that looked only on its look steps would still give.
    const wound = () => (yard.pieces[0]!.turret?.lock ?? 0) >= turretSpec.lockSimSeconds - 1.5 * DT;
    for (let step = 0; step < (2 * turretSpec.lockSimSeconds) / DT && !wound(); step++) {
      yard.run(DT);
    }
    expect(wound()).toBe(true);
    expect(yard.shot).toEqual([]);
    yard.hidden.add(1);
    yard.run(3);
    expect(yard.shot).toEqual([]);
  });

  it('keeps its lock through a load on a target that is behind a post between two looks', () => {
    const yard = range();
    yard.place(1, { ahead: 8 });
    const held = stopAfterALook(yard);
    expect(held).toBeLessThan(turretSpec.lockSimSeconds - DT);
    yard.hidden.add(1);
    yard.reload();
    yard.run(DT);
    expect(yard.pieces[0]!.turret?.target).toBe(1);
    expect(yard.pieces[0]!.turret?.lock).toBeGreaterThan(held);
  });

  it('fires no later for a load between two looks when only a point well off the middle of its target shows', () => {
    const firstShot = (load: boolean) => {
      const yard = range();
      yard.place(1, { ahead: 8 });
      // Above the middle by more than one step of turning, so a head that left for the middle would lose the step.
      yard.world.point = (id) => {
        const [x, y, z] = bodyCentre(yard.enemies.get(id)!);
        return [x, y + 1.2, z];
      };
      stopAfterALook(yard);
      expect(yard.shot).toEqual([]);
      if (load) {
        yard.reload();
      }
      yard.run(3);
      return yard.shot[0]!.time;
    };
    expect(firstShot(true)).toBe(firstShot(false));
  });

  it('does nothing while its ground is not ready: no look, no shot, no turn', () => {
    const yard = range();
    yard.add(1, feet(8, 6));
    yard.run(0.6);
    const head = structuredClone(yard.pieces[0]!.turret);
    expect(head?.lock).toBeDefined();
    yard.world.ready = false;
    const looked = yard.origin.sight.length;
    yard.run(3);
    expect(yard.shot).toEqual([]);
    expect(yard.origin.sight.length).toBe(looked);
    expect(yard.pieces[0]!.turret).toEqual(head);
  });

  it('lets the head sink to rest and keeps no state there once it has nothing to do', () => {
    const yard = range();
    yard.add(1, feet(8, 6));
    yard.run(2);
    expect(yard.pieces[0]!.turret).toBeDefined();
    yard.world.powered = false;
    yard.run(2);
    expect(yard.pieces[0]!.turret).toBeUndefined();
  });

  it('gives a target that one turret kills to no other turret ready in the same step', () => {
    // The first to look has further to turn, so both locks fill on the same step.
    const bothReady = (kills: boolean) => {
      const yard = range({}, [
        [0, 0, 0],
        [2, 0, 0],
      ]);
      yard.add(1, feet(16));
      yard.world.onFire = (id) => {
        if (kills) {
          yard.enemies.delete(id);
        }
      };
      let fired: ReturnType<Turrets['step']> = [];
      for (let step = 0; step < 40 && fired.length === 0; step++) {
        fired = yard.run(DT);
      }
      return { fired: fired.map(({ entityUid }) => entityUid), uids: yard.pieces.map(({ uid }) => uid) };
    };
    const spared = bothReady(false);
    expect(spared.fired).toEqual(spared.uids);
    const killed = bothReady(true);
    expect(killed.fired).toEqual([killed.uids[0]]);
  });
});

describe('the whine of a lock', () => {
  /** What whines after each step, by key. */
  const heard = (yard: ReturnType<typeof range>, seconds: number): string[][] =>
    Array.from({ length: Math.round(seconds / DT) }, () => {
      yard.run(DT);
      return yard.whines().map(({ key }) => key);
    });

  it('sounds from each of two turrets that lock at once, at its own head', () => {
    const yard = range({}, [
      [0, 0, 0],
      [2, 0, 0],
    ]);
    yard.add(1, feet(16));
    const together = heard(yard, 2).find((keys) => keys.length === 2);
    expect(new Set(together).size).toBe(2);
    yard.reload();
    yard.hidden.add(1);
    yard.run(1);
    yard.hidden.delete(1);
    for (let step = 0; step < 40 && yard.whines().length < 2; step++) {
      yard.run(DT);
    }
    const [left, right] = yard.whines();
    expect(left!.pos).toEqual(yard.pivot);
    expect(right!.pos).toEqual([yard.pivot[0]! + 2, yard.pivot[1], yard.pivot[2]]);
  });

  it('is one voice from the start of a lock to its shot, and none while the turret fires on', () => {
    const yard = range();
    yard.add(1, feet(8));
    const steps = heard(yard, turretSpec.lockSimSeconds + 2 * turretSpec.intervalSimSeconds + 1);
    expect(yard.shot.length).toBeGreaterThan(1);
    const sounding = steps.flatMap((keys, step) => (keys.length > 0 ? [step] : []));
    expect(new Set(steps.flat()).size).toBe(1);
    // The step that begins the lock counts toward it, and the one that fills it fires.
    expect(sounding.length * DT).toBeCloseTo(turretSpec.lockSimSeconds - DT, 6);
    expect((sounding.at(-1)! + 2) * DT).toBeCloseTo(yard.shot[0]!.time, 6);
  });

  it('stops when a flickering target is lost, so one turret never has two', () => {
    const yard = range();
    yard.place(1, { ahead: 8 });
    let locks = 0;
    for (let round = 0; round < 6; round++) {
      yard.hidden.delete(1);
      const shown = heard(yard, turretSpec.lockSimSeconds - 2 * DT);
      locks += shown.some((keys) => keys.length > 0) ? 1 : 0;
      expect(shown.every((keys) => keys.length <= 1)).toBe(true);
      yard.hidden.add(1);
      // A target is given up on the next look, a quarter of a second away at most.
      expect(heard(yard, 0.25).at(-1)).toEqual([]);
    }
    expect(locks).toBeGreaterThan(1);
    expect(yard.shot).toEqual([]);
  });

  it('stops on the step on which the power goes', () => {
    const yard = range();
    yard.add(1, feet(8));
    for (let step = 0; step < 40 && yard.whines().length === 0; step++) {
      yard.run(DT);
    }
    expect(yard.whines()).toHaveLength(1);
    yard.world.powered = false;
    yard.run(DT);
    expect(yard.whines()).toEqual([]);
  });
});

describe('holding fire for the player', () => {
  /**
   * The target stands 12 blocks ahead, its feet `high` above the floor; the player `ahead` and `right` of the turret,
   * feet on that floor.
   */
  const fires = (ahead: number, right: number, high = 0) => {
    const yard = range();
    yard.add(1, [0.5, high, -11.5]);
    yard.player.pos = feet(ahead, right);
    yard.run(3);
    return yard.shot.length > 0;
  };
  const clearance = turretSpec.holdFireClearanceMetres / BLOCK;
  const { halfWidth } = bodyAt([0, 0, 0]);

  it('holds while the line passes through the body or within its clearance, and fires just past it', () => {
    // Toward a target on higher ground the line passes the player's middle and head, well above the feet.
    expect(fires(6, 0, 2)).toBe(false);
    expect(fires(6, halfWidth + clearance - 0.1)).toBe(false);
    expect(fires(6, halfWidth + clearance + 0.1)).toBe(true);
  });

  it('holds when the player steps into a line already locked', () => {
    const yard = range();
    yard.add(1, feet(12));
    yard.run(2);
    const fired = yard.shot.length;
    expect(fired).toBeGreaterThan(0);
    yard.player.pos = feet(6);
    yard.run(3);
    expect(yard.shot.length).toBe(fired);
  });

  it('fires with the player behind the target, the beam ending there', () => {
    expect(fires(16, 0)).toBe(true);
  });

  it('picks another target while the player is in the line to the nearest, and returns after the player leaves', () => {
    const yard = range();
    yard.add(1, feet(8));
    yard.add(2, feet(10, 5));
    yard.player.pos = feet(5);
    yard.run(3);
    expect(new Set(yard.shot.map(({ id }) => id))).toEqual(new Set([2]));
    yard.player.pos = [100, 0, 100];
    yard.enemies.delete(2);
    yard.shot.length = 0;
    yard.run(3);
    expect(yard.shot[0]?.id).toBe(1);
  });
});
