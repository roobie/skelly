import { buildRegistry, requireDayCycle } from '@skelly/engine/content';
import type { SavedAgentState } from '@skelly/engine/internal/core/actorState.ts';
import { HORDE_ARRIVAL_METRES } from '@skelly/engine/internal/core/agentHorde.ts';
import { simRate } from '@skelly/engine/internal/core/time.ts';
import { actorLocomotionTrace, actorPoseInputFor } from '@skelly/engine/pose';
import { ACTIVE_ACTOR_RATE, dayPhaseAt, type PlayerSense } from '@skelly/engine/sim';
import { makeScale, type SolidAt } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { ActorSystem } from './actorSystemFixture.ts';
import { baseContentSources, stackActorFigureFiles } from './baseContentFiles.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';

const { registry } = buildRegistry(baseContentSources());
const type = registry.actors.get('shambler')!;
const scale = makeScale(0.5);
const sense = (): PlayerSense => ({
  pos: [1000, 1, 1000],
  facing: [0, 0, 1],
  movement: 'still',
  lit: false,
  lightSeenFrom: 40,
  eyeHeightMetres: 1.3,
  chestHeightMetres: FIXTURE_CHEST_METRES,
  stance: 'standing',
});

const releaseFixture = (near: boolean, night = false, targetX = 0) => {
  const nearBlocks = type.agent!.hordeRiledNearMetres / scale.blockSize;
  let player = { ...sense(), pos: [near ? nearBlocks / 4 : nearBlocks * 4, 1, 0] as [number, number, number] };
  const options = {
    player: () => player,
    isSolid: (_x: number, y: number) => y === 0,
    isOpaque: () => true,
    dayPhase: () => dayPhaseAt(requireDayCycle(registry), (night ? 0 : 12) * 3600),
    blockSize: scale.blockSize,
    physics: physicsFor(scale),
    tuning: TEST_SENSE_TUNING,
    actorFigureFiles: stackActorFigureFiles(registry),
    activeActorRadiusMetres: nearBlocks * scale.blockSize * 10,
    hurtPlayer: () => undefined,
  };
  const system = new ActorSystem(options);
  system.releaseHorde('arriving-wave', type, { center: [0, 1, 0], target: [targetX, 1, 0], count: 1 });
  const horde = () => system.snapshotState().hordes[0]!;
  return {
    system,
    options,
    horde,
    nearBlocks,
    movePlayer: (x: number) => {
      player = { ...player, pos: [x, 1, 0] };
    },
    tickAt: (time: number, dt = 0.5) => system.tickBackground(dt, time),
  };
};

it('holds a wave near prey through a saved simulation deadline, then calms without renewing the hold', () => {
  const f = releaseFixture(true);
  const arrival = type.agent!.hordeRiledSimSeconds;
  f.tickAt(arrival);
  const deadline = arrival + type.agent!.hordeRiledSimSeconds;
  expect(f.horde().riledUntilSimSeconds).toBe(deadline);
  expect(f.horde().mode).toBe('release');
  f.movePlayer(f.nearBlocks / 2);
  f.tickAt(arrival + (deadline - arrival) / 2);
  expect(f.horde().target).toEqual(f.options.player().pos);
  expect(f.horde().riledUntilSimSeconds).toBe(deadline);
  const saved = JSON.parse(JSON.stringify(f.system.snapshotState()));
  const restored = new ActorSystem(f.options);
  restored.restoreState(saved, (id) => registry.actors.get(id));
  expect(restored.snapshotState().hordes).toEqual(f.system.snapshotState().hordes);
  restored.tickBackground(0.5, deadline - (deadline - arrival) / 8);
  expect(restored.snapshotState().hordes[0]!.mode).toBe('release');
  restored.tickBackground(0.5, deadline);
  expect(restored.snapshotState().hordes[0]!.mode).toBe('stray');
  expect(restored.snapshotState().hordes[0]!.riledUntilSimSeconds).toBeUndefined();
  restored.tickBackground(0.5, deadline + (deadline - arrival));
  expect(restored.snapshotState().hordes[0]!.mode).toBe('stray');
  for (const invalid of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
    expect(() =>
      restored.restoreState({ ...saved, hordes: [{ ...saved.hordes[0], riledUntilSimSeconds: invalid }] }, (id) =>
        registry.actors.get(id),
      ),
    ).toThrow();
  }
  expect(() =>
    restored.restoreState({ ...saved, hordes: [{ ...saved.hordes[0], mode: 'stray' }] }, (id) =>
      registry.actors.get(id),
    ),
  ).toThrow();
});

