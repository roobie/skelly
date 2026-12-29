import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ActorDef } from '@skelly/engine/content';
import { actionText } from '@skelly/engine/input';
import { posedHumanoidRegionBoxes } from '@skelly/engine/internal/core/actorRegions.ts';
// biome-ignore lint/performance/noNamespaceImport: The spy observes the PlayerSense delivered to actor perception.
import * as perception from '@skelly/engine/internal/core/agentPerception.ts';
import { breathSteadying } from '@skelly/engine/internal/core/aim.ts';
import {
  firearmStanceEffects,
  firearmsSkillEffects,
  longGunTuning,
} from '@skelly/engine/internal/core/firearmsSkill.ts';
// biome-ignore lint/performance/noNamespaceImport: The spy observes the session's collision pose solves.
import * as leanCollision from '@skelly/engine/internal/core/leanCollision.ts';
import { RampGround } from '@skelly/engine/internal/core/rampGround.ts';
import { slopeRiseAt } from '@skelly/engine/internal/core/rampSurface.ts';
import { bodyDistance } from '@skelly/engine/internal/core/reach.ts';
import type { SiteLayoutDef } from '@skelly/engine/internal/core/schema.ts';
import { SKILL_LEVEL_MAX } from '@skelly/engine/internal/core/skillLevels.ts';
import {
  firearmShotPracticeSkill,
  firearmSteadinessSkill,
  skillActivityPractice,
} from '@skelly/engine/internal/core/skillTraining.ts';
import { compileTemplate, placedBlockAt } from '@skelly/engine/internal/core/templates.ts';
import { DOOR_ACTION } from '@skelly/engine/internal/game/doorAction.ts';
import type { ResolvedFirearmTrajectory } from '@skelly/engine/internal/game/session.ts';
import { dropTarget } from '@skelly/engine/inventory';
import {
  actorPoseInputFor,
  blendHeldFirearmTransforms,
  heldFirearmTransform,
  NEUTRAL_AIM,
  playerAdsPose,
  playerEyePosition,
  playerLookPose,
} from '@skelly/engine/pose';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { createSession, IDLE, PHYSICS_RATE } from '@skelly/engine/session';
import { type Actor, type EntityId, firearmsCombatTuning, practiceForNextLevel, reachTuning } from '@skelly/engine/sim';
import { BLOCK_SIZE, footprint, makeScale, type Placement, type SolidAt, type Vec3, World } from '@skelly/engine/world';
import { type ModelLibrary, PlayerMeshes } from '@skelly/presentation/render';
import { contentLookup } from '@skelly/presentation/ui';
import { describe, expect, it, vi } from 'vitest';
import { stepNoclip } from '../src/debug/noclip.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry, baseRegistryWith } from './baseRegistry.ts';
import { loadFigureModels } from './figureModels.ts';
import { bodyStrikeClass, withMeleeClasses } from './fixtures/bodyStrike.ts';
import { fixtureReentry } from './fixtures/debugStarts.ts';
import { skilledAt, skilledIn } from './fixtures/skilled.ts';
import { SOLE_LIFTS, SOLED_BOOTS, soledFootwearRegistry } from './fixtures/soledFootwear.ts';
import { FISTS_MELEE } from './fixtures/unarmed.ts';
import { type MoveIntent, PLAYER, physicsFor, type StanceToggle } from './playerFixture.ts';
import { chargedRifle } from './rifleFixture.ts';
import { encodeFixture, formatVersion } from './snapshotTestSupport.ts';

const BASE = 'mods/skelly.deadvox.scenario.playtest';
// Non-timing movement cases use the supported zero-duration content contract.
const registry = baseRegistryWith([
  {
    source: 'fixture-instant-stance',
    data: {
      player: [
        {
          ...baseRegistry().player.get('player')!,
          stanceChange: PLAYER.stanceChange,
        },
      ],
    },
  },
]);
const [FIREARM_TYPE] = [...registry.items].find(([, def]) => def.firearm)!;
const [DOOR_TYPE] = [...registry.furniture].find(([, def]) => def.door && !def.door.hatch)!;

const FLAT: SolidAt = (_x, y) => y === 0;

const makeRuntime = ({
  isSolid = FLAT,
  spawn = [0, 1, 0] as Vec3,
  yaw = 0,
  seed = 73,
  restore = undefined as Readonly<SaveSnapshot> | undefined,
  content = registry,
  world = new World(),
} = {}) => {
  const scale = makeScale(0.5);
  let intent: MoveIntent = { ...IDLE };
  let stanceToggle: StanceToggle | undefined;
  let readyHeld = false;
  let ads = false;
  let pitch = 0;
  let noclip = false;
  const footfalls: string[] = [];
  const notices = vi.fn();
  const refusals: string[] = [];
  const trajectories: ResolvedFirearmTrajectory[] = [];
  const session = createSession({
    registry: content,
    actorFigureFiles: stackActorFigureFiles(content),
    ...(restore ? { restore } : {}),
    world,
    isSolid,
    isOpaque: isSolid,
    scale,
    seed,
    start: 43_200,
    spawn,
    ready: () => true,
    debug: () => ({ noclip, stepNoclip: (step) => stepNoclip(step, PLAYER) }),
    onFirearmTrajectory: (trajectory) => {
      trajectories.push(trajectory);
    },
    controls: {
      active: () => true,
      intent: () => intent,
      readyHeld: () => readyHeld,
      aimingDownSights: () => ads,
      consumeStanceToggle: () => {
        const pressed = stanceToggle;
        stanceToggle = undefined;
        return pressed;
      },
      yaw: () => yaw,
      pitch: () => pitch,
      walking: () => intent.walk,
      descending: () => false,
    },
    audio: {
      play: ({ event }) => {
        if (event.startsWith('footstep_')) {
          footfalls.push(event);
        }
      },
    },
    notice: notices,
    refusal: (text) => {
      refusals.push(text);
    },
    onRead: () => undefined,
  });
  const advance = (frames: number) => {
    for (let i = 0; i < frames; i++) {
      session.frame(1 / PHYSICS_RATE);
    }
  };
  return {
    session,
    get footfallCount() {
      return footfalls.length;
    },
    refusals,
    notices,
    trajectories,
    advance,
    setNoclip: (value: boolean) => {
      noclip = value;
    },
    setIntent: (next: MoveIntent) => {
      intent = next;
    },
    toggleCrouch: () => {
      stanceToggle = 'crouch';
    },
    toggleProne: () => {
      stanceToggle = 'prone';
    },
    setYaw: (value: number) => {
      yaw = value;
    },
    setPitch: (value: number) => {
      pitch = value;
    },
    setAds: (value: boolean) => {
      ads = value;
    },
    setReadyHeld: (value: boolean) => {
      readyHeld = value;
    },
  };
};

describe('water crossing', () => {
  const surface = 8;
  const depth = (x: number) => Math.max(0, Math.min(5, Math.ceil(x / 2), Math.ceil((32 - x) / 2)));
  const ballast = 'crossing_ballast';
  const float = 'crossing_float';
  // Either load alone, at its class's lift, pulls or holds up half again the most a swimmer can bear.
  const loadGrams = 3 * PLAYER.swim.pullLimitGrams;
  const limit = 'crossing_limit';
  const load = (id: string, name: string, buoyancy: string, weight = loadGrams) => ({
    id,
    workInProgress: false,
    name,
    size: [1, 1],
    category: 'tool',
    buoyancy,
    weight,
  });
  const content = baseRegistryWith([
    {
      source: 'crossing',
      data: {
        buoyancyClasses: [
          { id: 'crossing_dense', liftPerGram: -0.5 },
          { id: 'crossing_buoyant', liftPerGram: 0.5 },
        ],
        items: [
          load(ballast, 'Ballast', 'crossing_dense'),
          load(float, 'Float', 'crossing_buoyant'),
          // At the dense class's lift this pulls exactly the most a swimmer can bear.
          load(limit, 'Limit', 'crossing_dense', 2 * PLAYER.swim.pullLimitGrams),
        ],
      },
    },
  ]);
  const crossing = (carried?: string, restore?: SaveSnapshot, startX = 0) => {
    const world = new World();
    for (let x = 1; !restore && x < 32; x++) {
      for (let y = surface - depth(x); y < surface; y++) {
        world.setBlock(x, y, 0, content.blockIds.get('water')!);
      }
    }
    const runtime = makeRuntime({
      world,
      content,
      restore,
      spawn: [startX + 0.5, surface - depth(startX), 0.5],
      isSolid: (x, y) => y < surface - depth(x),
    });
    const { inventory, body } = runtime.session;
    if (carried && !restore) {
      const pack = inventory.create('hiking_backpack');
      if (
        !(
          inventory.add(pack, { kind: 'worn' }) &&
          inventory.add(inventory.create(carried), { kind: 'pocket', owner: pack, pocket: 0 })
        )
      ) {
        throw new Error('Failed to equip crossing ballast');
      }
    }
    const travel = (right: number, done: () => boolean) => {
      runtime.setIntent({ ...IDLE, right });
      for (let frame = 0; frame < 60 * PHYSICS_RATE && !done(); frame++) {
        runtime.advance(1);
      }
      if (!done()) {
        throw new Error(`Crossing stalled at ${body.pos}`);
      }
    };
    return { ...runtime, body, travel };
  };

  it('steps from the last wet cell onto the foot of a rising bank', () => {
    const world = new World();
    const grass = content.blockIds.get('grass')!;
    const water = content.blockIds.get('water')!;
    for (let x = -6; x <= 6; x++) {
      for (let z = -4; z <= 4; z++) {
        world.setBlock(x, 0, z, grass);
        world.setBlock(x, 1, z, x < 0 ? water : grass);
        if (x >= 2) {
          world.setBlock(x, 2, z, grass);
        }
      }
    }
    const isSolid: SolidAt = (x, y, z) => content.blocks[world.getBlock(x, y, z)]!.solid;
    const r = makeRuntime({ world, content, isSolid, spawn: [-2, 1, 0.5] });
    r.setIntent({ ...IDLE, right: 1 });
    r.advance(PHYSICS_RATE);
    expect(r.session.body.pos[0]).toBeGreaterThan(2);
  });

  it('leaves noclip ascent and warnings independent of a submerged load', () => {
    const r = crossing(ballast, undefined, 3);
    const [, before] = r.body.pos;
    r.setNoclip(true);
    r.setIntent({ ...IDLE, jump: true });
    r.advance(2);
    expect(r.body.pos[1]).toBeGreaterThan(before);
    expect(r.notices).not.toHaveBeenCalled();
  });

  it('warns once on the shelf for each overloaded character, even on immediate replacement', () => {
    const r = crossing(ballast, undefined, 1);
    r.advance(3);
    expect(r.notices).toHaveBeenCalledTimes(1);
    const { session } = r;
    session.sim.hurt(session.sim.body.health, 'fixture');
    session.replaceControlledCharacter({
      handedness: 'right',
      spawn: [3.5, surface - depth(3), 0.5],
      start: {
        ...fixtureReentry(),
        kit: [{ id: 'load', item: ballast, destination: { kind: 'hand', role: 'dominant' } }],
      },
    });
    r.notices.mockClear();
    r.advance(3);
    expect(r.notices).toHaveBeenCalledTimes(1);
  });

  it('slows through the shelf, rejects sprint and jump, swims with eyes clear and climbs out on the far bank', () => {
    const r = crossing();
    r.travel(1, () => r.body.pos[0] > 2);
    r.setIntent({ ...IDLE, right: 1, sprint: true, jump: true });
    r.advance(2);
    expect(r.session.sprinting).toBe(false);
    expect(r.body.vel[1]).toBeLessThanOrEqual(0);
    const [wading] = r.body.vel;
    r.travel(1, () => r.body.pos[0] > 13);
    expect(r.body.vel[0]).toBeLessThan(wading);
    expect(r.body.onGround).toBe(false);
    expect(r.body.pos[1]).toBeLessThan(surface);
    expect(r.body.pos[1] + r.session.playerEyeHeightMetres / BLOCK_SIZE).toBeGreaterThan(surface);
    r.travel(1, () => r.body.pos[0] > 33);
    expect(r.body.onGround).toBe(true);
    expect(r.body.vel[0]).toBeGreaterThan(wading);
  });

  it.each(['descending', 'settled'])('retreats with every item while %s, including across a save', (phase) => {
    const r = crossing(ballast);
    r.travel(
      1,
      () =>
        r.body.pos[0] > 9 &&
        (phase === 'settled' ? r.body.onGround && r.body.pos[1] < surface - 4 : !r.body.onGround && r.body.vel[1] < 0),
    );
    if (phase === 'settled') {
      const { inventory } = r.session;
      const pack = inventory.worn.back!;
      for (let i = 0; i < 100; i++) {
        const drop = dropTarget(inventory, pack, r.session.feet());
        if (!drop.plan.ok) {
          break;
        }
        expect(inventory.add(inventory.create(pack.type), drop.target)).toBe(true);
      }
      const refused = dropTarget(inventory, pack, r.session.feet());
      expect(refused.plan.ok).toBe(false);
      expect(inventory.move(pack, refused.target).ok).toBe(false);
      r.setIntent(IDLE);
      r.advance(10);
      expect(r.body.onGround).toBe(true);
      expect(inventory.worn.back).toBe(pack);
    }
    const saved = r.session.snapshot({ worldId: 'lake', characterId: 'swimmer' });
    const resumed = crossing(ballast, structuredClone(saved));
    resumed.session.sim.paused = false;
    const weight = r.session.inventory.carriedWeight();
    for (const run of [r, resumed]) {
      run.travel(-1, () => run.body.pos[0] < 0);
      expect(run.session.inventory.carriedWeight()).toBe(weight);
      expect(run.body.onGround).toBe(true);
    }
    expect(resumed.body.pos).toEqual(r.body.pos);
  });

  it('rises from the bed when a completed drop removes the nested load', () => {
    const r = crossing(ballast);
    r.travel(1, () => r.body.pos[0] > 13 && r.body.onGround);
    expect(r.body.pos[1] + r.body.height).toBeLessThan(surface);
    const { inventory } = r.session;
    const pack = inventory.worn.back!;
    const drop = dropTarget(inventory, pack, r.session.feet());
    expect(drop.plan.ok && inventory.move(pack, drop.target).ok).toBe(true);
    r.setIntent(IDLE);
    r.advance(5);
    expect(r.body.vel[1]).toBeGreaterThan(0);
    const saved = r.session.snapshot({ worldId: 'lake', characterId: 'swimmer' });
    const resumed = crossing(undefined, structuredClone(saved));
    resumed.session.sim.paused = false;
    for (const run of [r, resumed]) {
      run.travel(0, () => run.body.pos[1] + run.session.playerEyeHeightMetres / BLOCK_SIZE > surface);
      expect(run.body.onGround).toBe(false);
    }
    expect(resumed.body.pos).toEqual(r.body.pos);
  });

  it('sinks under dense gear but swims under buoyant gear of the same weight', () => {
    const [dense, buoyant] = [ballast, float].map((carried) => {
      const r = crossing(carried);
      r.travel(1, () => r.body.pos[0] > 13);
      r.setIntent(IDLE);
      r.advance(5);
      const eye = r.body.pos[1] + r.session.playerEyeHeightMetres / BLOCK_SIZE;
      return { grams: r.session.inventory.carriedWeight(), eyeClear: eye > surface, onBed: r.body.onGround };
    });
    expect(buoyant!.grams).toBe(dense!.grams);
    expect(dense).toMatchObject({ eyeClear: false, onBed: true });
    expect(buoyant).toMatchObject({ eyeClear: true, onBed: false });
  });

  it('swims while gear pulls exactly the bearable limit', () => {
    const r = crossing();
    const { inventory } = r.session;
    expect(inventory.add(inventory.create(limit), { kind: 'hand', side: 'right' })).toBe(true);
    expect(-inventory.carriedLift()).toBe(PLAYER.swim.pullLimitGrams);
    r.travel(1, () => r.body.pos[0] > 13);
    r.setIntent(IDLE);
    r.advance(5);
    expect(r.body.pos[1] + r.session.playerEyeHeightMetres / BLOCK_SIZE).toBeGreaterThan(surface);
    expect(r.body.onGround).toBe(false);
  });
});

