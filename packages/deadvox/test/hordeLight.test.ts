import { buildRegistry, requireDayCycle } from '@skelly/engine/content';
import { simRate } from '@skelly/engine/internal/core/time.ts';
import { ACTIVE_ACTOR_RATE, dayPhaseAt, type PlayerSense } from '@skelly/engine/sim';
import { makeScale, type Vec3 } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { baseContentSources, stackActorFigureFiles } from './baseContentFiles.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';
import { ActorSystem } from './zombieSystemFixture.ts';

const { registry } = buildRegistry(baseContentSources());
const base = registry.actors.get('shambler')!;
// The player is never seen, and noise never bashes, so a blow can only come from attending to a light. A straight
// walk meets the wall square on, so sliding along it gains nothing and the wall is bashed, not walked around.
const type = {
  ...base,
  chaseMotion: {
    ...base.chaseMotion!,
    swayDegrees: 0,
    speedMultiplier: { min: 1, max: 1 },
    stumbleChancePerSimSecond: simRate(0),
  },
  agent: {
    ...base.agent!,
    sightCone: 180,
    sight: 0.01,
    nightSight: 0.01,
    lightSightScale: 1,
    hordeArrivalRadiusMetres: 2,
    obstacleBashIntervalSimSeconds: { ...base.agent!.obstacleBashIntervalSimSeconds, noise: null },
  },
};
const scale = makeScale(0.5);

const fixture = ({
  blocked = false,
  sunlit = false,
  carried = false,
  near = false,
  wall = false,
  release = false,
} = {}) => {
  let blows = 0;
  const player: PlayerSense = {
    pos: release ? [1, 1, 0] : [1000, 1, 1000],
    facing: [0, 0, 1],
    movement: 'still',
    lit: false,
    lightSeenFrom: 0,
    eyeHeightMetres: 1.3,
    chestHeightMetres: FIXTURE_CHEST_METRES,
  };
  const options = {
    player: () => player,
    // A wall halfway to the light, which the light shows through, as through a fence.
    isSolid: (x: number, y: number) => y === 0 || (wall && x === 20 && y > 0 && y < 12),
    isOpaque: () => blocked,
    dayPhase: () => dayPhaseAt(requireDayCycle(registry), 0),
    blockSize: scale.blockSize,
    physics: physicsFor(scale),
    tuning: TEST_SENSE_TUNING,
    actorFigureFiles: stackActorFigureFiles(registry),
    activeActorRadiusMetres: 10_000,
    hurtPlayer: () => undefined,
    bashableAhead: () => wall,
    bashObstacle: () => {
      blows += 1;
      return { outcome: 'resisted' as const, shoved: false };
    },
  };
  const system = new ActorSystem(options);
  if (release) {
    system.releaseHorde('light-group', type, { center: [0, 1, 0], target: [0, 1, 0], count: 1 });
  } else {
    system.addHorde('light-group', type, [0, 1, 0], 1);
  }
  const [, member] = [...system.store.entries()][0]!;
  const pos: Vec3 = [member.body.pos[0] + (near ? 1 : 40), member.body.pos[1], member.body.pos[2]];
  const light = { pos, seenFrom: 200, heightMetres: 1, carried, sunlit };
  player.lightSources = [light];
  return { system, options, player, light, member, blows: () => blows, horde: () => system.snapshotState().hordes[0]! };
};

it('gives the group a visible non-carried light target without relying on member perception updates', () => {
  const f = fixture();
  f.system.tickBackground(0.1, 0.1);
  expect(f.horde().target).toEqual(f.light.pos);
  expect(f.horde()).toMatchObject({ mode: 'light', followed: { tier: 'near' } });
});

it.each([{ blocked: true }, { sunlit: true }, { carried: true }])(
  'does not give a group a light target when %j',
  (condition) => {
    const f = fixture(condition);
    f.system.tickBackground(0.1, 0.1);
    expect(f.horde().target).not.toEqual(f.light.pos);
    expect(f.horde().followed).toBeUndefined();
  },
);

it('retains light habituation through save and renews attraction only after the source goes away', () => {
  const f = fixture({ near: true });
  f.system.tickBackground(0.1, 0.1);
  expect(f.horde().habituated).toHaveLength(1);
  const { source } = f.horde().habituated[0]!;
  const saved = JSON.parse(JSON.stringify(f.system.snapshotState()));
  const restored = new ActorSystem(f.options);
  restored.restoreState(saved, (id) => (id === type.id ? type : registry.actors.get(id)));
  const horde = () => restored.snapshotState().hordes[0]!;
  const coolOff = type.agent.hordeHabituationCoolOffSimSeconds;
  restored.tickBackground(0.1, coolOff * 2);
  expect(horde().habituated.map((entry) => entry.source)).toEqual([source]);
  expect(horde().target).toEqual(saved.hordes[0].target);
  expect(horde().followed).toBeUndefined();
  f.player.lightSources = [];
  restored.tickBackground(0.1, coolOff * 4);
  expect(horde().habituated).toEqual([]);
  f.player.lightSources = [f.light];
  restored.tickBackground(0.1, coolOff * 4 + 0.1);
  expect(horde().habituated.map((entry) => entry.source)).toEqual([source]);
});

it('resumes night roaming after resisted blows leave a visible light beyond the arrival radius', () => {
  const f = fixture({ wall: true });
  const dt = 1 / ACTIVE_ACTOR_RATE;
  const limit = 60 + type.agent.hordeResistedBashHoldSimSeconds + type.agent.hordeArrivalStallSimSeconds;
  f.system.tickBackground(dt, dt);
  expect(f.horde()).toMatchObject({ mode: 'light', target: f.light.pos });
  const { source } = f.horde().followed!;
  for (let step = 2; step <= limit * ACTIVE_ACTOR_RATE && f.horde().mode === 'light'; step++) {
    f.system.tick(dt, step * dt);
    f.system.tickBackground(dt, step * dt);
  }
  expect(f.blows()).toBeGreaterThan(1);
  expect((f.light.pos[0] - f.member.body.pos[0]) * scale.blockSize).toBeGreaterThan(
    type.agent.hordeArrivalRadiusMetres,
  );
  expect(f.horde()).toMatchObject({ mode: 'roam', habituated: [{ source }] });
});

it('lets a released wave rile at its prey instead of following a light it sees', () => {
  const f = fixture({ release: true });
  f.system.tickBackground(0.1, 0.1);
  expect(f.horde().mode).toBe('release');
  expect(f.horde().riledUntilSimSeconds).toBeGreaterThan(0.1);
});

it('follows a near sound over a light seen on the same update', () => {
  const f = fixture();
  const sound = { key: 'fixture-hum', pos: [-f.light.pos[0], 1, 0] as Vec3, radiusMetres: 40 / type.agent.hearing };
  f.player.soundSources = [sound];
  f.system.tickBackground(0.1, 0.1);
  expect(f.horde()).toMatchObject({ mode: 'noise', target: sound.pos, followed: { tier: 'near', source: sound.key } });
});