it('holds an unseen departing player’s last release target until the deadline, then calms', () => {
  const f = releaseFixture(true);
  f.tickAt(0.5);
  const held = f.horde();
  const deadline = 0.5 + type.agent!.hordeRiledSimSeconds;
  expect(held.riledUntilSimSeconds).toBe(deadline);
  f.movePlayer(f.nearBlocks * 4);
  f.tickAt(deadline / 2);
  expect(f.horde()).toMatchObject({ mode: 'release', target: held.target, riledUntilSimSeconds: deadline });
  f.tickAt(deadline);
  expect(f.horde().mode).toBe('stray');
  expect(f.horde().riledUntilSimSeconds).toBeUndefined();
});

it.each([true, false])('uses centre proximity at release arrival when near-centre is %s', (nearCentre) => {
  const dt = Math.min(
    0.5,
    Math.min(HORDE_ARRIVAL_METRES, type.agent!.hordeRiledNearMetres) / (4 * type.speed.chaseMetresPerSimSecond),
  );
  const stepMetres = Math.min(type.agent!.speed.backgroundStepMetres, type.speed.chaseMetresPerSimSecond * dt);
  const targetX = (type.agent!.hordeSpacing.innerMetres + 2 * stepMetres + HORDE_ARRIVAL_METRES / 2) / scale.blockSize;
  const f = releaseFixture(true, false, targetX);
  const [centreX] = [...f.system.store.entries()][0]![1].body.pos;
  const gap = Math.min(Math.abs(targetX - centreX), f.nearBlocks) / 2;
  const playerX = nearCentre ? centreX - f.nearBlocks + gap : targetX + f.nearBlocks - gap;
  f.movePlayer(playerX);
  expect(Math.abs(playerX - centreX) <= f.nearBlocks).toBe(nearCentre);
  expect(Math.abs(playerX - targetX) <= f.nearBlocks).toBe(!nearCentre);
  expect(gap * scale.blockSize).toBeGreaterThan(stepMetres);
  f.tickAt(dt, dt);
  expect(f.horde().mode).toBe(nearCentre ? 'release' : 'stray');
  if (nearCentre) {
    expect(f.horde().riledUntilSimSeconds).toBeDefined();
    f.movePlayer(centreX + f.nearBlocks - gap);
    f.tickAt(0.5 + type.agent!.hordeRiledSimSeconds / 2);
    expect(f.horde().target).toEqual(f.options.player().pos);
  } else {
    expect(f.horde().riledUntilSimSeconds).toBeUndefined();
  }
});

it('calms a wave arriving far from prey immediately into night roaming', () => {
  const f = releaseFixture(false, true);
  f.tickAt(0.5);
  expect(f.horde().mode).toBe('roam');
  expect(f.horde().riledUntilSimSeconds).toBeUndefined();
});

it('holds a calm horde member’s investigation of a still-visible light without idle-walk blend vibration', () => {
  const duration = Math.max(type.agent!.wander.idleSimSeconds.min, 2 / ACTIVE_ACTOR_RATE);
  const distance = type.speed.chaseMetresPerSimSecond * duration * 2 + HORDE_ARRIVAL_METRES;
  const light: [number, number, number] = [-distance / scale.blockSize, 1, 0];
  const figureFiles = stackActorFigureFiles(registry);
  const system = new ActorSystem({
    player: () => ({
      ...sense(),
      lightSources: [
        {
          pos: light,
          seenFrom: (distance * 2) / TEST_SENSE_TUNING.light.lureRangeScale,
          carried: false,
          sunlit: false,
          heightMetres: 0.15,
        },
      ],
    }),
    isSolid: (_x, y) => y === 0,
    isOpaque: () => false,
    dayPhase: () => dayPhaseAt(requireDayCycle(registry), 12 * 3600),
    blockSize: scale.blockSize,
    physics: physicsFor(scale),
    tuning: TEST_SENSE_TUNING,
    actorFigureFiles: figureFiles,
    activeActorRadiusMetres: 10_000,
    hurtPlayer: () => undefined,
  });
  system.addHorde(
    'light-fixture',
    {
      ...type,
      chaseMotion: {
        ...type.chaseMotion!,
        swayDegrees: 0,
        speedMultiplier: { min: 1, max: 1 },
        stumbleChancePerSimSecond: simRate(0),
      },
      agent: { ...type.agent!, sight: 0.01, nightSight: 0.01, hearing: 0 },
    },
    [0, 1, 0],
    1,
  );
  const [id, member] = [...system.store.entries()][0]!;
  const modes: string[] = [];
  const blendWeights: (number | null)[] = [];
  for (let tick = 0; tick < Math.ceil(duration * ACTIVE_ACTOR_RATE); tick++) {
    system.tick(1 / ACTIVE_ACTOR_RATE, (tick + 1) / ACTIVE_ACTOR_RATE);
    modes.push(member.agent!.mode);
    blendWeights.push(
      actorLocomotionTrace(
        actorPoseInputFor(member, id, {
          blockSize: scale.blockSize,
          actorFigureFiles: figureFiles,
        }),
      ).idleBlendWeight,
    );
  }
  expect(modes.length).toBeGreaterThan(1);
  expect(modes.every((mode) => mode === 'investigate')).toBe(true);
  expect(member.agent!.lastPerceived).toEqual(light);
  expect(member.agent!.stimulusAt).toBe(1 / ACTIVE_ACTOR_RATE);
  expect(blendWeights.every((weight) => weight !== null && weight < 1)).toBe(true);
});