describe('long-gun skill ownership', () => {
  const combatId = 'firearms_combat';
  const snipingId = 'fixture_precision';
  const gunId = 'fixture_training_long_gun';
  const combat = registry.skills.get(combatId)!;
  const longGunRole = firearmsCombatTuning(registry).longGunSteadinessRole!;
  const content = baseRegistryWith([
    {
      source: 'fixture-sniping',
      data: {
        // Fixture timing puts the novice raise above the ADS maximum, so the clamp bites,
        // but the trained raise below it, so ADS follows the skill-scaled raise instead.
        combatPolicy: [...registry.combatPolicy.values()].map((policy) => ({
          ...policy,
          firearms: {
            ...policy.firearms!,
            raiseSimSeconds: 0.6,
            adsAcquisitionMaximumSimSeconds: 0.45,
            skills: { ...policy.firearms!.skills, raise: { firearmsCombat: { expert: 0.5, halfLifeLevels: 5 } } },
          },
        })),
        skills: [
          combat,
          { ...[...registry.skills.values()].find((skill) => skill.capability === longGunRole)!, id: snipingId },
        ],
        items: [true, false].map((twoHanded) => ({
          ...registry.items.get('rifle_assault')!,
          id: twoHanded ? gunId : 'fixture_training_handgun',
          twoHanded,
          firearm: {
            ...registry.items.get('rifle_assault')!.firearm!,
            dispersionRadians: 0,
          },
        })),
      },
    },
  ]);
  content.skills.delete([...registry.skills.values()].find((skill) => skill.capability === longGunRole)!.id);
  /** The fixture's own firearms timing; assertions read it, so production retuning cannot break them. */
  const tuning = firearmsCombatTuning(content);
  const equip = (runtime: ReturnType<typeof makeRuntime>, type = gunId) => {
    const { session } = runtime;
    return chargedRifle(session.inventory, session.queue, session.firearms, { type, magazines: session.magazines })
      .rifle;
  };
  const train = (runtime: ReturnType<typeof makeRuntime>, id: string) => {
    const actor = runtime.session.character;
    while (actor.skills[id]! < SKILL_LEVEL_MAX) {
      actor.awardPractice(id, practiceForNextLevel(content, actor.skills[id]!), SKILL_LEVEL_MAX);
    }
  };
  /** Advances simulation frames until the held firearm's ADS acquisition completes; returns the frames spent. */
  const acquireAds = (runtime: ReturnType<typeof makeRuntime>): number => {
    const uid = runtime.session.inventory.hands.right?.uid;
    if (uid === undefined) {
      throw new Error('No held firearm to acquire ADS');
    }
    let frames = 0;
    while (!runtime.session.firearms.isAdsAcquired(uid)) {
      runtime.advance(1);
      frames += 1;
      if (frames > 3600) {
        throw new Error('ADS acquisition did not complete');
      }
    }
    return frames;
  };

  it('selects a renamed content skill by long-gun classification, not optics or item identity', () => {
    const gun = content.items.get(gunId)!;
    expect(firearmSteadinessSkill(content, gun)).toBe(snipingId);
    expect(firearmSteadinessSkill(content, { ...gun, twoHanded: false })).toBe(combatId);
    const { firearm: _firearm, ...tool } = gun;
    expect(firearmSteadinessSkill(content, { ...tool, twoHanded: true })).toBe(combatId);
    expect(firearmShotPracticeSkill(content, gun, false)).toBe(combatId);
    expect(firearmShotPracticeSkill(content, gun, true)).toBe(snipingId);
    expect(firearmShotPracticeSkill(content, { ...gun, twoHanded: false }, true)).toBe(combatId);
  });

  it.each([gunId, 'fixture_training_handgun'])(
    'selects independent steadiness and recoil owners for %s without resampling drift',
    (type) => {
      const measure = (combatExpert: boolean, snipingExpert: boolean) => {
        const runtime = makeRuntime({ content });
        equip(runtime, type);
        if (combatExpert) {
          train(runtime, combatId);
        }
        if (snipingExpert) {
          train(runtime, snipingId);
        }
        runtime.setReadyHeld(true);
        runtime.advance(90);
        runtime.setAds(true);
        acquireAds(runtime);
        runtime.setIntent({ ...IDLE, sprint: true });
        runtime.setYaw(0.2);
        const advance = vi.spyOn(runtime.session.aim, 'advance');
        runtime.advance(1);
        const [step] = advance.mock.calls.at(-1)!;
        advance.mockRestore();
        expect(runtime.session.aim.snapshotState().breath.held).toBe(true);
        return { runtime, step };
      };
      const novice = measure(false, false);
      const handler = measure(true, false);
      const sniper = measure(false, true);
      const steadyExpert = type === gunId ? sniper : handler;
      const otherExpert = type === gunId ? handler : sniper;
      expect(otherExpert.step.variance).toBe(novice.step.variance);
      expect(otherExpert.step.breath!.steadying).toBe(novice.step.breath!.steadying);
      expect(steadyExpert.step.variance).toBeLessThan(novice.step.variance);
      expect(steadyExpert.step.breath!.steadying).toBeGreaterThan(novice.step.breath!.steadying);
      expect(handler.step.recoilRecoveryRate).toBeGreaterThan(novice.step.recoilRecoveryRate!);
      expect(sniper.step.recoilRecoveryRate).toBe(novice.step.recoilRecoveryRate);
      expect(sniper.runtime.session.aim.snapshotState().wobbleNoise).toEqual(
        novice.runtime.session.aim.snapshotState().wobbleNoise,
      );
      const longGun = longGunTuning(tuning);
      const steadying = (level: number) =>
        breathSteadying(
          firearmsSkillEffects(skilledIn(longGunRole, level), longGun).breathSteadying,
          0,
          longGun.breathHold,
        );
      expect(steadying(SKILL_LEVEL_MAX)).toBeGreaterThan(steadying(0));
      expect(firearmsSkillEffects(skilledAt(SKILL_LEVEL_MAX), tuning).recoilRecoveryRate).toBeGreaterThan(
        firearmsSkillEffects(skilledAt(0), tuning).recoilRecoveryRate,
      );
      expect(firearmsSkillEffects(skilledAt(SKILL_LEVEL_MAX), tuning).recoilKickScale).toBeLessThan(
        firearmsSkillEffects(skilledAt(0), tuning).recoilKickScale,
      );
      expect(firearmsSkillEffects(skilledAt(SKILL_LEVEL_MAX), tuning).reloadFactor).toBeLessThan(
        firearmsSkillEffects(skilledAt(0), tuning).reloadFactor,
      );
      expect(firearmStanceEffects(skilledAt(SKILL_LEVEL_MAX), tuning).raiseDurationSimSeconds).toBeLessThan(
        firearmStanceEffects(skilledAt(0), tuning).raiseDurationSimSeconds,
      );
    },
  );

  it('awards acquisition once, includes idle ADS time and resumes without reacquiring after save', async () => {
    const runtime = makeRuntime({ content });
    equip(runtime);
    runtime.setReadyHeld(true);
    runtime.advance(90);
    const before = runtime.session.character.practice[snipingId]!;
    const combatPractice = runtime.session.character.practice[combatId];
    expect(combatPractice).toBeGreaterThan(0);
    runtime.setAds(true);
    acquireAds(runtime);
    const acquired = runtime.session.character.practice[snipingId]!;
    expect(acquired - before).toBeGreaterThanOrEqual(skillActivityPractice(content, snipingId, 'acquisition').practice);
    const snapshot = runtime.session.snapshot({ worldId: 'fixture-world', characterId: 'fixture-character' });
    const decoded = await decodeSave(await encodeFixture(snapshot), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(content, ...query),
    });
    const resumed = makeRuntime({ content, restore: decoded.snapshot });
    resumed.session.sim.paused = false;
    resumed.setReadyHeld(true);
    resumed.setAds(true);
    runtime.advance(30);
    resumed.advance(30);
    expect(resumed.session.sim.time).toBe(runtime.session.sim.time);
    expect(resumed.session.inventory.hands.right?.type).toBe(gunId);
    expect(resumed.session.firearms.isReady(resumed.session.inventory.hands.right!.uid)).toBe(true);
    expect(resumed.session.sim.body.actionRefusal).toBeUndefined();
    expect(runtime.session.character.practice[snipingId]).toBeGreaterThan(acquired);
    expect(runtime.session.character.practice[combatId]).toBe(combatPractice);
    expect(resumed.session.character.snapshotState()).toEqual(runtime.session.character.snapshotState());
    const beforeLowering = runtime.session.character.practice[snipingId];
    runtime.setAds(false);
    runtime.advance(30);
    expect(runtime.session.character.practice[snipingId]).toBe(beforeLowering);
  });

  it('routes a committed aimed shot and hit only to Sniping and rejects an unready shot without practice', () => {
    const runtime = makeRuntime({ content });
    const rifle = equip(runtime);
    const { session } = runtime;
    const shot = {
      item: rifle,
      feet: [0, 1, 0] as Vec3,
      eye: [0, 4, 0] as Vec3,
      yaw: 0,
      pitch: 0,
      blockSize: 0.5,
      simTime: session.sim.time,
      seed: 7,
      ready: false,
      sprinting: false,
      aimingDownSights: true,
      aimFrame: NEUTRAL_AIM,
    };
    const before = session.character.snapshotState();
    expect(session.firearms.fire(shot)).toBe(false);
    expect(session.character.snapshotState()).toEqual(before);
    const actorType = content.actors.get('shambler')!;
    session.actors.add(actorType, [0, 1, -3], [0, 0, 1]);
    const hits = vi.spyOn(session.actors, 'firePellets');
    expect(session.firearms.fire({ ...shot, ready: true })).toBe(true);
    expect(hits).toHaveReturnedWith(expect.objectContaining({ hits: expect.any(Number) }));
    expect(hits.mock.results[0]!.value.hits).toBeGreaterThan(0);
    const expected = ['shot', 'hit'].reduce(
      (sum, activity) => sum + skillActivityPractice(content, snipingId, activity).practice,
      0,
    );
    expect(session.character.practice[snipingId]! - before.practice[snipingId]!).toBeCloseTo(expected);
    expect(session.character.practice[combatId]).toBe(before.practice[combatId]);
    hits.mockRestore();
  });

  it('times long-gun ADS acquisition from Combat alone and clamps it to the ADS-only floor', () => {
    // The fixture authors both regimes: a novice raise above the maximum is clamped to it, and a
    // trained handler's raise under it reads the raise curve unchanged.
    const novice = firearmStanceEffects(skilledAt(0), tuning);
    const expert = firearmStanceEffects(skilledAt(SKILL_LEVEL_MAX), tuning);
    expect(novice.raiseDurationSimSeconds).toBeGreaterThan(tuning.adsAcquisitionMaximumSimSeconds);
    expect(expert.raiseDurationSimSeconds).toBeLessThan(tuning.adsAcquisitionMaximumSimSeconds);
    expect(novice.adsAcquisitionDurationSimSeconds).toBe(tuning.adsAcquisitionMaximumSimSeconds);
    expect(expert.adsAcquisitionDurationSimSeconds).toBe(expert.raiseDurationSimSeconds);
    const measure = (combatTrained: boolean, snipingTrained: boolean) => {
      const runtime = makeRuntime({ content });
      equip(runtime);
      if (combatTrained) {
        train(runtime, combatId);
      }
      if (snipingTrained) {
        train(runtime, snipingId);
      }
      runtime.setReadyHeld(true);
      runtime.advance(90);
      runtime.setAds(true);
      const { uid } = runtime.session.inventory.hands.right!;
      expect(runtime.session.firearms.isAdsAcquired(uid)).toBe(false);
      const frames = acquireAds(runtime);
      // The per-gun stance effect is the authoritative duration the mechanics sampled.
      return {
        seconds: frames / 60,
        expected: runtime.session.firearms.stanceEffectsFor(uid).adsAcquisitionDurationSimSeconds,
      };
    };
    const withinTick = (measured: { seconds: number; expected: number }) => {
      expect(measured.seconds).toBeGreaterThanOrEqual(measured.expected);
      expect(measured.seconds).toBeLessThanOrEqual(measured.expected + 2 / 60);
    };
    const base = measure(false, false);
    const handler = measure(true, false);
    const sniper = measure(false, true);
    withinTick(base);
    withinTick(handler);
    withinTick(sniper);
    expect(handler.expected).toBeLessThan(base.expected);
    expect(handler.seconds).toBeLessThan(base.seconds);
    expect(sniper.expected).toBe(base.expected);
    expect(sniper.seconds).toBe(base.seconds);
  });

  it('cancels incomplete ADS acquisition on release and lost readiness, and re-entry restarts it', () => {
    const partway = Math.max(
      1,
      Math.floor((firearmStanceEffects(skilledAt(0), tuning).adsAcquisitionDurationSimSeconds * 60) / 2),
    );
    const runtime = makeRuntime({ content });
    const rifle = equip(runtime);
    runtime.setReadyHeld(true);
    runtime.advance(90);
    runtime.setAds(true);
    runtime.advance(partway);
    expect(runtime.session.firearms.isAdsAcquired(rifle.uid)).toBe(false);
    const partial = rifle.firearm?.adsAcquiring;
    expect(partial?.elapsedSimSeconds ?? 0).toBeGreaterThan(0);
    runtime.setAds(false);
    runtime.advance(1);
    expect(rifle.firearm?.adsAcquiring).toBeUndefined();
    runtime.setAds(true);
    runtime.advance(1);
    expect(rifle.firearm?.adsAcquiring?.elapsedSimSeconds).toBeCloseTo(1 / 60, 6);
    runtime.advance(partway);
    expect(runtime.session.firearms.isAdsAcquired(rifle.uid)).toBe(false);
    runtime.setReadyHeld(false);
    runtime.advance(1);
    expect(runtime.session.firearms.isReady(rifle.uid)).toBe(false);
    expect(rifle.firearm?.adsAcquiring).toBeUndefined();
    runtime.setAds(false);
    runtime.setReadyHeld(true);
    runtime.advance(90);
    runtime.setAds(true);
    // Re-entry after both cancellations needs the whole acquisition again, not the cancelled remainder.
    const frames = acquireAds(runtime);
    const expected = runtime.session.firearms.stanceEffectsFor(rifle.uid).adsAcquisitionDurationSimSeconds;
    expect(frames / 60).toBeGreaterThanOrEqual(expected);
    expect(frames / 60).toBeLessThanOrEqual(expected + 2 / 60);
  });

  it('resumes saved ADS acquisition progress as an uninterrupted run continues it', async () => {
    const partway = Math.max(
      1,
      Math.floor((firearmStanceEffects(skilledAt(0), tuning).adsAcquisitionDurationSimSeconds * 60) / 2),
    );
    const runtime = makeRuntime({ content });
    equip(runtime);
    runtime.setReadyHeld(true);
    runtime.advance(90);
    runtime.setAds(true);
    runtime.advance(partway);
    const { uid } = runtime.session.inventory.hands.right!;
    expect(runtime.session.firearms.isAdsAcquired(uid)).toBe(false);
    const snapshot = runtime.session.snapshot({ worldId: 'fixture-world', characterId: 'fixture-character' });
    const decoded = await decodeSave(await encodeFixture(snapshot), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(content, ...query),
    });
    const resumed = makeRuntime({ content, restore: decoded.snapshot });
    resumed.session.sim.paused = false;
    resumed.setReadyHeld(true);
    resumed.setAds(true);
    expect(resumed.session.inventory.hands.right?.firearm?.adsAcquiring?.elapsedSimSeconds).toBeGreaterThan(0);
    const remainingResumed = acquireAds(resumed);
    const remainingUninterrupted = acquireAds(runtime);
    expect(remainingResumed).toBe(remainingUninterrupted);
    expect(resumed.session.sim.time).toBe(runtime.session.sim.time);
    expect(resumed.session.character.snapshotState()).toEqual(runtime.session.character.snapshotState());
  });

  it('poses between hip and sights while the acquisition is partial', () => {
    const runtime = makeRuntime({ content });
    const rifle = equip(runtime);
    runtime.setReadyHeld(true);
    runtime.advance(90);
    runtime.setAds(true);
    const partway = Math.max(
      1,
      Math.floor((firearmStanceEffects(skilledAt(0), tuning).adsAcquisitionDurationSimSeconds * 60) / 2),
    );
    runtime.advance(partway);
    const { session } = runtime;
    const progress = session.firearms.adsAcquisitionProgress(rifle.uid);
    expect(progress).toBeGreaterThan(0);
    expect(progress).toBeLessThan(1);
    const figure = content.figures.get('player')!;
    const poseArgs = { figure, models: content.models, pitch: 0, stance: session.stance } as const;
    const hipPose = playerLookPose({ ...poseArgs });
    const sightedPose = playerLookPose({ ...poseArgs, ads: playerAdsPose(session.inventory, true, undefined, 1) });
    const partialPose = playerLookPose({
      ...poseArgs,
      ads: playerAdsPose(session.inventory, true, undefined, progress),
    });
    const between = (from: number, mid: number, to: number, label: string) => {
      expect(mid, label).toBeGreaterThanOrEqual(Math.min(from, to));
      expect(mid, label).toBeLessThanOrEqual(Math.max(from, to));
    };
    for (const [axis, from] of hipPose.eye.entries()) {
      between(from, partialPose.eye[axis]!, sightedPose.eye[axis]!, `carried eye axis ${axis}`);
    }
    for (const side of ['left', 'right'] as const) {
      for (const [axis, from] of hipPose.stockSeats[side].entries()) {
        between(
          from,
          partialPose.stockSeats[side][axis]!,
          sightedPose.stockSeats[side][axis]!,
          `carried stock seat ${side} axis ${axis}`,
        );
      }
    }
    expect(partialPose.eye).not.toEqual(hipPose.eye);
    expect(partialPose.eye).not.toEqual(sightedPose.eye);
    // The held firearm rides the same share between its hip pose and its sighted one.
    const sighted = playerAdsPose(session.inventory, true, undefined, 1)!;
    const gunArgs = {
      holds: figure.holds,
      model: sighted.model,
      side: sighted.side,
      leadingSide: sighted.side,
      twoHanded: true,
      progress: 1,
      aimFrame: NEUTRAL_AIM,
      lookPitchRadians: 0,
      loweredPitchRadians: 0,
    } as const;
    const hipGun = heldFirearmTransform({ ...gunArgs, aimingDownSights: false });
    const sightedGun = heldFirearmTransform({ ...gunArgs, aimingDownSights: true });
    const partialGun = blendHeldFirearmTransforms(hipGun, sightedGun, progress);
    for (const [axis, from] of hipGun.rootOffset.entries()) {
      between(from, partialGun.rootOffset[axis]!, sightedGun.rootOffset[axis]!, `carried gun root axis ${axis}`);
    }
    expect(partialGun.rootOffset).not.toEqual(hipGun.rootOffset);
    expect(partialGun.rootOffset).not.toEqual(sightedGun.rootOffset);
  });
  it('keeps the completed acquisition sighted through a committed shot', () => {
    const runtime = makeRuntime({ content });
    const rifle = equip(runtime);
    runtime.setReadyHeld(true);
    runtime.advance(90);
    runtime.setAds(true);
    acquireAds(runtime);
    const { session } = runtime;
    const shot = {
      item: rifle,
      feet: [0, 1, 0] as Vec3,
      eye: [0, 4, 0] as Vec3,
      yaw: 0,
      pitch: 0,
      blockSize: 0.5,
      simTime: session.sim.time,
      seed: 7,
      ready: true,
      sprinting: false,
      aimingDownSights: true,
      aimFrame: NEUTRAL_AIM,
    };
    // Firing is none of release, lost readiness or letting go, so the shot must leave the
    // completed acquisition standing: only recoil moves the gun while it stays wanted.
    expect(session.firearms.fire(shot)).toBe(true);
    expect(session.firearms.isAdsAcquired(rifle.uid)).toBe(true);
    expect(session.firearms.adsAcquisitionProgress(rifle.uid)).toBe(1);
    runtime.advance(1);
    expect(session.firearms.isAdsAcquired(rifle.uid)).toBe(true);
    expect(session.firearms.adsAcquisitionProgress(rifle.uid)).toBe(1);
    expect(rifle.firearm?.adsAcquiring?.elapsedSimSeconds).toBe(rifle.firearm?.adsAcquiring?.durationSimSeconds);
  });
});

