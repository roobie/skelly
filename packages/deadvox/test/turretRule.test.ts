import { BlockEntities } from '@skelly/engine/internal/core/blockEntities.ts';
import { bodyCentre } from '@skelly/engine/internal/core/explosive.ts';
import type { Body } from '@skelly/engine/internal/core/physics.ts';
import { type TurretContacts, Turrets } from '@skelly/engine/internal/core/turret.ts';
import type { Facing, Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { TURRET, turretSpec, withTurret } from './turretFixture.ts';

const registry = withTurret(baseRegistry());
const BLOCK = 0.5;
const DT = 1 / 20;

const bodyAt = (pos: Vec3): Body => ({ pos, vel: [0, 0, 0], halfWidth: 0.6, height: 3.4, onGround: true });

/** Where each facing's front is, and its right. */
const FRONT: Record<Facing, readonly [Vec3, Vec3]> = {
  n: [
    [0, 0, -1],
    [1, 0, 0],
  ],
  e: [
    [1, 0, 0],
    [0, 0, 1],
  ],
  s: [
    [0, 0, 1],
    [-1, 0, 0],
  ],
  w: [
    [-1, 0, 0],
    [0, 0, -1],
  ],
};

/** Feet `ahead` and `right` blocks from the middle of the turret's cell, on its floor. */
const feet = (facing: Facing, ahead: number, right = 0): Vec3 => {
  const [front, side] = FRONT[facing];
  return [0.5 + front[0] * ahead + side[0] * right, 0, 0.5 + front[2] * ahead + side[2] * right];
};

/** Turrets and enemies with no world between them; an enemy is hidden or down only when a case says so. */
const range = (facing: Facing = 'n', origins: Vec3[] = [[0, 0, 0]]) => {
  const entities = new BlockEntities(registry);
  const pieces = origins.map((pos) => entities.add({ type: TURRET, pos, size: [1, 3, 1], facing })!);
  const turrets = new Turrets(entities);
  const enemies = new Map<number, Body>();
  const hidden = new Set<number>();
  const shot: { id: number; time: number }[] = [];
  const player = bodyAt([100, 0, 100]);
  let powered = true;
  let time = 0;
  let aimedAt = 0;
  const contacts: TurretContacts = {
    get nowSimSeconds() {
      return time;
    },
    blockSize: BLOCK,
    player,
    powered: () => powered,
    enemies: () => enemies,
    enemy: (id) => enemies.get(id),
    sight: (_from, id) => {
      if (hidden.has(id)) {
        return;
      }
      aimedAt = id;
      return bodyCentre(enemies.get(id)!);
    },
    fire: () => {
      shot.push({ id: aimedAt, time });
    },
  };
  return {
    pieces,
    turrets,
    enemies,
    hidden,
    shot,
    player,
    add: (id: number, pos: Vec3) => enemies.set(id, bodyAt(pos)),
    power: (on: boolean) => {
      powered = on;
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
  it.each(['n', 'e', 's', 'w'] as const)('fires into its own wedge when it faces %s, and nowhere else', (facing) => {
    const fires = (ahead: number, right: number) => {
      const yard = range(facing);
      yard.add(1, feet(facing, ahead, right));
      yard.run(3);
      return yard.shot.length > 0;
    };
    expect(fires(8, 0)).toBe(true);
    expect(fires(8, 6)).toBe(true);
    expect(fires(8, 10)).toBe(false);
    expect(fires(-8, 0)).toBe(false);
    expect(fires(0, 8)).toBe(false);
  });

  it('leaves what is beyond its range or too far below its wedge', () => {
    const limit = turretSpec.rangeMetres / BLOCK;
    for (const [pos, fired] of [
      [feet('n', limit - 2), true],
      [feet('n', limit + 2), false],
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
    nearer.add(1, feet('n', 10));
    nearer.add(2, feet('n', 6));
    nearer.run(1);
    expect(nearer.shot[0]!.id).toBe(2);
    const equal = range();
    equal.add(9, feet('n', 8, 2));
    equal.add(4, feet('n', 8, -2));
    equal.run(2);
    expect(equal.shot[0]!.id).toBe(4);
  });

  it('passes over any number of hidden nearer enemies for one it can see', () => {
    const yard = range();
    for (let id = 1; id <= 12; id++) {
      yard.add(id, feet('n', 4 + id / 4));
      yard.hidden.add(id);
    }
    yard.add(20, feet('n', 14));
    yard.run(2);
    expect(yard.shot[0]?.id).toBe(20);
  });
});

describe('turning, locking and firing', () => {
  it('fires only after a whole lock, later when the head has to turn, then once an interval', () => {
    const firstShot = (right: number) => {
      const yard = range();
      yard.add(1, feet('n', 8, right));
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

  it('gives no shot when power is cut in the wind-up, and locks from the start again', () => {
    const yard = range();
    yard.add(1, feet('n', 8));
    yard.run(turretSpec.lockSimSeconds - 0.1);
    yard.power(false);
    yard.run(2);
    expect(yard.shot).toEqual([]);
    const restored = yard.now();
    yard.power(true);
    yard.run(2);
    expect(yard.shot[0]!.time - restored).toBeGreaterThanOrEqual(turretSpec.lockSimSeconds - 1e-6);
  });

  it('lets the head sink to rest and keeps no state there once it has nothing to do', () => {
    const yard = range();
    yard.add(1, feet('n', 8, 6));
    yard.run(2);
    expect(yard.pieces[0]!.turret).toBeDefined();
    yard.power(false);
    yard.run(2);
    expect(yard.pieces[0]!.turret).toBeUndefined();
  });

  it('gives a target one turret killed to no other turret that step', () => {
    const yard = range('n', [
      [0, 0, 0],
      [2, 0, 0],
    ]);
    yard.add(1, [1.5, 0, -8]);
    const kill = yard.enemies.delete.bind(yard.enemies, 1);
    const fired: number[] = [];
    for (let step = 0; step < 60; step++) {
      const shots = yard.run(DT);
      if (shots.length > 0) {
        fired.push(shots.length);
        kill();
      }
    }
    expect(fired).toEqual([expect.any(Number)]);
  });
});

describe('holding fire for the player', () => {
  /** The target stands 12 blocks ahead; the player `ahead` and `right` of the turret, feet on its floor. */
  const fires = (ahead: number, right: number) => {
    const yard = range();
    yard.add(1, feet('n', 12));
    yard.player.pos = feet('n', ahead, right);
    yard.run(3);
    return yard.shot.length > 0;
  };
  const clearance = turretSpec.holdFireClearanceMetres / BLOCK;
  const { halfWidth } = bodyAt([0, 0, 0]);

  it('holds when the body is in the line though the feet are far below it', () => {
    expect(fires(6, 0)).toBe(false);
  });

  it('holds while the line passes within the clearance of the body, and fires just past it', () => {
    expect(fires(6, halfWidth + clearance - 0.1)).toBe(false);
    expect(fires(6, halfWidth + clearance + 0.1)).toBe(true);
  });

  it('fires with the player behind the target, the beam ending there', () => {
    expect(fires(16, 0)).toBe(true);
  });

  it('picks another target while the player is in the line to the nearest, and returns after the player leaves', () => {
    const yard = range();
    yard.add(1, feet('n', 8));
    yard.add(2, feet('n', 10, 5));
    yard.player.pos = feet('n', 5);
    yard.run(3);
    expect(new Set(yard.shot.map(({ id }) => id))).toEqual(new Set([2]));
    yard.player.pos = [100, 0, 100];
    yard.enemies.delete(2);
    yard.shot.length = 0;
    yard.run(3);
    expect(yard.shot[0]?.id).toBe(1);
  });
});