// biome-ignore-start lint/suspicious/noMisplacedAssertion: shared sensing preconditions run synchronously inside the light cases.
const finishedLightFixture = (group: 'lone' | 'calm' | 'riled', seed = 1, blocked = false) => {
  const phase = type.agent!.wander.idleSimSeconds;
  const distanceMetres = 3;
  const fixtureType = {
    ...type,
    chaseMotion: {
      ...type.chaseMotion!,
      swayDegrees: 0,
      speedMultiplier: { min: 1, max: 1 },
      stumbleChancePerSimSecond: simRate(0),
    },
    agent: {
      ...type.agent!,
      sight: 0.01,
      nightSight: 0.01,
      lightSightScale: 1,
      hearing: 1,
      hearingModel: { ...type.agent!.hearingModel, farMultiplier: 2 },
    },
  };
  const budget =
    (4 * distanceMetres) / fixtureType.speed.wanderMetresPerSimSecond +
    fixtureType.agent.hearingModel.searchSimSeconds.max +
    4 *
      (phase.max + fixtureType.agent.wander.strollSimSeconds.max + fixtureType.agent.wander.lookIntervalSimSeconds.max);
  const source = {
    pos: [-distanceMetres / scale.blockSize, 1, 0] as PlayerSense['pos'],
    seenFrom: (budget * fixtureType.speed.chaseMetresPerSimSecond * 4) / TEST_SENSE_TUNING.light.lureRangeScale,
    carried: false,
    sunlit: false,
    heightMetres: 0.15,
  };
  let player: PlayerSense = {
    ...sense(),
    ...(group === 'riled' ? { pos: [fixtureType.agent.hordeRiledNearMetres / (2 * scale.blockSize), 1, 0] } : {}),
    lightSources: [source],
  };
  let blows = 0;
  let touchedFence = false;
  let lostConeDuringSearch = false;
  const entries = new Map<string, number>();
  let previousMode: string | undefined;
  const inCone = (margin = 1) => {
    const delta = source.pos.map((coordinate, axis) => coordinate - member().body.pos[axis]!);
    const length = Math.hypot(delta[0]!, delta[2]!);
    if (length === 0) {
      return true;
    }
    return (
      (member().facing[0] * delta[0]! + member().facing[2] * delta[2]!) / length >=
      Math.cos((fixtureType.agent.sightCone * margin * Math.PI) / 180)
    );
  };
  const options = {
    seed,
    player: () => player,
    isSolid: (x: number, y: number) => y === 0 || (blocked && x === -4 && y > 0 && y < 12),
    isOpaque: () => false,
    dayPhase: () => dayPhaseAt(requireDayCycle(registry), 12 * 3600),
    blockSize: scale.blockSize,
    physics: physicsFor(scale),
    tuning: TEST_SENSE_TUNING,
    actorFigureFiles: stackActorFigureFiles(registry),
    activeActorRadiusMetres: 10_000,
    hurtPlayer: () => undefined,
    bashableAhead: () => blocked,
    bashObstacle: () => {
      blows += 1;
      return { outcome: 'resisted' as const, shoved: false };
    },
  };
  let system = new ActorSystem(options);
  if (group === 'lone') {
    system.add(fixtureType, [0, 1, 0], [-1, 0, 0]);
  } else if (group === 'calm') {
    system.addHorde('light-fixture', fixtureType, [0, 1, 0], 1);
  } else {
    system.releaseHorde('light-fixture', fixtureType, { center: [0, 1, 0], target: [0, 1, 0], count: 1 });
    system.tickBackground(1 / ACTIVE_ACTOR_RATE, 0);
    expect(system.snapshotState().hordes[0]!.riledUntilSimSeconds).toBeGreaterThan(budget);
  }
  const [id] = [...system.store.entries()][0]!;
  const member = () => system.store.get(id)!;
  let ticks = 0;
  const tick = () => {
    ticks += 1;
    system.tickBackground(1 / ACTIVE_ACTOR_RATE, ticks / ACTIVE_ACTOR_RATE);
    system.tick(1 / ACTIVE_ACTOR_RATE, ticks / ACTIVE_ACTOR_RATE);
    const { mode } = member().agent!;
    if (mode !== previousMode) {
      entries.set(mode, (entries.get(mode) ?? 0) + 1);
      previousMode = mode;
    }
    touchedFence ||= member().obstacleContact;
    lostConeDuringSearch ||= mode === 'search' && !inCone();
    expect(
      Math.hypot(...member().body.pos.map((coordinate, axis) => coordinate - source.pos[axis]!)) * scale.blockSize,
    ).toBeLessThan(source.seenFrom * TEST_SENSE_TUNING.light.lureRangeScale);
  };
  const reach = (mode: string) => {
    for (let step = 0; step < Math.ceil(budget * ACTIVE_ACTOR_RATE) && member().agent!.mode !== mode; step++) {
      tick();
    }
    expect(member().agent!.mode).toBe(mode);
  };
  return {
    member,
    tick,
    reach,
    source,
    budget,
    entries,
    inCone,
    lostConeDuringSearch: () => lostConeDuringSearch,
    touchedFence: () => touchedFence,
    blows: () => blows,
    run: (duration: number) => {
      for (let step = 0; step < Math.ceil(duration * ACTIVE_ACTOR_RATE); step++) {
        tick();
      }
    },
    awaitCone: () => {
      for (let step = 0; step < Math.ceil(budget * ACTIVE_ACTOR_RATE) && !inCone(0.5); step++) {
        tick();
      }
      expect(inCone(0.5)).toBe(true);
    },
    addFartherLight: () => {
      const pos = source.pos.map((coordinate, axis) =>
        axis === 1 ? coordinate : member().body.pos[axis]! + 3 * (coordinate - member().body.pos[axis]!),
      ) as PlayerSense['pos'];
      player = { ...player, lightSources: [source, { ...source, pos }] };
      return pos;
    },
    nearNoise: () => {
      const pos: PlayerSense['pos'] = [
        member().body.pos[0],
        1,
        member().body.pos[2] + distanceMetres / scale.blockSize,
      ];
      player = {
        ...player,
        pos,
        lightSources: [],
        noises: [
          {
            id: 2,
            pos,
            radiusMetres: type.agent!.hearingModel.loudNoiseRadiusMetres * 2,
            expiresAt: (ticks + 2) / ACTIVE_ACTOR_RATE,
          },
        ],
      };
    },
    player: () => player,
    farNoise: (loud: boolean) => {
      const radiusMetres = fixtureType.agent.hearingModel.loudNoiseRadiusMetres * (loud ? 2 : 0.5);
      const distance = (radiusMetres * (1 + fixtureType.agent.hearingModel.farMultiplier)) / 2;
      const pos: PlayerSense['pos'] = [member().body.pos[0] + distance / scale.blockSize, 1, 0];
      player = { ...player, pos, noises: [{ id: 1, pos, radiusMetres, expiresAt: (ticks + 2) / ACTIVE_ACTOR_RATE }] };
    },
    restore: (change: Partial<SavedAgentState> = {}) => {
      const saved = JSON.parse(JSON.stringify(system.snapshotState()));
      Object.assign(saved.actors[0].actor.agent, change);
      const restored = new ActorSystem(options);
      restored.restoreState(saved, (typeId) => (typeId === fixtureType.id ? fixtureType : undefined));
      system = restored;
    },
  };
};
// biome-ignore-end lint/suspicious/noMisplacedAssertion: shared sensing preconditions.