describe('held lateral lean', () => {
  const eye = (runtime: ReturnType<typeof makeRuntime>): Vec3 =>
    playerEyePosition({
      feet: runtime.session.playerFigureFeet,
      blockSize: BLOCK_SIZE,
      yaw: 0,
      pitch: 0,
      stance: runtime.session.stance,
      figure: registry.figures.get('player')!,
      models: registry.models,
      lean: runtime.session.lean,
    });

  it.each(['standing', 'crouching'] as const)(
    'held Q/E shifts the eye in opposite directions in %s and release returns',
    (stance) => {
      const runtime = makeRuntime();
      runtime.advance(2);
      if (stance === 'crouching') {
        runtime.toggleCrouch();
        runtime.advance(2);
      }
      expect(runtime.session.stance).toBe(stance);
      const base = eye(runtime);
      const feet = [...runtime.session.body.pos];
      runtime.setIntent({ ...IDLE, lean: -1 });
      runtime.advance(60);
      expect(eye(runtime)[0]).toBeLessThan(base[0]);
      runtime.setIntent({ ...IDLE, lean: 1 });
      runtime.advance(60);
      expect(eye(runtime)[0]).toBeGreaterThan(base[0]);
      expect(runtime.session.body.pos).toEqual(feet);
      runtime.setIntent(IDLE);
      runtime.advance(60);
      expect(eye(runtime)).toEqual(base);
    },
  );

  it('sprint clears lean immediately and refuses held lean while sprinting', () => {
    const runtime = makeRuntime();
    runtime.advance(2);
    runtime.setIntent({ ...IDLE, lean: 1 });
    runtime.advance(60);
    expect(runtime.session.leanAmount).toBeGreaterThan(0);
    runtime.setIntent({ ...IDLE, lean: 1, forward: 1, sprint: true });
    runtime.advance(1);
    expect(runtime.session.sprinting).toBe(true);
    expect(runtime.session.leanAmount).toBe(0);
    runtime.advance(10);
    expect(runtime.session.sprinting).toBe(true);
    expect(runtime.session.leanAmount).toBe(0);
  });

  it('prone refuses held lean', () => {
    const runtime = makeRuntime();
    runtime.advance(2);
    runtime.setIntent({ ...IDLE, lean: 1 });
    runtime.toggleProne();
    runtime.advance(60);
    expect(runtime.session.stance).toBe('prone');
    expect(runtime.session.leanAmount).toBe(0);
  });

  it('does not solve an unchanged settled armed lean pose again', () => {
    const runtime = makeRuntime();
    const { inventory } = runtime.session;
    expect(inventory.add(inventory.create(FIREARM_TYPE), { kind: 'hand', side: 'right' })).toBe(true);
    const solve = vi.spyOn(leanCollision, 'playerLeanBoxes');
    try {
      runtime.advance(2);
      runtime.setIntent({ ...IDLE, lean: 1 });
      runtime.advance(Math.ceil(registry.player.get('player')!.lean.enterSimSeconds * 60) + 2);
      expect(runtime.session.leanAmount).toBeGreaterThan(0);
      solve.mockClear();
      runtime.advance(10);
      expect(solve.mock.calls.length).toBe(0);
    } finally {
      solve.mockRestore();
    }
  });

  it('keeps forward and strafe velocity while leaning diagonally', () => {
    const runtime = makeRuntime();
    runtime.setIntent({ ...IDLE, forward: 1, right: 1, lean: 1 });
    runtime.advance(30);
    expect(runtime.session.leanAmount).toBeGreaterThan(0);
    expect(runtime.session.body.vel[0]).toBeGreaterThan(0);
    expect(runtime.session.body.vel[2]).toBeLessThan(0);
    expect(runtime.session.body.vel[0]).toBeCloseTo(-runtime.session.body.vel[2]!);
  });

  it('slows moving lean by its content speed factor', () => {
    const normal = makeRuntime();
    const leaned = makeRuntime();
    for (const runtime of [normal, leaned]) {
      runtime.advance(2);
    }
    leaned.setIntent({ ...IDLE, lean: -1 });
    leaned.advance(60);
    normal.advance(60);
    normal.setIntent({ ...IDLE, forward: 1 });
    leaned.setIntent({ ...IDLE, forward: 1, lean: -1 });
    for (const runtime of [normal, leaned]) {
      runtime.advance(10);
    }
    expect(Math.abs(leaned.session.body.vel[2])).toBeLessThan(Math.abs(normal.session.body.vel[2]));
    expect(Math.abs(leaned.session.body.vel[2] / normal.session.body.vel[2])).toBeCloseTo(
      registry.player.get('player')!.lean.movementSpeedScale,
    );
  });
});

