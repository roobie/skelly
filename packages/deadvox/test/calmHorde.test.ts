import { buildRegistry, requireDayCycle } from '@skelly/engine/content';
import { HORDE_ARRIVAL_METRES } from '@skelly/engine/internal/core/agentHorde.ts';
import { simRate, simSeconds } from '@skelly/engine/internal/core/time.ts';
import { actorLocomotionTrace, actorPoseInputFor } from '@skelly/engine/pose';
import { ACTIVE_ACTOR_RATE, dayPhaseAt, type PlayerSense } from '@skelly/engine/sim';
import { makeScale, type SolidAt } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { baseContentSources, stackActorFigureFiles } from './baseContentFiles.ts';
import { physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';
import { ActorSystem } from './zombieSystemFixture.ts';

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
const finishedLightFixture = (group: 'lone' | 'calm' | 'riled') => {
  const phase = { min: simSeconds(0.3), max: simSeconds(0.3) };
  const distanceMetres = 3;
  const fixtureType = {
    ...type,
    speed: { ...type.speed, wanderMetresPerSimSecond: simRate(1), chaseMetresPerSimSecond: simRate(2) },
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
      sightCone: 180,
      lightSightScale: 1,
      hearing: 1,
      hordeRiledSimSeconds: simSeconds(60),
      wander: { ...type.agent!.wander, idleSimSeconds: phase, strollSimSeconds: phase },
      hearingModel: {
        ...type.agent!.hearingModel,
        farMultiplier: 2,
        searchSimSeconds: phase,
        hesitationSimSeconds: phase,
      },
    },
  };
  const budget = (4 * distanceMetres) / fixtureType.speed.wanderMetresPerSimSecond + 3 * phase.max;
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
  const options = {
    player: () => player,
    isSolid: (_x: number, y: number) => y === 0,
    isOpaque: () => false,
    dayPhase: () => dayPhaseAt(requireDayCycle(registry), 12 * 3600),
    blockSize: scale.blockSize,
    physics: physicsFor(scale),
    tuning: TEST_SENSE_TUNING,
    actorFigureFiles: stackActorFigureFiles(registry),
    activeActorRadiusMetres: 10_000,
    hurtPlayer: () => undefined,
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
    system.tick(1 / ACTIVE_ACTOR_RATE, ticks / ACTIVE_ACTOR_RATE);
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
  reach('search');
  reach('return');
  return {
    member,
    tick,
    reach,
    source,
    player: () => player,
    farNoise: (loud: boolean) => {
      const radiusMetres = fixtureType.agent.hearingModel.loudNoiseRadiusMetres * (loud ? 2 : 0.5);
      const distance = (radiusMetres * (1 + fixtureType.agent.hearingModel.farMultiplier)) / 2;
      const pos: PlayerSense['pos'] = [member().body.pos[0] + distance / scale.blockSize, 1, 0];
      player = { ...player, pos, vocalNoise: { id: 1, pos, radiusMetres, expiresAt: (ticks + 2) / ACTIVE_ACTOR_RATE } };
    },
    restore: () => {
      const saved = JSON.parse(JSON.stringify(system.snapshotState()));
      system = new ActorSystem(options);
      system.restoreState(saved, (typeId) => (typeId === fixtureType.id ? fixtureType : undefined));
    },
  };
};
// biome-ignore-end lint/suspicious/noMisplacedAssertion: shared sensing preconditions.

it.each([true, false])('attends to far noise after a still-visible light is finished, loud=%s', (loud) => {
  const f = finishedLightFixture('lone');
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
  for (let tick = 0; tick < 3; tick++) {
    f.tick();
    expect(f.member().agent).toMatchObject({ mode: 'investigate', investigationTier: 'far' });
    expect(f.member().agent!.lastPerceived).toEqual(
      f.player().pos.map((coordinate, axis) => coordinate + f.member().agent!.hordeOffset![axis]!),
    );
  }
});

it('keeps a finished visible light retired after calm home takeover and save restore', () => {
  const f = finishedLightFixture('calm');
  f.tick();
  expect(f.member().agent!.lastPerceived).toBeUndefined();
  f.restore();
  const duration =
    2 * (f.member().type.agent!.wander.idleSimSeconds.max + f.member().type.agent!.wander.strollSimSeconds.max);
  const modes: string[] = [];
  for (let tick = 0; tick < Math.ceil(duration * ACTIVE_ACTOR_RATE); tick++) {
    f.tick();
    modes.push(f.member().agent!.mode);
  }
  expect(modes).toContain('stroll');
  expect(modes.every((mode) => mode === 'idle' || mode === 'stroll')).toBe(true);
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
        return 'resisted';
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