it.each([true, false])('attends to far noise after a still-visible light is finished, loud=%s', (loud) => {
  const f = finishedLightFixture('lone');
  f.reach('search');
  f.reach('return');
  f.reach('idle');
  f.farNoise(loud);
  let hesitationRemaining = Number.POSITIVE_INFINITY;
  for (let tick = 0; tick < 3; tick++) {
    f.tick();
    expect(f.member().agent).toMatchObject({ mode: loud ? 'investigate' : 'hesitate', investigationTier: 'far' });
    expect(f.member().agent!.lastPerceived).not.toEqual(f.source.pos);
    if (!loud) {
      expect(f.member().agent!.modeTimer).toBeLessThan(hesitationRemaining);
      hesitationRemaining = f.member().agent!.modeTimer;
    }
  }
});

it('follows a riled horde target after finishing a still-visible light', () => {
  const f = finishedLightFixture('riled');
  f.reach('search');
  f.reach('return');
  for (let tick = 0; tick < 3; tick++) {
    f.tick();
    expect(f.member().agent).toMatchObject({ mode: 'investigate', investigationTier: 'far' });
    expect(f.member().agent!.lastPerceived).toEqual(
      f.player().pos.map((coordinate, axis) => coordinate + f.member().agent!.hordeOffset![axis]!),
    );
  }
});