type Runtime = ReturnType<typeof makeRuntime>;
type Session = Runtime['session'];

const horizontalDistance = (from: readonly number[], to: readonly number[]): number =>
  Math.hypot(to[0]! - from[0]!, to[2]! - from[2]!);

const shambler = registry.actors.get('shambler')!;
const { loot: _loot, ...lootless } = shambler;
// One blow downs it at the torso; its head stays on, so it lies there instead of dying. No limb comes off,
// and its pockets are empty, so anything on the ground came from clearing it.
const FRAGILE: ActorDef = {
  ...lootless,
  regions: { ...shambler.regions, torso: FISTS_MELEE.damage },
  dismember: { chance: 0, headOnKillChance: 0 },
};

/** Adds a shambler facing -z and downs it with a blow to the chest, as the player would. */
const downShambler = (session: Session, position: Vec3): { id: EntityId; actor: Actor } => {
  const id = session.actors.add(FRAGILE, position, [0, 0, -1]);
  const actor = session.actors.store.get(id)!;
  const { blockSize } = makeScale(0.5);
  const chest = posedHumanoidRegionBoxes(
    actorPoseInputFor(actor, id, { blockSize, actorFigureFiles: stackActorFigureFiles(registry) }),
  ).torso.find((box) => box.bone === 'chest')!.center;
  const origin: Vec3 = [chest[0], chest[1], chest[2] + 0.45 / blockSize];
  if (session.actors.swing(origin, [0, 0, -1], FISTS_MELEE) !== id || !actor.incapacitated) {
    throw new Error('The blow did not down the shambler');
  }
  return { id, actor };
};

describe('attacker modifiers', () => {
  it('applies attacker damage modifiers once at delivery so a stronger hit opens a deeper wound', () => {
    const tuning = registry.body.get('player')!;
    const tier = tuning.bleeding.tiers[0]!;
    const Strike = bodyStrikeClass('fixture_hit', { damageKind: 'cut', damage: 4 });
    const content = {
      ...withMeleeClasses(registry, Strike),
      body: new Map([
        [
          'player',
          {
            ...tuning,
            bleeding: {
              ...tuning.bleeding,
              tiers: [0, 10].map((minDamage, index) => ({
                ...tier,
                id: `fixture-tier-${index}`,
                minDamage,
                regionFactor: {},
                chancePerDamage: { blunt: 1, cut: 1, pierce: 1, acid: 0 },
              })),
            },
          },
        ],
      ]),
    };
    const move: NonNullable<ActorDef['attack']>['moves'][number] = {
      id: 'fixture-hit',
      motion: 'swing',
      weight: 1,
      strike: Strike.id,
      hitRegions: [{ region: 'leftArm', weight: 1 }],
    };
    const type: ActorDef = {
      ...shambler,
      attack: { ...shambler.attack!, moves: [move] },
    };
    const strike = (boost: boolean) => {
      const runtime = makeRuntime({ content });
      const { session } = runtime;
      const id = session.actors.add(type, [1.2, 1, 0], [-1, 0, 0]);
      const actor = session.actors.store.get(id)!;
      expect(actor.modifiers).toEqual([]);
      if (boost) {
        actor.modifiers.push({ effect: 'attack.damage', multiply: 2, add: 4, source: 'fixture' });
      }
      const hit = vi.spyOn(session.sim, 'hit');
      const maxFrames = Math.ceil((type.attack!.windupSimSeconds + 2) * 60);
      for (let frames = 0; frames < maxFrames && hit.mock.calls.length === 0; frames++) {
        runtime.advance(1);
      }
      expect(hit).toHaveBeenCalledTimes(1);
      expect(hit.mock.calls[0]![2]).toBe('leftArm');
      expect(hit.mock.calls[0]![3]).toEqual({ kind: Strike.body!.damageKind });
      return { damage: hit.mock.calls[0]![0], bleeding: session.sim.body.bleedingTier('leftArm') };
    };
    const plain = strike(false);
    const boosted = strike(true);
    expect(plain.damage).toBe(Strike.body!.damage);
    expect(boosted.damage).toBe(Strike.body!.damage * 2 + 4);
    expect(plain.bleeding).toBe(content.body.get('player')!.bleeding.tiers[0]);
    expect(boosted.bleeding).toBe(content.body.get('player')!.bleeding.tiers[1]);
  });
});

describe('landing injuries', () => {
  const scale = makeScale(0.5);
  const tuning = registry.body.get('player')!.landing;
  const drop = (speed: number, seed = 73) => {
    const gravity = physicsFor(scale).gravity * scale.blockSize;
    const height = speed ** 2 / (2 * gravity);
    const runtime = makeRuntime({ spawn: [0, 1 + height / scale.blockSize, 0], seed });
    const before = runtime.session.sim.body.snapshotState();
    const frames = Math.ceil((speed / gravity + 1) * 60);
    for (let frame = 0; frame < frames && !runtime.session.body.onGround; frame++) {
      runtime.advance(1);
    }
    if (!runtime.session.body.onGround) {
      throw new Error('Fall fixture did not land');
    }
    return { runtime, before, after: runtime.session.sim.body.snapshotState() };
  };

  it('survives low fixture drops even at the maximum landing damage spread', () => {
    const gravity = physicsFor(scale).gravity * scale.blockSize;
    const speed = Math.sqrt(2 * gravity * 4);
    const { health } = makeRuntime().session.sim.body;
    const damage = Math.max(0, speed ** 2 - tuning.safeSpeedMetresPerSimSecond ** 2) * tuning.damagePerSquaredSpeed;
    expect(damage * tuning.damageSpread.max).toBeLessThan(health);
    expect(drop(speed).runtime.session.sim.dead).toBeUndefined();
  });

  it('rolls different survivable landing health losses for different seeds', () => {
    const gravity = physicsFor(scale).gravity * scale.blockSize;
    const speed = Math.sqrt(2 * gravity * 4);
    const losses = [73, 74].map((seed) => {
      const { runtime, before, after } = drop(speed, seed);
      expect(runtime.session.sim.dead).toBeUndefined();
      const loss = before.health - after.health;
      expect(loss).toBeGreaterThan(0);
      return loss;
    });
    expect(losses[0]).not.toBe(losses[1]);
  });

  it('allows high fixture drops to kill or spare full health across the content damage spread', () => {
    const gravity = physicsFor(scale).gravity * scale.blockSize;
    const speed = Math.sqrt(2 * gravity * 12);
    const { health } = makeRuntime().session.sim.body;
    const damage = Math.max(0, speed ** 2 - tuning.safeSpeedMetresPerSimSecond ** 2) * tuning.damagePerSquaredSpeed;
    expect(damage * tuning.damageSpread.min).toBeLessThan(health);
    expect(damage * tuning.damageSpread.max).toBeGreaterThan(health);
  });

  it('leaves the body unchanged after a safe landing', () => {
    const { before, after } = drop(tuning.safeSpeedMetresPerSimSecond / 2);
    expect(after).toEqual(before);
  });

  it('injures the content landing regions once at contact', () => {
    const { runtime, before, after } = drop(tuning.safeSpeedMetresPerSimSecond * 1.2);
    expect(after.health).toBeLessThan(before.health);
    for (const { region } of tuning.regions) {
      expect(after.regionDamage[region]).toBeGreaterThan(0);
    }
    expect(after.pain.acute).toBeGreaterThan(before.pain.acute);
    runtime.advance(1);
    expect(runtime.session.sim.body.regionDamage).toEqual(after.regionDamage);
  });

  it('preserves landing injuries when a saved session is resumed', () => {
    const { runtime, after } = drop(tuning.safeSpeedMetresPerSimSecond * 1.5);
    expect(after.health).toBeLessThan(100);
    const restore = runtime.session.snapshot({ worldId: 'fall-world', characterId: 'fall-character' });
    const resumed = makeRuntime({ restore: structuredClone(restore) });
    expect(resumed.session.sim.body.snapshotState()).toEqual(after);
  });

  it('kills through the existing death path on a sufficiently fast landing', () => {
    const { health } = makeRuntime().session.sim.body;
    const lethalSpeed = Math.sqrt(
      tuning.safeSpeedMetresPerSimSecond ** 2 + health / (tuning.damagePerSquaredSpeed * tuning.damageSpread.min),
    );
    const { runtime } = drop(lethalSpeed * 1.2);
    expect(runtime.session.sim.dead?.cause).toBe(tuning.cause);
  });
});

