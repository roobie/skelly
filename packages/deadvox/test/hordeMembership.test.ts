import { buildRegistry, requireDayCycle } from '@skelly/engine/content';
import type { Actor } from '@skelly/engine/internal/core/actorState.ts';
import type { AgentHorde } from '@skelly/engine/internal/core/agentHorde.ts';
import type { Vec3 } from '@skelly/engine/internal/core/coords.ts';
import { simRate, simSeconds } from '@skelly/engine/internal/core/time.ts';
import { Rng } from '@skelly/engine/math';
import { dayPhaseAt, type PlayerSense } from '@skelly/engine/sim';
import { makeScale } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { ActorSystem } from './actorSystemFixture.ts';
import { baseContentSources, stackActorFigureFiles } from './baseContentFiles.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { FISTS_MELEE } from './fixtures/unarmed.ts';
import { physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';

const { registry } = buildRegistry(baseContentSources());
const type = registry.actors.get('shambler')!;
const scale = makeScale(0.5);

class IndexedActorSystem extends ActorSystem {
  get horde(): AgentHorde {
    return this.agentHorde;
  }
}

/** What each horde query finds by scanning the whole store; a downed body takes no part in its horde. */
const scanned = (system: IndexedActorSystem, hordeId: string) => {
  const members = [...system.store.entries()].filter(
    ([, actor]) => actor.agent?.hordeId === hordeId && !actor.incapacitated,
  );
  const actors = members.map(([, actor]) => actor);
  return {
    members: members.map(([id]) => id),
    chasing: actors.some((actor) => actor.agent!.mode === 'chase'),
    center:
      actors.length === 0
        ? undefined
        : actors.reduce<Vec3>(
            (sum, actor: Actor) => [
              sum[0] + actor.body.pos[0] / actors.length,
              sum[1] + actor.body.pos[1] / actors.length,
              sum[2] + actor.body.pos[2] / actors.length,
            ],
            [0, 0, 0],
          ),
  };
};

/** Each horde's members, chase and centre as the index answers them, beside what a store scan finds. */
const compared = (system: IndexedActorSystem) =>
  system.snapshotState().hordes.map(({ id }) => ({
    id,
    index: {
      members: [...system.horde.members(id)].map(([memberId]) => memberId),
      chasing: system.horde.chasing(id),
      center: system.horde.hordeCenter(id),
    },
    scan: scanned(system, id),
  }));

/**
 * Pairwise covering array over day phase, player distance and whether the save is restored before or after a death;
 * the dying member's position in its horde varies across rows. Each row's seed lays out its own hordes.
 */
const rows = [
  { hour: 12, near: true, restoreBeforeDeath: true, victim: 'first' },
  { hour: 12, near: false, restoreBeforeDeath: false, victim: 'last' },
  { hour: 0, near: true, restoreBeforeDeath: false, victim: 'middle' },
  { hour: 0, near: false, restoreBeforeDeath: true, victim: 'first' },
] as const;

it.each(rows.map((row, seed) => ({ ...row, seed })))(
  'keeps horde members and summaries equal to a store scan through spawn, death, unload, reload and restore (hour $hour, near $near, restore before death $restoreBeforeDeath, $victim member dies)',
  ({ hour, near, restoreBeforeDeath, victim, seed }) => {
    const layout = Rng.stream(seed, 'horde-membership');
    const player: PlayerSense = {
      pos: [near ? 8 : 4000, 1, 0],
      facing: [0, 0, 1],
      movement: 'walking',
      lit: true,
      lightSeenFrom: 40,
      eyeHeightMetres: 1.3,
      chestHeightMetres: FIXTURE_CHEST_METRES,
      stance: 'standing',
    };
    let loaded = true;
    const options = {
      player: () => player,
      isSolid: (_x: number, y: number) => y === 0,
      isOpaque: () => false,
      isLoaded: () => loaded,
      dayPhase: () => dayPhaseAt(requireDayCycle(registry), hour * 3600),
      blockSize: scale.blockSize,
      physics: physicsFor(scale),
      tuning: TEST_SENSE_TUNING,
      actorFigureFiles: stackActorFigureFiles(registry),
      activeActorRadiusMetres: 20,
      hurtPlayer: () => undefined,
      seed,
    };
    let system = new IndexedActorSystem(options);
    const place = (): Vec3 => [layout.range(-30, 30), 1, layout.range(-30, 30)];
    system.addHorde('a', type, place(), layout.int(2, 5));
    system.add(type, place());
    system.addHorde('b', type, place(), layout.int(2, 5));
    let time = 0;
    // A row meant to cover chases must not pass without one.
    let sawChase = false;
    const check = (step: string): void => {
      for (const { id, index, scan } of compared(system)) {
        expect(index, `${step}: horde ${id}`).toEqual(scan);
        sawChase ||= index.chasing;
      }
    };
    const run = (steps: number, step: string): void => {
      for (let i = 0; i < steps; i += 1) {
        time += 0.25;
        system.tickActive(0.25, time);
        if (i % 2 === 1) {
          system.tickBackground(0.5, time);
        }
        check(`${step} ${i}`);
      }
    };
    const restore = (): void => {
      const saved = JSON.parse(JSON.stringify(system.snapshotState()));
      system = new IndexedActorSystem(options);
      system.restoreState(saved, (id) => registry.actors.get(id));
      check('restore');
    };
    const kill = (): void => {
      const members = [...system.horde.members('a')].map(([id]) => id);
      const index = { first: 0, middle: Math.floor(members.length / 2), last: members.length - 1 }[victim];
      system.injureVitals(members[index]!, Number.MAX_VALUE);
      expect(system.store.get(members[index]!)).toBeUndefined();
      check('death');
    };
    check('spawn');
    run(8, 'settle');
    system.releaseHorde('wave', type, { center: place(), count: layout.int(2, 4), target: player.pos });
    run(8, 'release');
    if (restoreBeforeDeath) {
      restore();
    }
    kill();
    run(4, 'after death');
    if (!restoreBeforeDeath) {
      restore();
    }
    loaded = false;
    run(4, 'unloaded');
    loaded = true;
    run(8, 'reloaded');
    expect(sawChase).toBe(near);
  },
);

/** A lone calm member, then the player steps into its view; `shot` sends a cast bolt into its face on that tick. */
const firstSighting = (shot: boolean) => {
  const player: PlayerSense = {
    pos: [4000, 1, 0],
    facing: [-1, 0, 0],
    movement: 'walking',
    lit: true,
    lightSeenFrom: 40,
    eyeHeightMetres: 1.3,
    chestHeightMetres: FIXTURE_CHEST_METRES,
    stance: 'standing',
  };
  const system = new IndexedActorSystem({
    player: () => player,
    isSolid: (_x: number, cellY: number) => cellY === 0,
    isOpaque: () => false,
    dayPhase: () => dayPhaseAt(requireDayCycle(registry), 12 * 3600),
    blockSize: scale.blockSize,
    physics: physicsFor(scale),
    tuning: TEST_SENSE_TUNING,
    actorFigureFiles: stackActorFigureFiles(registry),
    activeActorRadiusMetres: 20,
    hurtPlayer: () => undefined,
  });
  system.addHorde('lone', type, [0, 1, 0], 1);
  const [[id, member]] = [...system.horde.members('lone')] as [[number, Actor]];
  const calmTicks = 4;
  for (let i = 1; i <= calmTicks; i += 1) {
    system.tickActive(0.25, i * 0.25);
  }
  const calmMode = member.agent!.mode;
  const [x, y, z] = member.body.pos;
  const [fx, , fz] = member.facing;
  player.pos = [x + fx * 6, 1, z + fz * 6];
  // The middle of the heights at which a level ray from in front meets the head, so a kill needs no figure numbers.
  const front: Vec3 = [x + fx * 3, y, z + fz * 3];
  const headLifts = Array.from(
    { length: 200 },
    (_, i) => (i * 2 * type.eyeHeightMetres) / scale.blockSize / 200,
  ).filter((height) => system.aimAt([front[0], y + height, front[2]], [-fx, 0, -fz], FISTS_MELEE)?.region === 'head');
  const lift = headLifts[Math.floor(headLifts.length / 2)]!;
  if (shot) {
    system.scheduleCastVolleys(
      [
        {
          verb: 'projectileVolley',
          casterId: 'player',
          abilityId: 'fixture_bolt',
          sourceItemUid: 1,
          hand: 'right',
          abilityLevel: 0,
          origin: { x: front[0], y: y + lift, z: front[2] },
          aim: { x: -fx, y: 0, z: -fz },
          count: 1,
          intervalSimSeconds: simSeconds(0.25),
          speedMetresPerSimSecond: simRate(200),
          rangeMetres: 20,
          damage: 1e6,
          damageKind: 'pierce',
        },
      ],
      0,
    );
  }
  system.tickActive(0.25, (calmTicks + 1) * 0.25);
  return { system, id, member, calmMode };
};

it('leaves a member a cast shot kills out of its horde’s chase on the tick it first sees the player', () => {
  const unshot = firstSighting(false);
  expect(unshot.calmMode).not.toBe('chase');
  expect(unshot.member.agent!.mode).toBe('chase');
  const { system, id } = firstSighting(true);
  expect(system.store.get(id)).toBeUndefined();
  for (const { id: hordeId, index, scan } of compared(system)) {
    expect(index, `horde ${hordeId}`).toEqual(scan);
  }
});

/**
 * A pair at noon: the player steps into one member's view, so it chases and its call sends the other to investigate.
 * Fists then destroy the chaser's torso and the player walks far off. `restored` reloads the save at that point.
 */
it.each([{ restored: false }, { restored: true }])(
  'lets a horde hear again once its only chaser lies downed (restored from a save: $restored)',
  ({ restored }) => {
    const player: PlayerSense = {
      pos: [4000, 1, 0],
      facing: [-1, 0, 0],
      movement: 'walking',
      lit: true,
      lightSeenFrom: 40,
      eyeHeightMetres: 1.3,
      chestHeightMetres: FIXTURE_CHEST_METRES,
      stance: 'standing',
    };
    const options = {
      player: () => player,
      isSolid: (_x: number, cellY: number) => cellY === 0,
      isOpaque: () => false,
      dayPhase: () => dayPhaseAt(requireDayCycle(registry), 12 * 3600),
      blockSize: scale.blockSize,
      physics: physicsFor(scale),
      tuning: TEST_SENSE_TUNING,
      actorFigureFiles: stackActorFigureFiles(registry),
      activeActorRadiusMetres: 20,
      hurtPlayer: () => undefined,
    };
    let system = new IndexedActorSystem(options);
    system.addHorde('pack', type, [0, 1, 0], 2);
    let time = 0;
    const tick = (): void => {
      time += 0.25;
      system.tickActive(0.25, time);
      system.tickBackground(0.25, time);
    };
    for (let i = 0; i < 4; i += 1) {
      tick();
    }
    const [[chaserId, chaser], [, other]] = [...system.horde.members('pack')] as [[number, Actor], [number, Actor]];
    const [fx, , fz] = chaser.facing;
    player.pos = [chaser.body.pos[0] + fx * 6, 1, chaser.body.pos[2] + fz * 6];
    tick();
    expect(chaser.agent!.mode).toBe('chase');
    expect(other.agent!.mode).not.toBe('chase');

    // Fists strike from the side away from the other member, so it cannot stand in the way.
    const away = [chaser.body.pos[0] - other.body.pos[0], chaser.body.pos[2] - other.body.pos[2]];
    const [ax, az] = away.map((axis) => axis / Math.hypot(away[0]!, away[1]!)) as [number, number];
    const [cx, cy, cz] = chaser.body.pos;
    const from = (height: number): Vec3 => [cx + ax * 1.5, cy + height, cz + az * 1.5];
    const toward: Vec3 = [-ax, 0, -az];
    const torsoLifts = Array.from(
      { length: 200 },
      (_, i) => (i * 2 * type.eyeHeightMetres) / scale.blockSize / 200,
    ).filter((height) => {
      const aim = system.aimAt(from(height), toward, FISTS_MELEE);
      return aim?.id === chaserId && aim.region === 'torso' && aim.inReach;
    });
    const lift = torsoLifts[Math.floor(torsoLifts.length / 2)]!;
    const fists = { ...FISTS_MELEE, cooldown: 0 };
    for (let blows = Math.ceil(chaser.regions.torso! / fists.damage); blows > 0; blows -= 1) {
      expect(system.swing(from(lift), toward, fists)).toBe(chaserId);
    }
    expect(chaser.incapacitated).toBe(true);
    player.pos = [4000, 1, 0];
    if (restored) {
      const saved = JSON.parse(JSON.stringify(system.snapshotState()));
      system = new IndexedActorSystem(options);
      system.restoreState(saved, (id) => registry.actors.get(id));
      expect(system.store.get(chaserId)?.incapacitated).toBe(true);
    }
    for (const { id, index, scan } of compared(system)) {
      expect(index, `horde ${id}`).toEqual(scan);
    }
    const hordeMode = () => system.snapshotState().hordes.find(({ id }) => id === 'pack')!.mode;
    for (let i = 0; i < 8; i += 1) {
      tick();
    }
    expect(hordeMode()).not.toBe('noise');
    const center = system.horde.hordeCenter('pack')!;
    player.soundSources = [{ key: 'radio', pos: [center[0] + 10, 1, center[2]], radiusMetres: 40, start: 1 }];
    tick();
    expect(hordeMode()).toBe('noise');
  },
);