it.each([1, 2])('completes one calm light search through cone loss and restore, seed=%s', (seed) => {
  const f = finishedLightFixture('calm', seed);
  f.reach('search');
  f.run(Math.min(type.agent!.wander.lookIntervalSimSeconds.max * 2, type.agent!.hearingModel.searchSimSeconds.min / 2));
  expect(f.member().agent!.mode).toBe('search');
  const { stimulusAt } = f.member().agent!;
  f.restore();
  expect(f.member().agent!.activeLight!.pos).toEqual(f.source.pos);
  expect(f.member().agent!.stimulusAt).toBe(stimulusAt);
  f.reach('return');
  expect(f.lostConeDuringSearch()).toBe(true);
  expect(f.member().agent!.spentLights).toMatchObject([{ pos: f.source.pos }]);
  expect(f.member().agent!.activeLight).toBeUndefined();
  expect(f.member().agent!.stimulusAt).toBe(stimulusAt);
  f.tick();
  expect(f.member().agent!.lastPerceived).toBeUndefined();
  f.restore();
  expect(f.member().agent!.spentLights).toMatchObject([{ pos: f.source.pos }]);
  f.awaitCone();
  f.run(f.budget);
  expect(f.entries.get('investigate')).toBe(1);
  expect(f.entries.get('search')).toBe(1);
  expect(f.entries.get('stroll')).toBeGreaterThan(0);
});

it('notices a farther new lamp behind a nearer spent lamp', () => {
  const f = finishedLightFixture('calm');
  f.reach('search');
  f.reach('return');
  f.awaitCone();
  const farther = f.addFartherLight();
  f.tick();
  expect(f.member().agent!.lastPerceived).toEqual(farther);
  expect(f.member().agent!.mode).toBe('investigate');
});

it.each(['calm', 'lone'] as const)('gives up an unreachable lamp once and goes home, group=%s', (group) => {
  const f = finishedLightFixture(group, 1, true);
  f.tick();
  expect(f.member().agent!.mode).toBe('investigate');
  f.run(type.agent!.stimulusMemorySimSeconds);
  expect(f.member().agent!.spentLights).toMatchObject([{ pos: f.source.pos }]);
  f.run(f.budget);
  expect(f.touchedFence()).toBe(true);
  expect(f.entries.get('investigate')).toBe(1);
  expect(f.entries.get('search')).toBeUndefined();
  expect(['idle', 'stroll']).toContain(f.member().agent!.mode);
  if (group === 'calm') {
    expect(f.blows()).toBe(0);
  }
});

it('refuses a saved lamp memory that no play could leave', () => {
  const f = finishedLightFixture('calm');
  f.reach('search');
  f.reach('return');
  const spot = f.member().agent!.spentLights[0]!;
  for (const invalid of [
    { spentLights: [{ ...spot, pos: [Number.NaN, 1, 0] }] },
    { spentLights: [{ ...spot, seenFrom: 0 }] },
    { spentLights: [{ ...spot, heightMetres: Number.POSITIVE_INFINITY }] },
    { spentLights: [{ ...spot, carried: undefined }] },
    { spentLights: [{ ...spot, finishedAt: -1 }] },
    { spentLights: [spot, spot] },
    { activeLight: spot, lastPerceived: spot.pos, mode: 'search' },
  ]) {
    expect(() => f.restore(invalid as Partial<SavedAgentState>)).toThrow('Invalid actor state');
  }
});