describe('session movement consequences', () => {
  it('uses shared player overrides for movement and product policy for aim feel', () => {
    const tuning = {
      ...PLAYER,
      halfWidth: 0.2,
      height: 2,
      eye: 1.7,
      walk: 2.4,
      movement: { sidewaysSpeedScale: 0.3, backwardSpeedScale: 0.2 },
      crouch: { speedMetresPerSimSecond: 0.8, bodyHeightMetres: 1.1 },
    };
    const baselinePolicy = [...registry.combatPolicy.values()].find((entry) => entry.capability === 'player')!;
    const policy = { ...baselinePolicy, aim: { ...baselinePolicy.aim!, maxOffsetRadians: 0.03 } };
    const content = baseRegistryWith([
      { source: 'fixture-player', data: { player: [tuning], combatPolicy: [policy] } },
    ]);
    const runtime = makeRuntime({ content });
    const { session } = runtime;
    const { blockSize } = makeScale(0.5);
    runtime.advance(1);
    expect(session.body.halfWidth * blockSize).toBeCloseTo(tuning.halfWidth);
    expect(session.body.height * blockSize).toBeCloseTo(tuning.height);
    expect(session.playerEyeHeightMetres).toBeCloseTo((session.playerEye()[1] - session.body.pos[1]) * blockSize);
    runtime.setIntent({ ...IDLE, right: 1, walk: true });
    runtime.advance(1);
    expect(session.body.vel[0] * blockSize).toBeCloseTo(tuning.walk * tuning.movement.sidewaysSpeedScale);
    runtime.toggleCrouch();
    runtime.advance(1);
    expect(session.body.height * blockSize).toBeCloseTo(tuning.crouch.bodyHeightMetres);
    expect(session.playerEyeHeightMetres).toBeCloseTo((session.playerEye()[1] - session.body.pos[1]) * blockSize);
    expect(session.body.vel[0] * blockSize).toBeCloseTo(
      tuning.crouch.speedMetresPerSimSecond * tuning.movement.sidewaysSpeedScale,
    );
    session.aim.recordShot(0, 0.2);
    expect(Math.abs(session.aim.snapshotState().recoilYaw)).toBeCloseTo(policy.aim.maxOffsetRadians);
    expect(session.aim.pendingViewPitchShift).toBeGreaterThan(0);
  });

  it('stands the eye on the largest worn sole lift until the player lies prone', () => {
    const runtime = makeRuntime({ content: soledFootwearRegistry() });
    const { session } = runtime;
    runtime.advance(1);
    const barefootHeight = session.playerEyeHeightMetres;
    const barefootEye = session.playerEye();
    session.inventory.worn.feet = session.inventory.create(SOLED_BOOTS);
    const lift = Math.max(SOLE_LIFTS.shaft, SOLE_LIFTS.foot);
    expect(session.playerEyeHeightMetres - barefootHeight).toBeCloseTo(lift);
    expect((session.playerEye()[1] - barefootEye[1]) * BLOCK_SIZE).toBeCloseTo(lift);
    runtime.toggleProne();
    runtime.advance(
      Math.ceil(session.inventory.registry.player.get('player')!.stanceChange.standing.prone * PHYSICS_RATE) + 2,
    );
    expect(session.stance).toBe('prone');
    expect(session.playerSoleLiftMetres).toBe(0);
  });

  it('slows the same walking intent after leg damage', () => {
    const healthy = makeRuntime();
    const injured = makeRuntime();
    healthy.advance(120);
    injured.advance(120);
    injured.session.sim.hit(60, 'a test injury', 'leftLeg');

    const intent: MoveIntent = { ...IDLE, forward: 1, walk: true };
    healthy.setIntent(intent);
    injured.setIntent(intent);
    const healthyStart = [...healthy.session.body.pos];
    const injuredStart = [...injured.session.body.pos];
    healthy.advance(60);
    injured.advance(60);

    const healthyDistance = horizontalDistance(healthyStart, healthy.session.body.pos);
    const injuredDistance = horizontalDistance(injuredStart, injured.session.body.pos);
    expect(healthyDistance).toBeGreaterThan(0);
    expect(injuredDistance).toBeLessThan(healthyDistance);
  });

  it('feeds the session step clock to the readied-walk aim once per stride', () => {
    const world = new World();
    const stone = registry.blockIds.get('stone')!;
    for (let x = -5; x <= 5; x++) {
      for (let z = -80; z <= 80; z++) {
        world.setBlock(x, 0, z, stone);
      }
    }
    const runtime = makeRuntime({ world });
    const firearm = runtime.session.inventory.create(FIREARM_TYPE);
    expect(runtime.session.inventory.add(firearm, { kind: 'hand', side: 'right' })).toBe(true);
    runtime.setReadyHeld(true);
    runtime.setIntent({ ...IDLE, forward: 1, walk: true });
    runtime.advance(120);
    expect(runtime.session.firearms.isReady(firearm.uid)).toBe(true);

    let observedFootfalls = runtime.footfallCount;
    const signs: number[] = [];
    for (let tick = 0; tick < 480 && signs.length < 4; tick++) {
      runtime.advance(1);
      while (observedFootfalls < runtime.footfallCount) {
        signs.push(Math.sign(runtime.session.aim.frame.yaw));
        observedFootfalls += 1;
      }
    }

    expect(signs.length).toBeGreaterThanOrEqual(4);
    for (let index = 1; index < signs.length; index++) {
      expect(signs[index]).toBe(-signs[index - 1]!);
    }
  });

  it('walks past a downed shambler in a corridor one person wide', () => {
    // Walls at x = -1 and x = 2 leave a corridor two blocks wide, along z.
    const corridor = (x: number, y: number): boolean => y === 0 || ((x === -1 || x === 2) && y >= 1 && y <= 4);
    const runtime = makeRuntime({ isSolid: corridor, spawn: [1, 1, 5] });
    const { session } = runtime;
    const { actor } = downShambler(session, [1, 1, 1]);
    expect(2).toBeLessThan(2 * (session.body.halfWidth + actor.body.halfWidth));

    runtime.setIntent({ ...IDLE, forward: 1, walk: true });
    runtime.advance(360);
    expect(session.body.pos[2]).toBeLessThan(actor.body.pos[2] - actor.body.halfWidth - session.body.halfWidth);
  });

  it('closes a door over a downed shambler lying in the doorway', () => {
    const runtime = makeRuntime();
    const { session } = runtime;
    const door = session.entities.add({ type: DOOR_TYPE, pos: [0, 1, -3], size: [2, 4, 1], facing: 'n' })!;
    session.entities.setOpen(door, true);
    const { actor } = downShambler(session, [1, 1, -2.5]);
    expect(session.entities.bodyIntersects(door, actor.body)).toBe(true);

    const { handlingSimSeconds } = registry.furniture.get(DOOR_TYPE)!.door!;
    session.queue.enqueueAction(DOOR_ACTION, 'Door', handlingSimSeconds, { entityUid: door.uid, closing: true });
    runtime.advance(Math.ceil((handlingSimSeconds + 0.5) * 60));
    expect(door.open).toBe(false);
  });

  it('does not sprint or drain stamina while crouched with sprint held', () => {
    const runtime = makeRuntime();
    runtime.advance(120);
    runtime.toggleCrouch();
    runtime.setIntent({ ...IDLE, forward: 1, sprint: true });
    const { session } = runtime;
    const stamina = session.sim.body.exertion.amount;
    runtime.advance(60);

    expect(session.stance).toBe('crouching');
    expect(session.sprinting).toBe(false);
    expect(session.sim.body.exertion.amount).toBe(stamina);
  });
});

describe('a lowered eye pressed to a wall', () => {
  const { blockSize } = makeScale(0.5);
  // The wall's face runs along x north of the spawn, which yaw 0 faces.
  const WallFace = -3;
  const walled: SolidAt = (_x, y, z) => y === 0 || z < WallFace;
  const marginBlocks = registry.figures.get('player')!.clearanceMetres.eye / blockSize;
  // Rounding the swept stop back into the world may land the margin's face a few ulps over its contact.
  const Rounding = 1e-9;
  /** The Chebyshev distance from a point to the nearest solid cell within a block of reach beyond the margin. */
  const clearance = (point: Readonly<Vec3>): number => {
    let nearest = Number.POSITIVE_INFINITY;
    const [cx, cy, cz] = point.map(Math.floor) as Vec3;
    for (let x = cx - 1; x <= cx + 1; x++) {
      for (let y = cy - 1; y <= cy + 1; y++) {
        for (let z = cz - 1; z <= cz + 1; z++) {
          if (walled(x, y, z)) {
            const gaps = [x, y, z].map((cell, axis) => Math.max(cell - point[axis]!, point[axis]! - cell - 1, 0));
            nearest = Math.min(nearest, Math.max(...gaps));
          }
        }
      }
    }
    return nearest;
  };

  // A covering array: every pair of stance, pitch and approach angle appears once.
  it.each([
    ['crouching', -1, 0],
    ['crouching', 0, 0.6],
    ['crouching', 1, 0],
    ['prone', -1, 0.6],
    ['prone', 0, 0],
    ['prone', 1, 0.6],
  ] as const)('keeps the %s eye a margin from it at pitch %d and yaw %d', (stance, pitch, yaw) => {
    const runtime = makeRuntime({ isSolid: walled, spawn: [0.5, 1, -1], yaw });
    runtime.advance(1);
    if (stance === 'crouching') {
      runtime.toggleCrouch();
    } else {
      runtime.toggleProne();
    }
    runtime.setIntent({ ...IDLE, forward: 1 });
    runtime.advance(240);
    runtime.setPitch(pitch);
    runtime.advance(1);
    const { body, playerEye } = runtime.session;
    expect(runtime.session.stance).toBe(stance);
    expect(body.pos[2] - body.halfWidth).toBeCloseTo(WallFace, 2);
    expect(clearance(playerEye())).toBeGreaterThanOrEqual(marginBlocks - Rounding);
  });
});

describe('a long gun pressed to a one-block wall', () => {
  // One cell thick, north of the spawn, which yaw 0 faces; a shambler stands beyond it. Crouching leans the eye
  // forward, so the posed barrel reaches through the whole cell.
  const WallZ = -4;
  const walled: SolidAt = (_x, y, z) => y === 0 || z === WallZ;

  it('fires into the wall from the cleared muzzle, not into what stands beyond it', () => {
    const runtime = makeRuntime({ isSolid: walled, spawn: [0.5, 1, -1] });
    const { session } = runtime;
    const { rifle } = chargedRifle(session.inventory, session.queue, session.firearms, {
      magazines: session.magazines,
    });
    runtime.advance(1);
    runtime.toggleCrouch();
    runtime.setIntent({ ...IDLE, forward: 1 });
    runtime.advance(240);
    runtime.setIntent({ ...IDLE });
    expect(session.body.pos[2] - session.body.halfWidth).toBeCloseTo(WallZ + 1, 2);
    const beyond = session.actors.add(registry.actors.get('shambler')!, [0.5, 1, WallZ - 2], [0, 0, 1]);
    const fire = () => {
      const before = JSON.stringify(session.actorStore.get(beyond)!.regions);
      runtime.trajectories.length = 0;
      expect(session.firearms.fire({ ...session.firearmShotInput(rifle.uid, session.sim.time)!, ready: true })).toBe(
        true,
      );
      const [trace] = runtime.trajectories.flatMap(({ traces }) => traces);
      return { trace, struck: JSON.stringify(session.actorStore.get(beyond)!.regions) !== before };
    };
    // Noclip lifts the body's rules, so the posed muzzle fires from beyond the wall: the case the clamp exists for.
    runtime.setNoclip(true);
    expect(fire().struck).toBe(true);
    runtime.setNoclip(false);
    // Lets the action cycle the next round in.
    runtime.advance(60);
    const cleared = fire();
    expect(cleared.struck).toBe(false);
    expect(cleared.trace?.hit?.block[2]).toBe(WallZ);
  });
});

