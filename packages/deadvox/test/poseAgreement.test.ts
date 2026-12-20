import { type ActorBody, actorFigure } from '@skelly/engine/content';
import {
  actorHitFlinchDuration,
  actorRootLiftMetres,
  advanceStanceWeight,
  targetStanceWeight,
} from '@skelly/engine/internal/core/actorPose.ts';
import { posedHumanoidRegionBoxes } from '@skelly/engine/internal/core/actorRegions.ts';
import { Inventory } from '@skelly/engine/inventory';
import {
  actorPoseInputFor,
  clampJointAngles,
  type HumanoidHitRegion,
  IDENTITY_M,
  jointAngles,
  posedActor,
} from '@skelly/engine/pose';
import type { Actor } from '@skelly/engine/sim';
import { makeScale, type Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { ActorSystem } from './actorSystemFixture.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { dayStateAtHour } from './dayPhaseFixture.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { FISTS_MELEE } from './fixtures/unarmed.ts';
import { MobActorMeshes } from './mobActorsFixture.ts';
import { physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';

const registry = baseRegistry();
const SHAMBLER = registry.actors.get('shambler')!;
const FIGURES = stackActorFigureFiles(registry);
const SCALE = makeScale(0.5);
const BLOCK_SIZE = SCALE.blockSize;
const POSE_SCENE = { blockSize: BLOCK_SIZE, actorFigureFiles: FIGURES };
const FLOOR = (_x: number, y: number) => y === 0;

const livePoseActor = (type = SHAMBLER, equipment?: { inventory: Inventory; mix: string }) => {
  let target: Vec3 = [100, 1, 100];
  let damage = 0;
  const system = new ActorSystem({
    ...(equipment && { inventory: equipment.inventory }),
    tuning: TEST_SENSE_TUNING,
    isOpaque: FLOOR,
    player: () => ({
      pos: target,
      facing: [0, 0, 1],
      movement: 'still',
      lit: false,
      lightSeenFrom: 40,
      eyeHeightMetres: 1.3,
      chestHeightMetres: FIXTURE_CHEST_METRES,
    }),
    isSolid: FLOOR,
    dayPhase: () => dayStateAtHour(12),
    blockSize: BLOCK_SIZE,
    physics: physicsFor(SCALE),
    hurtPlayer: (blow) => {
      damage += blow.damage;
    },
    actorFigureFiles: FIGURES,
  });
  const id = system.add(type, [2, 1, 3], [0, 0, -1], equipment?.mix);
  const actor = system.store.get(id)!;
  return {
    system,
    id,
    actor,
    damage: () => damage,
    approach: (distance = 1.2) => {
      target = [actor.body.pos[0] + actor.facing[0] * distance, 2, actor.body.pos[2] + actor.facing[2] * distance];
    },
  };
};

const booted = (type: Actor['type'], soleLift?: number) => {
  const outfit = { id: 'fixture_boots', worn: { feet: { item: 'rubber_boots' } } };
  const mix = { id: 'fixture_mix', entries: [{ outfit: outfit.id, weight: 1 }] };
  const models = new Map(registry.models);
  if (soleLift !== undefined) {
    const model = models.get('rubber_boots_worn_foot')!;
    models.set(model.id, { ...model, soleLift });
  }
  const inventory = new Inventory({
    ...registry,
    models,
    actorOutfits: new Map([[outfit.id, outfit]]),
    outfitMixes: new Map([[mix.id, mix]]),
  });
  const live = livePoseActor(type, { inventory, mix: mix.id });
  const scene = { ...POSE_SCENE, registry: inventory.registry };
  return { ...live, scene, inventory };
};

const startTurnedAttack = () => {
  const live = livePoseActor();
  live.system.tick(1 / 20);
  live.approach();
  live.system.tick(1 / 6000);
  return live;
};

const rendererFor = (actor: Actor, inventory?: Inventory) =>
  new MobActorMeshes(BLOCK_SIZE, 4, {
    ...(inventory && {
      wardrobe: {
        inventory,
        models: { version: 0, has: () => false, part: () => undefined, partLook: () => undefined },
      },
    }),
    actors: new Map([[actor.type.id, { ...actor.type, figureSeeds: [actor.figureSeed] }]]),
    actorFigureFiles: FIGURES,
  });

const offsetForBox = ({
  renderer,
  id,
  region,
  box,
  body,
}: {
  renderer: MobActorMeshes;
  id: number;
  region: HumanoidHitRegion;
  box: { bone: string; center: Vec3; rotation: readonly number[] };
  body: ActorBody;
}) => {
  const matrix = renderer.boneMatrix(id, box.bone)!;
  const local = body.boxes![region]!.find((candidate) => candidate.bone === box.bone)!.center;
  const world = [0, 1, 2].map(
    (axis) =>
      matrix[axis * 4]! * local[0]! +
      matrix[axis * 4 + 1]! * local[1]! +
      matrix[axis * 4 + 2]! * local[2]! +
      matrix[axis * 4 + 3]!,
  );
  const deltaCm = Math.hypot(...world.map((value, axis) => value - box.center[axis]! * BLOCK_SIZE)) * 100;
  const rendererRotation = [
    matrix[0]!,
    matrix[1]!,
    matrix[2]!,
    matrix[4]!,
    matrix[5]!,
    matrix[6]!,
    matrix[8]!,
    matrix[9]!,
    matrix[10]!,
  ];
  const dot = rendererRotation.reduce((sum, value, index) => sum + value * box.rotation[index]!, 0);
  const rotationDeltaDeg = (Math.acos(Math.max(-1, Math.min(1, (dot - 1) / 2))) * 180) / Math.PI;
  return {
    bone: box.bone,
    centreCm: deltaCm,
    renderCentreCm: world.map((value) => value * 100),
    hitCentreCm: box.center.map((value) => value * BLOCK_SIZE * 100),
    rotationDeltaDeg,
  };
};

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: independently aggregates position and orientation maxima.
const maxOffset = (renderer: MobActorMeshes, id: number, actor: Actor) => {
  const input = actorPoseInputFor(actor, id, POSE_SCENE);
  const { body } = input.figure;
  const hit = posedHumanoidRegionBoxes(input);
  let worst = {
    bone: '',
    centreCm: 0,
    renderCentreCm: [] as number[],
    hitCentreCm: [] as number[],
    rotationDeltaDeg: 0,
  };
  let worstHead = { ...worst };
  let worstRotation = { ...worst };
  let worstHeadRotation = { ...worst };
  for (const [regionName, boxes] of Object.entries(hit)) {
    const region = regionName as HumanoidHitRegion;
    for (const box of boxes) {
      const current = offsetForBox({ renderer, id, region, box, body });
      if (current.centreCm > worst.centreCm) {
        worst = current;
      }
      if (region === 'head' && current.centreCm > worstHead.centreCm) {
        worstHead = current;
      }
      if (current.rotationDeltaDeg > worstRotation.rotationDeltaDeg) {
        worstRotation = current;
      }
      if (region === 'head' && current.rotationDeltaDeg > worstHeadRotation.rotationDeltaDeg) {
        worstHeadRotation = current;
      }
    }
  }
  return { worst, worstHead, worstRotation, worstHeadRotation };
};

describe('rendered and hit shambler poses', () => {
  it('accepts a raised head at its packed height without moving the locomotion body', () => {
    // Exaggerate the fitted extension so the query clears the bare body's preliminary bound.
    const { system, id, actor, scene, inventory } = booted(SHAMBLER, 0.6);
    expect(actor.worn.feet).toBeDefined();
    const bare = livePoseActor();
    const input = actorPoseInputFor(actor, id, scene);
    expect(input.position[1]).toBeGreaterThan(bare.actor.body.pos[1]);
    const box = posedHumanoidRegionBoxes(input).head.find(({ bone }) => bone === 'head')!;
    const [x, y, z] = box.center;
    const { pos, height, halfWidth, halfDepth } = bare.actor.body;
    const bareRadius = Math.max(1, Math.hypot(halfWidth, halfDepth ?? halfWidth) * BLOCK_SIZE);
    expect((y - pos[1] - height / 2) * BLOCK_SIZE).toBeGreaterThan(bareRadius);
    const renderer = rendererFor(actor, inventory);
    try {
      renderer.sync(system.store, 0, 1);
      const offset = offsetForBox({ renderer, id, region: 'head', box, body: input.figure.body });
      expect(offset.centreCm).toBeLessThan(0.001);
      expect(actor.body.pos).toEqual(bare.actor.body.pos);
      expect(system.aimAt([x, y, z - 2], [0, 0, 1], FISTS_MELEE)).toMatchObject({ id, region: 'head' });
    } finally {
      renderer.dispose();
    }
  });

  it('matches a frozen lunge pose after windup cancellation', () => {
    const { system, id, actor, damage } = startTurnedAttack();
    expect(actor.attackWindup).toBeGreaterThan(0);
    expect(actor.attackWait).toBeGreaterThan(0);
    const renderer = rendererFor(actor);
    try {
      renderer.sync(system.store, 0, 1);
      const wait = actor.attackWait;
      system.setFrozen(true);
      expect(actor.attackWindup).toBe(0);
      expect(actor.attackWait).toBe(wait);
      const frozen = system.snapshotState();
      system.tick(SHAMBLER.attack!.windupSimSeconds + SHAMBLER.attack!.cooldownSimSeconds);
      expect(system.snapshotState()).toEqual(frozen);
      expect(damage()).toBe(0);
      renderer.sync(system.store, 0, 1, true);
      const mismatch = maxOffset(renderer, id, actor);
      expect(mismatch.worst.centreCm).toBeLessThan(0.001);
      expect(mismatch.worstRotation.rotationDeltaDeg).toBeLessThan(0.1);
      expect(mismatch.worstHead.centreCm).toBeLessThan(0.001);
      expect(mismatch.worstHeadRotation.rotationDeltaDeg).toBeLessThan(0.1);
    } finally {
      renderer.dispose();
    }
  });

  it.each(['runner', 'crawler'] as const)('keeps rendered %s gait and flinch aligned with hit regions', (model) => {
    const { system, id, actor, approach } = livePoseActor(registry.actors.get(model)!);
    approach(10);
    for (let tick = 0; tick < 60 && actor.gaitPhase === 0; tick++) {
      system.tick(1 / 60);
    }
    expect(actor.agent!.mode).toBe('chase');
    const head = posedHumanoidRegionBoxes(actorPoseInputFor(actor, id, POSE_SCENE)).head.find(
      (box) => box.bone === 'head',
    )!.center;
    expect(system.swing([head[0], head[1] + 1, head[2] - 1.5], [0, -1, 1.5], { ...FISTS_MELEE, damage: 1 })).toBe(id);
    expect(actor.hitFlinchTime).toBe(0);
    const struck = actorPoseInputFor(actor, id, POSE_SCENE);
    const flinchDuration = actorHitFlinchDuration(struck.crawling ? 'legless-humanoid' : struck.model!, struck.figure);
    system.tick(flinchDuration / 4);
    expect(actor.gaitPhase).toBeGreaterThan(0);
    expect(actor.hitFlinchTime).toBeGreaterThan(0);
    system.setFrozen(true);
    const input = actorPoseInputFor(actor, id, POSE_SCENE);
    const { hitFlinchTime: _flinch, ...baseInput } = input;
    const flinched = posedActor(input);
    const basePose = posedActor(baseInput);
    const recovered = posedActor({ ...input, hitFlinchTime: flinchDuration });
    expect(flinched.pose.rotations.head).not.toEqual(basePose.pose.rotations.head);
    // A recovered flinch may leave a zero angle signed by its side; -0 turns a bone exactly as 0 does.
    const unsigned = (transforms: typeof basePose.transforms) =>
      new Map([...transforms].map(([bone, { r, t }]) => [bone, { r: r.map((v) => v + 0), t: t.map((v) => v + 0) }]));
    expect(unsigned(recovered.transforms)).toEqual(unsigned(basePose.transforms));

    const renderer = rendererFor(actor);
    try {
      renderer.sync(system.store, 0, 1, true);
      const mismatch = maxOffset(renderer, id, actor);
      expect(mismatch.worst.centreCm).toBeLessThan(0.001);
      expect(mismatch.worstRotation.rotationDeltaDeg).toBeLessThan(0.1);
      expect(mismatch.worstHead.centreCm).toBeLessThan(0.001);
      expect(mismatch.worstHeadRotation.rotationDeltaDeg).toBeLessThan(0.1);
    } finally {
      renderer.dispose();
    }
  });

  it('targets aggravated stance while chasing, winding up, and during the attack clip', () => {
    const system = new ActorSystem({
      tuning: TEST_SENSE_TUNING,
      isOpaque: FLOOR,
      player: () => ({
        pos: [100, 1, 100],
        facing: [0, 0, -1],
        movement: 'still',
        lit: false,
        lightSeenFrom: 40,
        eyeHeightMetres: 1.3,
        chestHeightMetres: FIXTURE_CHEST_METRES,
      }),
      isSolid: FLOOR,
      dayPhase: () => dayStateAtHour(12),
      blockSize: BLOCK_SIZE,
      physics: physicsFor(SCALE),
      hurtPlayer: () => undefined,
      actorFigureFiles: FIGURES,
    });
    const id = system.add(SHAMBLER, [2, 1, 3], [0, 0, -1]);
    const input = actorPoseInputFor(system.store.get(id)!, id, POSE_SCENE);
    expect(targetStanceWeight({ ...input, chasing: true })).toBe(1);
    expect(targetStanceWeight({ ...input, chasing: false, attackWindup: 0.2 })).toBe(1);
    expect(targetStanceWeight({ ...input, chasing: false, attackWait: 0.8 })).toBe(1);
    expect(targetStanceWeight({ ...input, chasing: false, attackWindup: 0, attackWait: 0 })).toBe(0);
  });

  it('cross-fades stance monotonically without overshoot', () => {
    const current = 0.9;
    const advanced = advanceStanceWeight(current, 1, 1 / 60);
    expect(advanced).toBeGreaterThan(current);
    expect(advanced).toBeLessThanOrEqual(1);
    expect(advanceStanceWeight(1, 1, 1 / 60)).toBe(1);
    expect(advanceStanceWeight(0, 0, 1 / 60)).toBe(0);
    expect(advanceStanceWeight(0, 1, 0)).toBe(0);
  });

  it('blends slack and aggravated idle poses and initializes a newly tracked chase as aggravated', () => {
    const system = new ActorSystem({
      tuning: TEST_SENSE_TUNING,
      isOpaque: FLOOR,
      player: () => ({
        pos: [100, 1, 100],
        facing: [0, 0, -1],
        movement: 'still',
        lit: false,
        lightSeenFrom: 40,
        eyeHeightMetres: 1.3,
        chestHeightMetres: FIXTURE_CHEST_METRES,
      }),
      isSolid: FLOOR,
      dayPhase: () => dayStateAtHour(12),
      blockSize: BLOCK_SIZE,
      physics: physicsFor(SCALE),
      hurtPlayer: () => undefined,
      actorFigureFiles: FIGURES,
    });
    const id = system.add(SHAMBLER, [2, 1, 3], [0, 0, -1]);
    const actor = system.store.get(id)!;
    const input = actorPoseInputFor(actor, id, POSE_SCENE);
    const { stanceWeight: _savedStanceWeight, ...legacyInput } = input;
    const untrackedChase = posedActor({ ...legacyInput, chasing: true });
    const trackedChase = posedActor({ ...input, chasing: true, stanceWeight: 1 });
    expect(untrackedChase.pose).toEqual(trackedChase.pose);
    const slack = posedActor({ ...input, stanceWeight: 0 }).pose;
    const midpoint = posedActor({ ...input, stanceWeight: 0.5 }).pose;
    const aggravated = posedActor({ ...input, stanceWeight: 1 }).pose;
    expect(midpoint.rotations.chest).not.toEqual(slack.rotations.chest);
    expect(midpoint.rotations.chest).not.toEqual(aggravated.rotations.chest);

    const freshSystem = new ActorSystem({
      tuning: TEST_SENSE_TUNING,
      isOpaque: FLOOR,
      player: () => ({
        pos: [2, 1, 1],
        facing: [0, 0, 1],
        movement: 'still',
        lit: false,
        lightSeenFrom: 40,
        eyeHeightMetres: 1.3,
        chestHeightMetres: FIXTURE_CHEST_METRES,
      }),
      isSolid: FLOOR,
      dayPhase: () => dayStateAtHour(12),
      blockSize: BLOCK_SIZE,
      physics: physicsFor(SCALE),
      hurtPlayer: () => undefined,
      actorFigureFiles: FIGURES,
    });
    const freshId = freshSystem.add(SHAMBLER, [2, 1, 3], [0, 0, -1]);
    const freshActor = freshSystem.store.get(freshId)!;
    expect(freshActor.stanceWeight).toBeUndefined();
    freshSystem.tick(1 / 20);
    expect(freshActor.agent!.mode).toBe('chase');
    expect(freshActor.stanceWeight).toBe(1);
  });
});

describe('shared acid pose', () => {
  it('keeps sole support until both boot carriers are hidden by leg cuts', () => {
    const { system, id, actor, scene } = booted(registry.actors.get('acid_zombie')!);
    const lift = () => actorRootLiftMetres(actor, scene) - (actor.stepOffset ?? 0);
    expect(lift()).toBeGreaterThan(0);
    for (const region of ['leftLeg', 'rightLeg'] as const) {
      const boxes = posedHumanoidRegionBoxes(actorPoseInputFor(actor, id, scene));
      const box = boxes[region][0]!;
      expect(system.swing(box.center, [0, 0, 1], { ...FISTS_MELEE, damage: 10_000 })).toBe(id);
      expect(actor.regions[region]).toBe(0);
      expect(actor.worn.feet).toBeDefined();
      expect(lift() > 0).toBe(region === 'leftLeg');
    }
  });

  it('keeps a wandering head turn inside every framed joint limit without a hit reaction', () => {
    const acid = registry.actors.get('acid_zombie')!;
    // Just inside the half-arc a wandering acid zombie can pick for its head.
    const reachable = ((acid.agent!.wander.headLookArcDegrees / 2 - 1) * Math.PI) / 180;
    for (const headYaw of [reachable, -reachable]) {
      const posed = posedActor({
        seed: 1,
        figure: actorFigure(FIGURES, acid, 1),
        model: 'acid',
        position: [0, 0, 0],
        facing: [0, 0, -1],
        headYaw,
        gaitPhase: 0,
        speed: 0,
        chasing: false,
        attackWindup: 0,
        attackWindupSeconds: acid.attack!.windupSimSeconds,
        severed: [],
        blockSize: BLOCK_SIZE,
      });
      const framed = posed.bones.filter((bone) => bone.frame && bone.limits);
      expect(framed.length).toBeGreaterThan(0);
      for (const bone of framed) {
        const angles = jointAngles(bone, posed.pose.rotations[bone.id] ?? IDENTITY_M);
        const clamped = clampJointAngles(bone, angles);
        expect(angles, `${bone.id} at ${headYaw}`).toEqual(clamped.map((value) => expect.closeTo(value, 6)));
      }
    }
  });
});