it('near hearing interrupts a live light without retiring either the lamp or the noise as a lamp', () => {
  const f = finishedLightFixture('lone');
  f.reach('search');
  expect(f.member().agent!.activeLight!.pos).toEqual(f.source.pos);
  f.nearNoise();
  f.tick();
  expect(f.member().agent!.mode).toBe('investigate');
  expect(f.member().agent!.activeLight).toBeUndefined();
  expect(f.member().agent!.spentLights).toEqual([]);
  f.reach('search');
  f.reach('return');
  expect(f.member().agent!.spentLights).toEqual([]);
});

for (const tier of ['active', 'background'] as const) {
  it(`lets calm ${tier} horde members stroll and pause independently${tier === 'active' ? ' without bashing a wall' : ''}`, () => {
    const solid: SolidAt = (x, y, z) => y === 0 || (y >= 1 && y <= 6 && (x <= -3 || x >= 3 || z <= -3 || z >= 3));
    let blows = 0;
    let alerts = 0;
    let idleVocals = 0;
    const movement = new Map<number, { moving: boolean; consecutiveSwitches: number }>();
    let longestClipAlternation = 0;
    const system = new ActorSystem({
      player: sense,
      isSolid: solid,
      isOpaque: solid,
      dayPhase: () => dayPhaseAt(requireDayCycle(registry), 12 * 3600),
      blockSize: scale.blockSize,
      physics: physicsFor(scale),
      tuning: TEST_SENSE_TUNING,
      actorFigureFiles: stackActorFigureFiles(registry),
      activeActorRadiusMetres: tier === 'active' ? 10_000 : 1,
      hurtPlayer: () => undefined,
      onSound: (event) => {
        if (event === type.sounds.alert) {
          alerts += 1;
        }
        if (event === type.sounds.idle) {
          idleVocals += 1;
        }
      },
      bashableAhead: () => true,
      bashObstacle: () => {
        blows += 1;
        return { outcome: 'resisted', shoved: false };
      },
    });
    system.addHorde('calm-fixture', type, [0, 1, 0], 6);
    const sampleMovement = () => {
      for (const [id, member] of system.store.entries()) {
        const moving = member.horizontalSpeed > 0;
        const previous = movement.get(id);
        const consecutiveSwitches = previous && previous.moving !== moving ? previous.consecutiveSwitches + 1 : 0;
        longestClipAlternation = Math.max(longestClipAlternation, consecutiveSwitches);
        movement.set(id, { moving, consecutiveSwitches });
      }
    };
    let touchedWall = false;
    let independentHeadings = false;
    let differentPhases = false;
    const duration =
      type.agent!.idleSound.intervalSimSeconds.max +
      4 * (type.agent!.wander.idleSimSeconds.max + type.agent!.wander.strollSimSeconds.max);
    const dt = tier === 'active' ? 1 / 60 : 0.5;
    for (let step = 0; step < duration / dt; step++) {
      if (tier === 'active') {
        system.tick(dt);
      }
      if (tier === 'background' || step % 30 === 0) {
        system.tickBackground(0.5, step * dt);
      }
      const members = [...system.store.entries()].map(([, member]) => member);
      sampleMovement();
      touchedWall ||= members.some((member) => member.obstacleContact);
      const strolling = members.filter((member) => member.agent!.mode === 'stroll');
      independentHeadings ||= strolling.some((a) =>
        strolling.some(
          (b) =>
            a.agent!.strollHeading[0] * b.agent!.strollHeading[0] +
              a.agent!.strollHeading[2] * b.agent!.strollHeading[2] <
            0.5,
        ),
      );
      differentPhases ||= members.some((member) => member.agent!.mode === 'idle') && strolling.length > 0;
    }
    if (tier === 'active') {
      expect(touchedWall).toBe(true);
      expect(blows).toBe(0);
    }
    expect(longestClipAlternation).toBeLessThan(3);
    expect(alerts).toBe(0);
    expect(idleVocals).toBeGreaterThan(0);
    expect(independentHeadings).toBe(true);
    expect(differentPhases).toBe(true);
  });
}