describe('crouching under a low ceiling', () => {
  const { blockSize } = makeScale(0.5);
  const crouchedBlocks = registry.player.get('player')!.crouch.bodyHeightMetres / blockSize;
  // The lowest whole-block opening above the crouched body.
  const gapBlocks = Math.floor(crouchedBlocks) + 1;
  // A slab over z = -4..-2 leaves that opening above the floor; the player starts south of it, facing it.
  const SlabNear = -1;
  const SlabFar = -4;
  const crawlSpace = (_x: number, y: number, z: number): boolean =>
    y === 0 || (y === 1 + gapBlocks && z >= SlabFar && z < SlabNear);
  const start = (crouched: boolean): Runtime => {
    const runtime = makeRuntime({ isSolid: crawlSpace, spawn: [0, 1, 2] });
    if (crouched) {
      runtime.toggleCrouch();
    }
    runtime.advance(1);
    runtime.setIntent({ ...IDLE, forward: 1, walk: true });
    return runtime;
  };
  /** Walks on until the body is wholly past `z` or `frames` run out. */
  const walkPast = (runtime: Runtime, z: number, frames: number): void => {
    const { body } = runtime.session;
    for (let frame = 0; frame < frames && body.pos[2]! + body.halfWidth > z; frame++) {
      runtime.advance(1);
    }
  };

  it('lets a crouched player through an opening lower than the standing body, and not a standing one', () => {
    expect(gapBlocks).toBeLessThan(PLAYER.height / blockSize);
    const crouched = start(true);
    const standing = start(false);
    walkPast(crouched, SlabFar, 600);
    standing.advance(600);

    expect(crouched.session.body.pos[2]! + crouched.session.body.halfWidth).toBeLessThan(SlabFar);
    // Stopped against the slab's near edge.
    expect(standing.session.body.pos[2]! - standing.session.body.halfWidth).toBeCloseTo(SlabNear, 1);
  });

  it('walks through the authored FOB hole only when stance height fits', () => {
    const { layouts } = JSON.parse(readFileSync(join(BASE, 'layouts-playtest.json'), 'utf8')) as {
      layouts: SiteLayoutDef[];
    };
    const camp = layouts.find(({ buildings }) => buildings.some(({ template }) => template === 'camp_gate'))!;
    const building = camp.buildings.find(({ template }) => template === 'camp_wall_run_crouch_hole')!;
    const wall: Placement = {
      template: compileTemplate(registry, registry.templates.get(building.template)!),
      origin: building.position.map((metres) => metres / BLOCK_SIZE) as Vec3,
      turn: (building.rotation / 90) as Placement['turn'],
    };
    const [wallWidth, wallDepth] = footprint(wall);
    const groundBlock = Math.round(camp.ground / BLOCK_SIZE);
    const wallCellSolid = (x: number, y: number, z: number): boolean => {
      const block = placedBlockAt(wall, [x, y, z]);
      return block !== undefined && registry.blocks[block]?.solid === true;
    };
    const openingZ = Array.from({ length: wallDepth }, (_value, offset) => wall.origin[2] + offset).filter((z) =>
      Array.from({ length: wallWidth }, (_value, offset) => wall.origin[0] + offset).every(
        (x) => !wallCellSolid(x, groundBlock + 1, z),
      ),
    );
    expect(openingZ.length).toBeGreaterThan(0);
    let openingHeightBlocks = 0;
    for (let y = groundBlock + 1; y < wall.origin[1] + wall.template.size[1]; y += 1) {
      if (
        !openingZ.every((z) =>
          Array.from({ length: wallWidth }, (_value, offset) => wall.origin[0] + offset).every(
            (x) => !wallCellSolid(x, y, z),
          ),
        )
      ) {
        break;
      }
      openingHeightBlocks += 1;
    }
    const laneCenterZ = (openingZ[0]! + openingZ.at(-1)! + 1) / 2;
    const walkThrough = (isCrouched: boolean, oneBlockTaller = false) => {
      const isSolid: SolidAt = (x, y, z) => {
        if (
          oneBlockTaller &&
          y === groundBlock + 1 + openingHeightBlocks &&
          openingZ.includes(z) &&
          x >= wall.origin[0] &&
          x < wall.origin[0] + wallWidth
        ) {
          return false;
        }
        if (
          x >= wall.origin[0] &&
          x < wall.origin[0] + wallWidth &&
          z >= wall.origin[2] &&
          z < wall.origin[2] + wallDepth
        ) {
          return wallCellSolid(x, y, z);
        }
        return y <= groundBlock;
      };
      const runtime = makeRuntime({
        isSolid,
        spawn: [wall.origin[0] + wallWidth + 3, groundBlock + 1, laneCenterZ],
        yaw: Math.PI / 2,
      });
      if (isCrouched) {
        runtime.toggleCrouch();
        runtime.advance(1);
      }
      runtime.setIntent({ ...IDLE, forward: 1, walk: true });
      runtime.advance(600);
      const { body } = runtime.session;
      return {
        passed: body.pos[0]! + body.halfWidth < wall.origin[0],
        position: body.pos,
        halfWidth: body.halfWidth,
      };
    };

    const crouched = walkThrough(true);
    const standing = walkThrough(false);
    expect(crouched.passed, `crouched body stopped at ${crouched.position}`).toBe(true);
    expect(crouched.position[1]).toBeCloseTo(groundBlock + 1, 2);
    expect(standing.passed).toBe(false);
    expect(standing.position[0]! - standing.halfWidth).toBeGreaterThanOrEqual(wall.origin[0] + wallWidth - 0.05);

    const crouchedHeight = registry.player.get('player')!.crouch.bodyHeightMetres;
    expect(openingHeightBlocks * BLOCK_SIZE).toBeGreaterThanOrEqual(crouchedHeight);
    expect(
      openingZ.every((z) =>
        Array.from({ length: wallWidth }, (_value, offset) => wall.origin[0] + offset).every((x) =>
          wallCellSolid(x, groundBlock, z),
        ),
      ),
    ).toBe(true);
    expect(openingHeightBlocks * BLOCK_SIZE).toBeLessThan(PLAYER.height);
    expect(openingZ.length * BLOCK_SIZE).toBeGreaterThanOrEqual(PLAYER.halfWidth * 2);
    expect(walkThrough(false, true).passed).toBe(true);
  });

  it('refuses to stand up under the opening, and stands once clear of it', () => {
    const runtime = start(true);
    const { session } = runtime;
    walkPast(runtime, SlabNear, 600);
    runtime.setIntent({ ...IDLE });
    runtime.advance(30);
    runtime.toggleCrouch();
    runtime.advance(1);
    expect(session.stance).toBe('crouching');
    expect(runtime.refusals).toEqual([actionText(registry).play.noRoomToStand]);

    runtime.setIntent({ ...IDLE, forward: 1, walk: true });
    walkPast(runtime, SlabFar, 600);
    runtime.toggleCrouch();
    runtime.advance(1);
    expect(session.stance).toBe('standing');
    expect(runtime.refusals).toHaveLength(1);
  });
});

describe('lying prone', () => {
  const { blockSize } = makeScale(0.5);
  const senses = registry.player.get('player')!;
  const heightOf = {
    standing: PLAYER.height / blockSize,
    crouching: senses.crouch.bodyHeightMetres / blockSize,
    prone: senses.prone.bodyHeightMetres / blockSize,
  };

  it('steps between stances by key, the body height following each stance', () => {
    const runtime = makeRuntime();
    const { session } = runtime;
    runtime.advance(1);
    const steps: [() => void, string][] = [
      [runtime.toggleProne, 'prone'],
      [runtime.toggleCrouch, 'crouching'],
      [runtime.toggleProne, 'prone'],
      [runtime.toggleProne, 'crouching'],
      [runtime.toggleCrouch, 'standing'],
      [runtime.toggleCrouch, 'crouching'],
      [runtime.toggleCrouch, 'standing'],
    ];
    for (const [press, stance] of steps) {
      press();
      runtime.advance(1);
      expect(session.stance).toBe(stance);
      expect(session.body.height).toBe(heightOf[session.stance]);
    }
    expect(runtime.refusals).toEqual([]);
  });

  it('refuses a jump while prone and holds no press over for the crouch, where a fresh press lifts', () => {
    const runtime = makeRuntime();
    const { session } = runtime;
    runtime.toggleProne();
    runtime.advance(60);
    expect(session.body.onGround).toBe(true);
    runtime.setIntent({ ...IDLE, jump: true });
    for (let frame = 0; frame < 30; frame++) {
      runtime.advance(1);
      expect(session.body.onGround).toBe(true);
    }
    runtime.toggleCrouch();
    runtime.advance(10);
    expect(session.stance).toBe('crouching');
    expect(session.body.onGround).toBe(true);
    runtime.setIntent({ ...IDLE });
    runtime.advance(1);
    runtime.setIntent({ ...IDLE, jump: true });
    runtime.advance(1);
    expect(session.body.onGround).toBe(false);
  });

  // A slab over z = -4..-2 leaves the lowest whole-block opening above the prone body; a crouched body can't fit.
  const gapBlocks = Math.floor(heightOf.prone) + 1;
  const SlabNear = -1;
  const SlabFar = -4;
  const crawlSpace = (_x: number, y: number, z: number): boolean =>
    y === 0 || (y === 1 + gapBlocks && z >= SlabFar && z < SlabNear);
  const crawlPast = (runtime: Runtime, z: number): void => {
    const { body } = runtime.session;
    for (let frame = 0; frame < 1200 && body.pos[2]! + body.halfWidth > z; frame++) {
      runtime.advance(1);
    }
  };

  it('crawls under an opening too low to crouch in, refuses to rise beneath it, and rises once clear', () => {
    expect(gapBlocks).toBeLessThan(heightOf.crouching);
    const runtime = makeRuntime({ isSolid: crawlSpace, spawn: [0, 1, 2] });
    const { session } = runtime;
    runtime.toggleProne();
    runtime.advance(1);
    runtime.setIntent({ ...IDLE, forward: 1 });
    crawlPast(runtime, SlabNear);
    runtime.setIntent({ ...IDLE });
    runtime.advance(30);

    runtime.toggleCrouch();
    runtime.advance(1);
    expect(session.stance).toBe('prone');
    runtime.toggleProne();
    runtime.advance(1);
    expect(session.stance).toBe('prone');
    expect(runtime.refusals).toEqual([
      actionText(registry).play.noRoomToCrouch,
      actionText(registry).play.noRoomToCrouch,
    ]);

    runtime.setIntent({ ...IDLE, forward: 1 });
    crawlPast(runtime, SlabFar);
    expect(session.body.pos[2]! + session.body.halfWidth).toBeLessThan(SlabFar);
    runtime.toggleCrouch();
    runtime.advance(1);
    expect(session.stance).toBe('crouching');
    expect(runtime.refusals).toHaveLength(2);
  });

  /** Grass with its top in row 0 and a one-block bank on it where x < 0, the player standing on the bank's slope. */
  const onBank = (content = registry) => {
    const world = new World();
    const grass = registry.blockIds.get('grass')!;
    const run = registry.blocks[grass]!.rampLength!;
    for (let x = -2 * run; x < 3 * run; x++) {
      for (let z = -run; z < run; z++) {
        for (let y = -1; y <= (x < 0 ? 1 : 0); y++) {
          world.setBlock(x, y, z, grass);
        }
      }
    }
    const isSolid: SolidAt = (x, y, z) => registry.blocks[world.getBlock(x, y, z)]!.solid;
    const { slopeAt } = new RampGround(world, registry.blocks);
    /** How far a point is above the drawn ground under it, in blocks. */
    const above = ([x, y, z]: Readonly<Vec3>): number => {
      const row = x < 0 ? 2 : 1;
      const slope = slopeAt(Math.floor(x), row, Math.floor(z));
      return y - row - (slope ? slopeRiseAt(slope, x, z) : 0);
    };
    const runtime = makeRuntime({ world, isSolid, content, spawn: [run / 2, 2, 0.5] });
    runtime.advance(30);
    return { runtime, world, above };
  };
  /** The yaws that face up and down the bank's fall line. */
  const [Uphill, Downhill] = [Math.PI / 2, -Math.PI / 2];

  it('lies along a slope only while prone on it: standing and crouching stay upright, and blocks are no slope', () => {
    const { runtime, world } = onBank();
    const { session } = runtime;
    expect(session.playerLie(Uphill)).toBeUndefined();
    runtime.toggleCrouch();
    runtime.advance(1);
    expect(session.stance).toBe('crouching');
    expect(session.playerLie(Uphill)).toBeUndefined();
    runtime.toggleProne();
    runtime.advance(30);
    expect(session.stance).toBe('prone');
    const [alongX, alongZ] = session.playerLie(Uphill)!.gradient;
    expect(alongX).toBeLessThan(0);
    expect(alongZ).toBeCloseTo(0, 6);
    world.ramps.set(false);
    runtime.advance(30);
    expect(session.playerLie(Uphill)).toBeUndefined();
  });

  it('fades the slope lie through both the drop to prone and the rise to crouch', () => {
    const { runtime } = onBank(baseRegistry());
    const { session } = runtime;
    const angle = () => {
      const lie = session.playerLie(Uphill);
      return lie ? Math.atan(Math.hypot(...lie.gradient)) : 0;
    };
    const upright = angle();
    runtime.toggleProne();
    runtime.advance(1);
    const dropFrames = Math.ceil(session.stanceTransition!.durationSimSeconds * PHYSICS_RATE);
    runtime.advance(Math.floor(dropFrames / 2));
    const dropping = angle();
    runtime.advance(dropFrames);
    expect(session.stance).toBe('prone');
    const prone = angle();
    expect(dropping).toBeGreaterThan(upright);
    expect(dropping).toBeLessThan(prone);

    runtime.toggleCrouch();
    runtime.advance(1);
    const riseFrames = Math.ceil(session.stanceTransition!.durationSimSeconds * PHYSICS_RATE);
    runtime.advance(Math.floor(riseFrames / 2));
    const rising = angle();
    expect(rising).toBeGreaterThan(upright);
    expect(rising).toBeLessThan(prone);
    runtime.advance(riseFrames);
    expect(session.stance).toBe('crouching');
    expect(angle()).toBe(upright);
  });

  it('drops a knocked-out body prone along the slope, where it stays after waking until the player rises', () => {
    const { runtime } = onBank();
    const { session } = runtime;
    expect(session.stance).toBe('standing');
    session.sim.body.impact(30, 'torso', { kind: 'blunt' });
    session.sim.body.impact(30, 'torso', { kind: 'blunt' });
    expect(session.sim.body.unconscious).toBe(true);
    runtime.advance(30);
    expect(session.stance).toBe('prone');
    expect(session.playerLie(Uphill)!.gradient[0]).toBeLessThan(0);
    const { knockoutSimSeconds } = [...registry.body.values()].find((entry) => entry.capability === 'player')!;
    runtime.advance(Math.ceil((knockoutSimSeconds + 1) * 60));
    expect(session.sim.body.unconscious).toBe(false);
    expect(session.stance).toBe('prone');
  });

  it('carries the prone eye with the head, as high over the slope facing up it as facing down it', () => {
    const { runtime, above } = onBank();
    const { session } = runtime;
    runtime.toggleProne();
    runtime.advance(30);
    const eyeOverGround = (yaw: number): number => above(session.playerEye({ yaw, pitch: 0 }));
    const figure = registry.figures.get('player')!;
    const levelEye = (yaw: number): number =>
      above(
        playerEyePosition({
          feet: session.playerFigureFeet,
          blockSize,
          yaw,
          pitch: 0,
          stance: 'prone',
          figure,
          models: registry.models,
        }),
      );
    // A level body's eye rides lower over the ground ahead of it uphill than downhill. The lying body's keeps only the
    // little its head turns to hold the level look.
    const levelDifference = levelEye(Downhill) - levelEye(Uphill);
    expect(levelDifference).toBeGreaterThan(0);
    expect(Math.abs(eyeOverGround(Downhill) - eyeOverGround(Uphill))).toBeLessThan(levelDifference / 2);
    expect(eyeOverGround(Uphill)).toBeGreaterThan(0);
  });

  it('keeps its lie at every step of a crawl up the slope', () => {
    const { runtime } = onBank();
    const { session } = runtime;
    runtime.setYaw(Uphill);
    runtime.toggleProne();
    runtime.advance(30);
    const [from] = session.body.pos;
    runtime.setIntent({ ...IDLE, forward: 1 });
    for (let frame = 0; frame < 30; frame++) {
      runtime.advance(1);
      expect(session.playerLie(Uphill), `frame ${frame}`).toBeDefined();
    }
    expect(session.body.pos[0]).toBeLessThan(from);
  });

  /** A hillside of grass terraces one block wide and one high, rising towards -x: as steep as the ground eases. */
  const hillside = () => terraced((x) => -x);
  /** A stepped pyramid of the same terraces on level ground, whose four faces meet in ridges along its diagonals. */
  const pyramid = () => terraced((x, z) => -Math.min(4, Math.max(Math.abs(x), Math.abs(z))));
  /** Grass columns whose top block is in row `top` of their cell. */
  const terraced = (top: (x: number, z: number) => number) => {
    const world = new World();
    const grass = registry.blockIds.get('grass')!;
    const reach = 8;
    for (let x = -reach; x < reach; x++) {
      for (let z = -reach; z < reach; z++) {
        for (let y = -reach - 1; y <= top(x, z); y++) {
          world.setBlock(x, y, z, grass);
        }
      }
    }
    const isSolid: SolidAt = (x, y, z) => registry.blocks[world.getBlock(x, y, z)]!.solid;
    /** A player dropped at (`x`, `z`) from `drop` blocks over where a body rests there. */
    const dropped = (drop: number, [x, z]: readonly [number, number] = [0.5, 0.5]) => {
      const settled = makeRuntime({ world, isSolid, spawn: [x, top(Math.floor(x), Math.floor(z)) + 3, z] });
      settled.advance(60);
      return makeRuntime({ world, isSolid, spawn: [x, settled.session.body.pos[1] + drop, z] });
    };
    return { dropped };
  };

  it.each([
    ['up', Uphill],
    ['down', Downhill],
    ['across', 0],
    ['diagonal to', Math.PI / 4],
  ] as const)(
    'lies along the steepest hillside facing %s it, its box resting above the ground under its middle',
    (_label, yaw) => {
      const runtime = hillside().dropped(0);
      const { session } = runtime;
      runtime.toggleProne();
      runtime.advance(30);
      expect(session.stance).toBe('prone');
      // The terraces rise a block per block, which a gentle bank's lie comes nowhere near.
      expect(-session.playerLie(yaw)!.gradient[0]).toBeGreaterThan(1 / 2);
    },
  );

  it.each([-2.75, -3, -3.25])(
    'keeps a lie whatever way it faces on a ridge, where its box rests far above the ground it lies along (at %f)',
    (along) => {
      const runtime = pyramid().dropped(0, [along, along]);
      const { session } = runtime;
      runtime.toggleProne();
      runtime.advance(30);
      expect(session.stance).toBe('prone');
      expect(session.body.onGround).toBe(true);
      const facings = 16;
      for (let facing = 0; facing < facings; facing++) {
        expect(session.playerLie((facing * 2 * Math.PI) / facings), `facing ${facing} of ${facings}`).toBeDefined();
      }
    },
  );

  it('is level in the air, and lies along the slope from the tick it lands', () => {
    const runtime = hillside().dropped(1);
    const { session } = runtime;
    runtime.toggleProne();
    let airborne = 0;
    while (!session.body.onGround && airborne < 60) {
      runtime.advance(1);
      if (!session.body.onGround) {
        airborne += 1;
        expect(session.stance).toBe('prone');
        expect(session.playerLie(Uphill), `tick ${airborne}`).toBeUndefined();
      }
    }
    expect(airborne).toBeGreaterThan(1);
    expect(session.playerLie(Uphill)).toBeDefined();
  });

  it("seats a prone body's gun for the shot in the frame the figure draws it in, on a slope", async () => {
    const { runtime } = onBank();
    const { session } = runtime;
    const { rifle } = chargedRifle(session.inventory, session.queue, session.firearms, {
      magazines: session.magazines,
    });
    runtime.setYaw(Uphill);
    runtime.toggleProne();
    runtime.advance(30);
    const lie = session.playerLie(Uphill);
    expect(lie).toBeDefined();
    const figure = registry.figures.get('player')!;
    const models = { ...(await loadFigureModels(registry)), heldLook: () => undefined } as unknown as ModelLibrary;
    const meshes = new PlayerMeshes(blockSize, figure, registry.models, models);
    meshes.sync({
      body: session.body,
      yaw: Uphill,
      pitch: 0,
      stepOffset: 0,
      gaitPhase: 0,
      moving: false,
      stance: 'prone',
      dt: 10,
      thirdPerson: true,
      inventory: session.inventory,
      holdReady: false,
      ads: playerAdsPose(session.inventory, false, NEUTRAL_AIM),
      lie,
    });
    const drawn = meshes.syncHeldView(undefined, { firearms: [] })!.seatFrame!;
    const fired = session.firearmShotInput(rifle.uid, session.sim.time)!.seatFrame!;
    expect(fired).toEqual(drawn);
    meshes.dispose();
  });
});

describe('clearing a downed shambler', () => {
  const downed = shambler.downed!;
  /** Frames at 60 Hz that cover an action of `simSeconds` with a few handling ticks to spare. */
  const framesFor = (simSeconds: number): number => Math.ceil((simSeconds + 0.5) * 60);
  const groundItems = (session: Session) => [...session.inventory.piles.values()].flatMap((pile) => pile.items);

  it('finishes it off with no tool, ending it as a kill does and leaving nothing behind', () => {
    const runtime = makeRuntime();
    const { session } = runtime;
    const { id } = downShambler(session, [0, 1, -2]);
    expect(session.clearDownedBody(id, 'finish-off')).toBeUndefined();
    runtime.advance(framesFor(downed.finishOff.simSeconds));
    expect(session.actors.store.get(id)).toBeUndefined();
    expect(groundItems(session)).toEqual([]);
  });

  it('refuses to dismember it without a tool of the quality', () => {
    const runtime = makeRuntime();
    const { session } = runtime;
    const { id } = downShambler(session, [0, 1, -2]);
    expect(session.clearDownedBody(id, 'dismember')).toEqual(expect.any(String));
    expect(session.queue.busy).toBe(false);
  });

  it('dismembers it with a tool of the quality, leaving its arms and head behind', () => {
    const runtime = makeRuntime();
    const { session } = runtime;
    const { id, actor } = downShambler(session, [0, 1, -2]);
    const { quality, level, simSeconds } = downed.dismember;
    const tool = [...registry.items.values()].find((item) => (item.tool?.qualities[quality] ?? 0) >= level)!;
    expect(session.inventory.add(session.inventory.create(tool.id), { kind: 'hand', side: 'right' })).toBe(true);
    expect(session.clearDownedBody(id, 'dismember')).toBeUndefined();
    runtime.advance(framesFor(simSeconds));
    expect(session.actors.store.get(id)).toBeUndefined();
    expect(actor.severed).toEqual(expect.arrayContaining(['upperArm.L', 'upperArm.R', 'head']));
    expect(groundItems(session)).toHaveLength(3);
  });

  it.each([
    [
      'cancelled',
      (runtime: Runtime) => runtime.session.queue.cancel(),
      (session: Session) => expect(session.queue.busy).toBe(false),
    ],
    [
      'walked out of reach',
      (runtime: Runtime) => runtime.setIntent({ ...IDLE, forward: -1 }),
      // Still running as it is about to end, with the body beyond reach.
      (session: Session, actor: Actor) => {
        expect(session.queue.busy).toBe(true);
        const { blockSize } = makeScale(0.5);
        const player = {
          inventory: session.inventory,
          position: session.body.pos,
          blockSize,
          chestHeightMetres: (session.chest()[1] - session.body.pos[1]) * blockSize,
          clock: session.sim.clock,
        };
        expect(bodyDistance(player, session.inventory.downedBodyProxy(actor))).toBeGreaterThan(
          reachTuning(session.inventory.registry).reachMetres,
        );
      },
    ],
  ])('leaves the body lying there when finishing it off is %s', (_, interrupt, premise) => {
    // A model-only envelope isolates reach rechecking from authored drift margins.
    const content = {
      ...registry,
      inventory: new Map(
        [...registry.inventory].map(([tuningId, tuning]) => [
          tuningId,
          { ...tuning, deadBodies: { ...tuning.deadBodies, driftMetres: 0 } },
        ]),
      ),
    };
    const runtime = makeRuntime({ content });
    const { session } = runtime;
    const { id, actor } = downShambler(session, [0, 1, -2]);
    expect(session.clearDownedBody(id, 'finish-off')).toBeUndefined();
    interrupt(runtime);
    const beforeEnd = Math.floor(downed.finishOff.simSeconds * 60) - 1;
    runtime.advance(beforeEnd);
    premise(session, actor);
    runtime.advance(framesFor(downed.finishOff.simSeconds) - beforeEnd);
    expect(session.actors.store.get(id)).toBe(actor);
    expect(actor.incapacitated).toBe(true);
  });
});

describe('timed stance session', () => {
  const content = baseRegistry();
  const frames = (seconds: number) => Math.ceil(seconds * PHYSICS_RATE) + 2;

  it('fades jogging hearing range between settled endpoints as the body crouches', () => {
    const hearingContent = baseRegistryWith([
      {
        source: 'fixture-hearing-endpoints',
        data: {
          player: [
            {
              ...content.player.get('player')!,
              stanceChange: {
                ...content.player.get('player')!.stanceChange,
                standing: { ...content.player.get('player')!.stanceChange.standing, crouching: 1 },
              },
            },
          ],
          senses: [
            {
              ...content.senses.get('player')!,
              standing: { hearingRangeScale: 1, sightRangeScale: 1 },
              crouch: { hearingRangeScale: 0.5, sightRangeScale: 0.5 },
            },
          ],
        },
      },
    ]);
    const runtime = makeRuntime({ content: hearingContent });
    const listener = {
      ...shambler,
      agent: { ...shambler.agent!, hearing: 1, hearingRange: { walk: 1, jog: 4, sprint: 6 } },
    };
    runtime.session.actors.add(listener, [0, 1, -5], [0, 0, 1]);
    const sense = vi.spyOn(perception, 'seesPlayer');
    const sample = (ticks: number) => {
      sense.mockClear();
      runtime.advance(ticks);
      // Sample perception at this body progress without waiting for the actor scheduler's next tick.
      runtime.session.actors.tickActive(1 / PHYSICS_RATE, runtime.session.sim.time);
      const call = sense.mock.calls.at(-1);
      expect(call).toBeDefined();
      const factors = call![0].player.hearingRangeFactors;
      expect(factors).toBeDefined();
      return (
        listener.agent.hearing *
        (listener.agent.hearingRange.walk * factors!.walk +
          listener.agent.hearingRange.jog * factors!.jog +
          listener.agent.hearingRange.sprint * factors!.sprint)
      );
    };
    try {
      runtime.setIntent({ ...IDLE, forward: 1 });
      const standing = sample(2);
      runtime.toggleCrouch();
      const duration = hearingContent.player.get('player')!.stanceChange.standing.crouching;
      const first = sample(Math.max(1, Math.floor((duration * PHYSICS_RATE) / 4)));
      const firstProgress = runtime.session.stanceTransition!.progress;
      const second = sample(Math.max(1, Math.floor((duration * PHYSICS_RATE) / 4)));
      expect(runtime.session.stanceTransition!.progress).toBeGreaterThan(firstProgress);
      expect(runtime.session.stanceTransition!.progress).toBeLessThan(1);
      const crouching = sample(frames(duration));
      expect(runtime.session.stance).toBe('crouching');
      expect(standing).not.toBe(crouching);
      for (const range of [first, second]) {
        expect(range).toBeGreaterThan(Math.min(standing, crouching));
        expect(range).toBeLessThan(Math.max(standing, crouching));
      }
      expect(Math.abs(second - crouching)).toBeLessThan(Math.abs(first - crouching));
    } finally {
      sense.mockRestore();
    }
  });

  it('round-trips a returning switch with a pending press and reaches its requested stance', async () => {
    let ceiling = Number.POSITIVE_INFINITY;
    const isSolid: SolidAt = (_x, y) => y === 0 || y === ceiling;
    const runtime = makeRuntime({ content, isSolid });
    runtime.advance(2);
    runtime.toggleCrouch();
    runtime.advance(frames(content.player.get('player')!.stanceChange.standing.crouching));
    runtime.toggleCrouch();
    runtime.advance(1);
    ceiling = Math.ceil(runtime.session.body.pos[1] + runtime.session.body.height);
    const riseFrames = frames(content.player.get('player')!.stanceChange.crouching.standing);
    for (let tick = 0; tick < riseFrames && runtime.session.stanceTransition?.phase !== 'returning'; tick += 1) {
      runtime.advance(1);
    }
    expect(runtime.session.stanceTransition?.phase).toBe('returning');
    runtime.toggleProne();
    runtime.advance(1);
    const snapshot = runtime.session.snapshot({ worldId: 'stance-world', characterId: 'stance-character' });
    expect(snapshot.character.player.stanceTransition?.phase).toBe('returning');
    expect(snapshot.character.player.stanceTransition?.pending).toBe('prone');
    const decoded = await decodeSave(await encodeFixture(snapshot), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(content, ...query),
    });
    const resumed = makeRuntime({ content, isSolid, restore: decoded.snapshot });
    resumed.session.sim.paused = false;
    expect(resumed.session.stanceTransition).toEqual(runtime.session.stanceTransition);
    resumed.advance(riseFrames + frames(content.player.get('player')!.stanceChange.crouching.prone));
    expect(resumed.session.stance).toBe('prone');
    expect(resumed.session.stanceTransition).toBeNull();
  });

  it('continues a saved mid-switch pending press through the same controller', async () => {
    const runtime = makeRuntime({ content });
    runtime.advance(2);
    runtime.toggleProne();
    runtime.advance(frames(content.player.get('player')!.stanceChange.standing.prone / 3));
    expect(runtime.session.stanceTransition?.progress).toBeGreaterThan(0);
    expect(runtime.session.stanceTransition?.progress).toBeLessThan(1);
    runtime.toggleCrouch();
    runtime.advance(1);
    const snapshot = runtime.session.snapshot({ worldId: 'stance-world', characterId: 'stance-character' });
    const decoded = await decodeSave(await encodeFixture(snapshot), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(content, ...query),
    });
    const resumed = makeRuntime({ content, restore: decoded.snapshot });
    resumed.session.sim.paused = false;
    expect(resumed.session.body.height).toBe(runtime.session.body.height);
    expect(resumed.session.stanceTransition).toEqual(runtime.session.stanceTransition);
    for (
      let i = 0;
      i <
      frames(
        content.player.get('player')!.stanceChange.standing.prone +
          content.player.get('player')!.stanceChange.prone.crouching,
      );
      i += 1
    ) {
      runtime.advance(1);
      resumed.advance(1);
      expect(resumed.session.stanceTransition).toEqual(runtime.session.stanceTransition);
      expect(resumed.session.body.height).toBe(runtime.session.body.height);
      expect(resumed.session.playerEye()).toEqual(runtime.session.playerEye());
    }
    expect(runtime.session.stance).toBe('crouching');
    expect(runtime.session.stanceTransition).toBeNull();
  });

  it('blends endpoint pace but refuses sprint and jump until settled', () => {
    const runtime = makeRuntime({ content });
    runtime.advance(2);
    runtime.setIntent({ ...IDLE, forward: 1, sprint: true, jump: true });
    runtime.toggleCrouch();
    runtime.advance(1);
    const { session } = runtime;
    expect(session.stanceTransition).not.toBeNull();
    expect(session.sprinting).toBe(false);
    expect(session.body.onGround).toBe(true);
    const pace = Math.hypot(session.body.vel[0], session.body.vel[2]) * BLOCK_SIZE;
    expect(pace).toBeGreaterThan(0);
    const tuning = content.player.get('player')!;
    expect(pace).toBeGreaterThan(tuning.crouch.speedMetresPerSimSecond);
    expect(pace).toBeLessThan(tuning.jog);
    runtime.advance(frames(content.player.get('player')!.stanceChange.standing.crouching));
    expect(session.stanceTransition).toBeNull();
    expect(session.body.onGround).toBe(true);
    runtime.setIntent({ ...IDLE, forward: 1 });
    runtime.advance(1);
    runtime.setIntent({ ...IDLE, forward: 1, jump: true });
    runtime.advance(1);
    expect(session.body.onGround).toBe(false);
    runtime.setIntent({ ...IDLE, forward: 1, sprint: true });
    runtime.toggleCrouch();
    runtime.advance(1);
    expect(session.stanceTransition).not.toBeNull();
    expect(session.sprinting).toBe(false);
    runtime.advance(frames(tuning.stanceChange.crouching.standing));
    expect(session.stanceTransition).toBeNull();
    expect(session.stance).toBe('standing');
    expect(session.sprinting).toBe(true);
  });

  it.each(['source', 'progress', 'return-direction'] as const)(
    'rejects invalid saved stance %s',
    async (invalidity) => {
      const runtime = makeRuntime({ content });
      runtime.toggleProne();
      runtime.advance(2);
      const saved = structuredClone(
        runtime.session.snapshot({ worldId: 'stance-world', characterId: 'stance-character' }),
      );
      const t = saved.character.player.stanceTransition!;
      expect(t).not.toBeNull();
      if (invalidity === 'source') {
        t.from = 'crouching';
      } else if (invalidity === 'progress') {
        t.progress = -1;
      } else {
        t.phase = 'returning';
        t.pending = null;
      }
      await expect(encodeFixture(saved)).rejects.toThrow();
    },
  );

  it('resolves attribute and skill feeds on departure without resampling in flight', () => {
    const attribute = [...content.attributes.keys()][0]!;
    const fedContent = baseRegistryWith([
      {
        source: 'fixture-stance-feeds',
        data: {
          player: [
            {
              ...content.player.get('player')!,
              stanceChange: {
                ...content.player.get('player')!.stanceChange,
                attributes: { [attribute]: { exponent: -1 } },
                skills: { inventoryManagement: { expert: 0.2, halfLifeLevels: 2 } },
              },
            },
          ],
        },
      },
    ]);
    const durations = [0, 1, 2].map((feed) => {
      const runtime = makeRuntime({ content: fedContent });
      const { character } = runtime.session;
      if (feed === 1) {
        expect(character.setAttribute(attribute, character.attributes[attribute]! * 2)).toBe(true);
      }
      if (feed === 2) {
        const skill = [...fedContent.skills.values()].find((row) => row.capability === 'inventoryManagement')!;
        character.initializeProgression({ [skill.id]: SKILL_LEVEL_MAX }, []);
      }
      runtime.toggleProne();
      runtime.advance(1);
      const sampled = runtime.session.stanceTransition!.durationSimSeconds;
      expect(character.setAttribute(attribute, character.attributes[attribute]! * 2)).toBe(true);
      runtime.advance(1);
      expect(runtime.session.stanceTransition!.durationSimSeconds).toBe(sampled);
      return sampled;
    });
    expect(durations[1]).toBeLessThan(durations[0]!);
    expect(durations[2]).toBeLessThan(durations[0]!);
  });

  it('shares the moving eye and weapon pose while accepting ready, aim and fire', () => {
    const runtime = makeRuntime({ content });
    const { session } = runtime;
    const { rifle } = chargedRifle(session.inventory, session.queue, session.firearms, {
      magazines: session.magazines,
    });
    runtime.setReadyHeld(true);
    runtime.advance(120);
    runtime.setAds(true);
    runtime.advance(120);
    runtime.toggleProne();
    runtime.advance(frames(content.player.get('player')!.stanceChange.standing.prone / 3));
    expect(session.stanceTransition).not.toBeNull();
    const expected = playerEyePosition({
      feet: session.playerFigureFeet,
      blockSize: BLOCK_SIZE,
      yaw: 0,
      pitch: 0,
      stance: session.stance,
      stancePose: session.stancePose,
      stanceValue: session.stanceValue,
      lean: session.lean,
      figure: content.figures.get('player')!,
      models: content.models,
      ads: playerAdsPose(session.inventory, session.firearms.isAdsAcquired(rifle.uid), session.aim.frame),
    });
    expect(session.playerEye()).toEqual(expected);
    const shot = session.firearmShotInput(rifle.uid, session.sim.time)!;
    expect(shot.eye).toEqual(expected);
    const pose = playerLookPose({
      figure: content.figures.get('player')!,
      models: content.models,
      pitch: 0,
      stance: session.stance,
      stancePose: session.stancePose,
      stanceValue: session.stanceValue,
      lean: session.lean,
      ads: playerAdsPose(session.inventory, session.firearms.isAdsAcquired(rifle.uid), session.aim.frame),
    });
    expect(shot.stockSeat).toEqual(pose.stockSeats.right);
    expect(session.firearms.fire(shot)).toBe(true);
    expect(session.firearms.isReady(rifle.uid)).toBe(true);
    expect(session.stanceTransition).not.toBeNull();
  });
});
