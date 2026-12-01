import type { ActorDef } from '@skelly/engine/content';
import { posedHumanoidRegionBoxes } from '@skelly/engine/internal/core/actorRegions.ts';
import type { MeleeWeapon } from '@skelly/engine/internal/core/actorSystem.ts';
import type { MeleeClassDef } from '@skelly/engine/internal/core/content.ts';
import { type MeleeProfile, meleeContactTime } from '@skelly/engine/internal/core/meleePose.ts';
import { ATTRIBUTE_AVERAGE } from '@skelly/engine/internal/core/modifiers.ts';
import { stepStamina } from '@skelly/engine/internal/core/needs.ts';
import { projectileShot } from '@skelly/engine/internal/core/pellets.ts';
import { type MeleeActionState, PlayerCombat } from '@skelly/engine/internal/core/playerCombat.ts';
import {
  resolveMeleeWeapon,
  resolvePlayerMeleeWeapon,
  shouldEnterMeleeGuard,
  shouldEnterMeleeReady,
  startPlayerMelee,
} from '@skelly/engine/internal/game/melee.ts';
import { primaryMeleeAction } from '@skelly/engine/internal/game/primaryAction.ts';
import { Inventory, toggleLight } from '@skelly/engine/inventory';
import {
  actorPoseInputFor,
  firearmAimOffHand,
  meleePoseAndContact,
  readyFirearmPose,
  readyMeleePose,
} from '@skelly/engine/pose';
import { type Actor, Body } from '@skelly/engine/sim';
import { makeScale, type SolidAt, type Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { dayStateAtHour } from './dayPhaseFixture.ts';
import { FISTS_MELEE } from './fixtures/unarmed.ts';
import { physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';
import { BODY_TUNING_FIXTURE } from './simulationFixture.ts';
import { ActorSystem } from './zombieSystemFixture.ts';

const staminaBody = new Body(BODY_TUNING_FIXTURE);
const { staminaRules } = staminaBody;
const registry = baseRegistry();
const FIGURES = stackActorFigureFiles(registry);
const SHAMBLER = registry.actors.get('shambler')!;
const SCALE = makeScale(0.5);
const BLOCK_SIZE = SCALE.blockSize;
const FLOOR: SolidAt = (_x, y) => y === 0;
const BASE_WEAPON: MeleeWeapon = {
  swingSound: 'fixture_swing',
  hitSound: 'fixture_hit',
  motion: 'swing',
  damage: 1,
  reach: 3,
  cooldown: 0.8,
  stamina: 4,
  impulse: 4,
  type: 'blunt',
  contactFraction: 0.4,
  windupCapSimSeconds: 0.25,
};
it('reports a completed empty-hand swing only after its owner finishes, not after a cancelled windup', () => {
  const completed: boolean[] = [];
  const combat = new PlayerCombat(
    { playPlayerMeleeSwing: () => undefined, resolvePlayerMelee: () => false },
    undefined,
    { onCompletedSwing: (isFist) => completed.push(isFist) },
  );
  const hands = { right: null, left: null };
  const swing = () =>
    combat.beginMeleeSwing({
      origin: [0, 0, 0],
      direction: [0, 0, -1],
      weapon: BASE_WEAPON,
      profile: 'fists',
      twoHanded: false,
      hands,
    });
  expect(swing()).toBe(true);
  combat.tick(BASE_WEAPON.cooldown / 2, { right: 1, left: null });
  expect(completed).toEqual([]);
  combat.tick(BASE_WEAPON.cooldown, hands);
  expect(swing()).toBe(true);
  combat.tick(BASE_WEAPON.cooldown / 2, hands);
  expect(completed).toEqual([]);
  combat.tick(BASE_WEAPON.cooldown / 2, hands);
  expect(completed).toEqual([true]);
});

const blockedPlayer = {
  pos: [1000, 1, 1000] as Vec3,
  facing: [1, 0, 0] as Vec3,
  movement: 'still' as const,
  lit: false,
  lightSeenFrom: 40,
  eyeHeightMetres: 1.3,
};
const playerCombats = new WeakMap<ActorSystem, PlayerCombat>();
const combatFor = (system: ActorSystem): PlayerCombat => playerCombats.get(system)!;
const makeSystem = (
  isSolid: SolidAt = FLOOR,
  results: string[] = [],
  sounds: string[] = [],
  options: { weaponHits?: number[]; seed?: number; smokeClear?: (origin: Vec3, target: Vec3) => boolean } = {},
) => {
  const { weaponHits = [], seed = 0 } = options;
  const system = new ActorSystem({
    seed,
    player: () => blockedPlayer,
    isSolid,
    isOpaque: isSolid,
    smokeClear: options.smokeClear,
    blockSize: BLOCK_SIZE,
    physics: physicsFor(SCALE),
    tuning: TEST_SENSE_TUNING,
    actorFigureFiles: FIGURES,
    dayPhase: () => dayStateAtHour(12),
    hurtPlayer: () => undefined,
    onMeleeResult: (result) => results.push(result.id === undefined ? 'miss' : 'hit'),
    onSound: (event) => sounds.push(event),
  });
  playerCombats.set(system, new PlayerCombat(system, undefined, { onWeaponHit: (uid) => weaponHits.push(uid) }));
  return system;
};

const makeTarget = (system: ActorSystem, type: ActorDef = SHAMBLER) => {
  const id = system.add(type, [0, 1, 4], [0, 0, 1]);
  const actor = system.store.get(id)!;
  actor.body.onGround = true;
  system.setFrozen(true);
  return { id, actor };
};

const regionRay = (
  actor: Actor,
  id: number,
  region: 'head' | 'torso' | 'leftArm' | 'rightArm' | 'leftLeg' | 'rightLeg',
): { origin: Vec3; direction: Vec3 } => {
  const posed = posedHumanoidRegionBoxes(
    actorPoseInputFor(actor, id, { blockSize: BLOCK_SIZE, actorFigureFiles: FIGURES }),
  );
  const box = region === 'head' ? posed.head.find((candidate) => candidate.bone === 'head')! : posed[region][0]!;
  const { center } = box;
  const front = [-actor.facing[0], 0, -actor.facing[2]] as Vec3;
  const origin: Vec3 = [
    center[0] + (front[0] * 0.75) / BLOCK_SIZE,
    center[1] + 1,
    center[2] + (front[2] * 0.75) / BLOCK_SIZE,
  ];
  const delta: Vec3 = [center[0] - origin[0], center[1] - origin[1], center[2] - origin[2]];
  const length = Math.hypot(...delta);
  return { origin, direction: delta.map((value) => value / length) as Vec3 };
};
const headRay = (actor: Actor, id: number) => regionRay(actor, id, 'head');

it('bounds actor contact by a nearer destructible surface, without carrying a breaking melee blow onward', () => {
  const system = makeSystem();
  const { actor, id } = makeTarget(system);
  const ray = headRay(actor, id);
  expect(
    system.resolvePlayerMelee(ray.origin, ray.direction, BASE_WEAPON, {
      isFist: false,
      stopAtBlocks: 0,
    }),
  ).toBe(false);
  expect(system.resolvePlayerMelee(ray.origin, ray.direction, BASE_WEAPON, { isFist: false })).toBe(true);
});

const start = (
  system: ActorSystem,
  ray: { origin: Vec3; direction: Vec3 },
  profile: MeleeProfile = 'blunt',
  weapon: MeleeWeapon = BASE_WEAPON,
) =>
  combatFor(system).beginMeleeSwing({
    ...ray,
    weapon,
    profile,
    hand: 'right',
    twoHanded: false,
    hands: { right: 11, left: null },
  });

const advance = (
  system: ActorSystem,
  time: number,
  hands: { right: number | null; left: number | null } = { right: 11, left: null },
) => {
  combatFor(system).tick(time, hands);
  system.tick(time, 0);
};

const actionPose = (overrides: Partial<MeleeActionState> = {}): MeleeActionState => ({
  profile: 'blunt',
  hand: 'right',
  twoHanded: false,
  cooldown: 0.8,
  contactAt: 0.25,
  aimYaw: 0.7,
  aimPitch: -0.3,
  elapsed: 0,
  hitResolved: false,
  origin: [1, 2, 3],
  direction: [0, 0, -1],
  hands: { right: 11, left: null },
  weapon: BASE_WEAPON,
  ...overrides,
});

describe('melee pose and contact contract', () => {
  it('reports one weapon-wear event at confirmed contact and none on a miss', () => {
    const hits: number[] = [];
    const system = makeSystem(FLOOR, [], [], { weaponHits: hits });
    const target = makeTarget(system);
    const ray = headRay(target.actor, target.id);
    expect(start(system, ray, 'blunt', BASE_WEAPON)).toBe(true);
    advance(system, 0.25);
    advance(system, 0.8);
    expect(hits).toEqual([11]);

    const misses: number[] = [];
    const missSystem = makeSystem(FLOOR, [], [], { weaponHits: misses });
    expect(start(missSystem, { origin: [100, 2, 100], direction: [1, 0, 0] })).toBe(true);
    advance(missSystem, 0.25);
    expect(misses).toEqual([]);
  });

  it('caps contact wind-up and shares the click-locked contact ray with the displayed pose', () => {
    const fraction = 0.4;
    const cap = 0.25;
    expect(meleeContactTime(0.8, fraction, cap)).toBe(cap);
    expect(meleeContactTime(1.1, fraction, cap)).toBe(cap);
    expect(meleeContactTime(0.5, fraction, cap)).toBeCloseTo(0.5 * fraction);
    const action = actionPose({ profile: 'pierce', contactAt: meleeContactTime(0.8, fraction, cap) });
    expect(meleePoseAndContact(action, 0.24, false).contactRay).toBeUndefined();
    const contact = meleePoseAndContact(action, action.contactAt, false);
    expect(contact.contactRay).toEqual({ origin: [1, 2, 3], direction: [0, 0, -1] });
    expect(contact.viewOrientation).toEqual({ yaw: 0.7, pitch: -0.3 });
    expect(contact.right.offset[2]).toBeLessThan(0);
    expect(meleePoseAndContact({ ...action, hitResolved: true }, action.contactAt, false).contactRay).toBeUndefined();
  });

  it('enters ready only for held right mouse with a melee item or empty hands, outside debug build and locks', () => {
    const input = {
      rightMouseHeld: true,
      meleeWeaponHeld: true,
      handsEmpty: false,
      debugBuild: false,
      inputLocked: false,
    };
    expect(shouldEnterMeleeReady(input)).toBe(true);
    expect(shouldEnterMeleeGuard({ ...input, meleeWeaponHeld: false })).toBe(true);
    expect(shouldEnterMeleeGuard({ ...input, firearmHeld: true })).toBe(false);
    expect(shouldEnterMeleeReady({ ...input, rightMouseHeld: false })).toBe(false);
    expect(shouldEnterMeleeReady({ ...input, meleeWeaponHeld: false })).toBe(false);
    expect(shouldEnterMeleeReady({ ...input, meleeWeaponHeld: false, handsEmpty: true })).toBe(true);
    expect(shouldEnterMeleeReady({ ...input, debugBuild: true })).toBe(false);
    expect(shouldEnterMeleeReady({ ...input, inputLocked: true })).toBe(false);
  });

  it('dispatches an empty-hand primary click to a punch only from en-garde', () => {
    const action = { kind: 'fists' as const };
    const readiness = {
      rightMouseHeld: false,
      meleeWeaponHeld: false,
      handsEmpty: true,
      debugBuild: false,
      inputLocked: false,
    };
    expect(primaryMeleeAction(action, readiness)).toBeUndefined();
    expect(primaryMeleeAction(action, { ...readiness, rightMouseHeld: true })).toEqual({ kind: 'swing' });
  });

  it('supports an aimed firearm only with an empty off hand and raises an active off-hand item', () => {
    const inventory = new Inventory(registry);
    const firearm = inventory.create('revolver_357');
    expect(inventory.add(firearm, { kind: 'hand', side: 'right' })).toBe(true);
    const readiness = { uid: firearm.uid, progress: 1, aimingDownSights: false };
    expect(firearmAimOffHand(inventory.hands, readiness)).toEqual({
      side: 'left',
      firearmSide: 'right',
      mode: 'support',
    });
    expect(firearmAimOffHand(inventory.hands, readiness, true)).toBeUndefined();
    const flashlight = inventory.create('flashlight');
    expect(inventory.add(flashlight, { kind: 'hand', side: 'left' })).toBe(true);
    expect(firearmAimOffHand(inventory.hands, readiness)).toBeUndefined();
    expect(toggleLight(registry, flashlight)).toBeUndefined();
    expect(firearmAimOffHand(inventory.hands, readiness)).toEqual({
      side: 'left',
      firearmSide: 'right',
      mode: 'active',
    });
  });

  it('raises both hands from rest in the shared en-garde pose', () => {
    expect(readyMeleePose(false).right.offset).toEqual([0, 0, 0]);
    expect(readyMeleePose(false).left.offset).toEqual([0, 0, 0]);
    const ready = readyMeleePose(true, registry.figures.get('player')!.holds);
    for (const side of ['right', 'left'] as const) {
      expect(ready[side].offset[1]).toBeGreaterThan(0);
    }
  });

  it('keeps the firearm-ready pose unchanged when guard tuning changes', () => {
    const holds = structuredClone(registry.figures.get('player')!.holds);
    const firearmReady = readyFirearmPose('right', holds);
    holds.guardPrimary.offset[1] += 1;
    holds.guardSupport.offset[1] += 1;
    expect(readyFirearmPose('right', holds)).toEqual(firearmReady);
  });

  it('eases fist-only torso yaw monotonically to a strike-side peak at contact and back to the unchanged rest pose', () => {
    const Steps = 8;
    for (const side of ['right', 'left'] as const) {
      const action = actionPose({ profile: 'fists', hand: side });
      const startPose = meleePoseAndContact(action, 0, false);
      const contactPose = meleePoseAndContact(action, action.contactAt, false);
      const restPose = meleePoseAndContact(action, action.cooldown, false);
      const strikeSideYaw = (elapsed: number) =>
        meleePoseAndContact(action, elapsed, false).torsoYaw! * (side === 'right' ? 1 : -1);
      expect(startPose.torsoYaw).toBe(0);
      const peak = strikeSideYaw(action.contactAt);
      expect(peak).toBeGreaterThan(0);
      let previous = 0;
      for (let step = 1; step <= Steps; step += 1) {
        const yaw = strikeSideYaw((action.contactAt * step) / Steps);
        expect(yaw).toBeGreaterThanOrEqual(previous);
        previous = yaw;
      }
      for (let step = 1; step <= Steps; step += 1) {
        const yaw = strikeSideYaw(action.contactAt + ((action.cooldown - action.contactAt) * step) / Steps);
        expect(yaw).toBeLessThanOrEqual(previous);
        expect(yaw).toBeLessThanOrEqual(peak);
        previous = yaw;
      }
      expect(restPose.torsoYaw).toBe(0);
      expect(restPose.right.offset).toEqual([0, 0, 0]);
      expect(restPose.left.offset).toEqual([0, 0, 0]);
      for (const pose of [startPose, contactPose, restPose]) {
        expect(pose.viewOrientation).toEqual({ yaw: action.aimYaw, pitch: action.aimPitch });
      }
    }
  });
});

describe('player melee action', () => {
  it('charges melee and sprint equally for equal actual stamina, but not rejected swings', () => {
    const melee = staminaBody.spawnNeeds;
    const sprint = staminaBody.spawnNeeds;
    const combat = combatFor(makeSystem());
    const swing = {
      origin: [0, 2, 2] as Vec3,
      direction: [1, 0, 0] as Vec3,
      weapon: BASE_WEAPON,
      profile: 'blunt' as const,
      twoHanded: false,
      hands: { right: 11, left: null },
    };
    expect(startPlayerMelee(combat, melee, swing, staminaRules)).toBe('started');
    stepStamina(sprint, BASE_WEAPON.stamina / staminaRules.sprintPerSimSecond, true, staminaRules);
    expect(melee).toEqual(sprint);
    expect(melee.calories).toBeLessThan(staminaBody.spawnNeeds.calories);
    expect(melee.hydration).toBeLessThan(staminaBody.spawnNeeds.hydration);
    expect(melee.fatigue).toBeGreaterThan(staminaBody.spawnNeeds.fatigue);
    const before = { ...melee };
    expect(startPlayerMelee(combat, melee, swing, staminaRules)).toBe('busy');
    expect(melee).toEqual(before);
    const tired = { ...staminaBody.spawnNeeds, stamina: BASE_WEAPON.stamina / 2 };
    const tiredBefore = { ...tired };
    expect(startPlayerMelee(combat, tired, swing, staminaRules)).toBe('too-tired');
    expect(tired).toEqual(tiredBefore);
  });

  it('does no damage before contact, then resolves exactly once at the bounded contact tick using click-time aim', () => {
    const results: string[] = [];
    const system = makeSystem(FLOOR, results);
    const { id, actor } = makeTarget(system);
    const ray = headRay(actor, id);
    expect(system.aimAt(ray.origin, ray.direction, BASE_WEAPON)?.inReach).toBe(true);
    const initialHealth = actor.regions.head!;
    const needs = staminaBody.spawnNeeds;
    expect(
      startPlayerMelee(
        combatFor(system),
        needs,
        {
          ...ray,
          weapon: BASE_WEAPON,
          profile: 'blunt',
          hand: 'right',
          twoHanded: false,
          hands: { right: 11, left: null },
        },
        staminaRules,
      ),
    ).toBe('started');
    expect(needs.stamina).toBe(96);
    expect(actor.regions.head).toBe(initialHealth);
    expect(combatFor(system).activeMeleeAction?.contactAt).toBe(
      meleeContactTime(BASE_WEAPON.cooldown, BASE_WEAPON.contactFraction!, BASE_WEAPON.windupCapSimSeconds!),
    );

    // The player turns more than 30 degrees; the in-flight action keeps its captured ray.
    const turnedDirection: Vec3 = [1, 0, 0];
    expect(
      Math.acos(
        ray.direction[0] * turnedDirection[0] +
          ray.direction[1] * turnedDirection[1] +
          ray.direction[2] * turnedDirection[2],
      ),
    ).toBeGreaterThan(Math.PI / 6);
    for (let tick = 0; tick < 4; tick++) {
      advance(system, 0.05);
    }
    expect(actor.regions.head).toBe(initialHealth);
    expect(results).toEqual([]);
    advance(system, 0.05);
    expect(actor.regions.head).toBe(initialHealth - BASE_WEAPON.damage);
    expect(results).toEqual(['hit']);
    for (let tick = 0; tick < 16; tick++) {
      advance(system, 0.05);
    }
    expect(actor.regions.head).toBe(initialHealth - BASE_WEAPON.damage);
    expect(results).toHaveLength(1);
    expect(combatFor(system).snapshotState().playerAttackWait).toBe(0);
  });

  it('refuses a zero-stamina swing even when its weapon has no stamina cost', () => {
    const fixtureBody = new Body(BODY_TUNING_FIXTURE);
    const rules = fixtureBody.staminaRules;
    const needs = fixtureBody.spawnNeeds;
    stepStamina(needs, needs.stamina / rules.sprintPerSimSecond + 1, true, rules);
    expect(needs.stamina).toBe(0);
    const system = makeSystem();
    const missRay = { origin: [0, 2, 2] as Vec3, direction: [1, 0, 0] as Vec3 };

    expect(
      startPlayerMelee(
        combatFor(system),
        needs,
        {
          ...missRay,
          weapon: { ...BASE_WEAPON, stamina: 0 },
          profile: 'blunt',
          twoHanded: false,
          hands: { right: 11, left: null },
        },
        rules,
      ),
    ).toBe('too-tired');
    expect(combatFor(system).activeMeleeAction).toBeUndefined();
    expect(needs.stamina).toBe(0);
  });

  it('starts the authored regeneration delay when a melee cost empties stamina', () => {
    const needs = { ...staminaBody.spawnNeeds, stamina: BASE_WEAPON.stamina! };
    const system = makeSystem();
    const missRay = { origin: [0, 2, 2] as Vec3, direction: [1, 0, 0] as Vec3 };

    expect(
      startPlayerMelee(
        combatFor(system),
        needs,
        {
          ...missRay,
          weapon: BASE_WEAPON,
          profile: 'blunt',
          twoHanded: false,
          hands: { right: 11, left: null },
        },
        staminaRules,
      ),
    ).toBe('started');
    expect(needs.stamina).toBe(0);
    expect(needs.staminaRegenDelayRemainingSimSeconds).toBe(BODY_TUNING_FIXTURE.staminaRegenDelaySimSeconds);
  });

  it('spends stamina and cooldown on a miss or wall impact, but refuses tired and overlapping starts', () => {
    const results: string[] = [];
    const sounds: string[] = [];
    const missSystem = makeSystem(FLOOR, results, sounds);
    makeTarget(missSystem);
    const missRay = { origin: [0, 2, 2] as Vec3, direction: [1, 0, 0] as Vec3 };
    const needs = { ...staminaBody.spawnNeeds, stamina: 3 };
    expect(
      startPlayerMelee(
        combatFor(missSystem),
        needs,
        {
          ...missRay,
          weapon: BASE_WEAPON,
          profile: 'fists',
          twoHanded: false,
          hands: { right: 11, left: null },
        },
        staminaRules,
      ),
    ).toBe('too-tired');
    expect(needs.stamina).toBe(3);
    expect(combatFor(missSystem).activeMeleeAction).toBeUndefined();
    needs.stamina = 100;
    expect(
      startPlayerMelee(
        combatFor(missSystem),
        needs,
        {
          ...missRay,
          weapon: BASE_WEAPON,
          profile: 'blunt',
          hand: 'right',
          twoHanded: false,
          hands: { right: 11, left: null },
        },
        staminaRules,
      ),
    ).toBe('started');
    expect(needs.stamina).toBe(96);
    expect(start(missSystem, missRay)).toBe(false);
    expect(needs.stamina).toBe(96);
    for (let tick = 0; tick < 5; tick++) {
      advance(missSystem, 0.05);
    }
    expect(results).toEqual(['miss']);
    expect(sounds).toContain(BASE_WEAPON.swingSound);
    expect(sounds).not.toContain(BASE_WEAPON.hitSound);
    expect(combatFor(missSystem).snapshotState().playerAttackWait).toBeCloseTo(0.55);

    const unblocked = makeSystem();
    const { id, actor: target } = makeTarget(unblocked);
    const ray = headRay(target, id);
    const aim = unblocked.aimAt(ray.origin, ray.direction, BASE_WEAPON)!;
    const midDistanceBlocks = (aim.distanceMetres / BLOCK_SIZE) * 0.5;
    const wallPoint = ray.origin.map((value, axis) => value + ray.direction[axis]! * midDistanceBlocks);
    const wallCell = wallPoint.map(Math.floor);
    const solid = (x: number, y: number, z: number) =>
      y === 0 || (x === wallCell[0] && y === wallCell[1] && z === wallCell[2]);
    const wallResults: string[] = [];
    const wallSystem = makeSystem(solid, wallResults);
    const wallTarget = makeTarget(wallSystem);
    const wallRay = headRay(wallTarget.actor, wallTarget.id);
    expect(wallSystem.aimAt(wallRay.origin, wallRay.direction, BASE_WEAPON)).toBeUndefined();
    expect(start(wallSystem, wallRay)).toBe(true);
    for (let tick = 0; tick < 5; tick++) {
      advance(wallSystem, 0.05);
    }
    expect(wallResults).toEqual(['miss']);
    expect(wallTarget.actor.regions.head).toBe(SHAMBLER.regions.head);
    expect(combatFor(wallSystem).snapshotState().playerAttackWait).toBeCloseTo(0.55);
  });

  it('hides smoke-obscured aim metadata but still resolves blind strikes and bullets', () => {
    let obscured = false;
    const system = makeSystem(FLOOR, [], [], { smokeClear: () => !obscured });
    const { id, actor } = makeTarget(system);
    const ray = headRay(actor, id);
    expect(system.aimAt(ray.origin, ray.direction, BASE_WEAPON)).toBeDefined();
    const before = actor.regions.head!;
    obscured = true;
    expect(system.aimAt(ray.origin, ray.direction, BASE_WEAPON)).toBeUndefined();
    expect(start(system, ray)).toBe(true);
    advance(system, 0.25);
    expect(actor.regions.head!).toBeLessThan(before);
    const ammo = [...registry.items.values()].find((item) => item.ammo && item.ammo.damage > 0)!.ammo!;
    const blindRay = headRay(actor, id);
    expect(system.aimAt(blindRay.origin, blindRay.direction, BASE_WEAPON)).toBeUndefined();
    expect(system.firePellets(projectileShot(ammo, blindRay.origin, [blindRay.direction])).hits).toBeGreaterThan(0);
  });

  it.each([
    {
      profile: 'fists' as const,
      expected: FISTS_MELEE.hitSound,
      weapon: FISTS_MELEE,
      hands: { right: null, left: null },
    },
    {
      profile: 'blunt' as const,
      expected: BASE_WEAPON.hitSound,
      weapon: BASE_WEAPON,
      hands: { right: 11, left: null },
    },
  ])('preserves $profile hit sound through live ticks and restored actions', ({ profile, expected, weapon, hands }) => {
    const originalSounds: string[] = [];
    const original = makeSystem(FLOOR, [], originalSounds);
    const { id, actor } = makeTarget(original);
    const ray = headRay(actor, id);
    expect(combatFor(original).beginMeleeSwing({ ...ray, weapon, profile, twoHanded: false, hands })).toBe(true);
    for (let tick = 0; tick < 4; tick++) {
      advance(original, 0.05, hands);
    }

    const restoredSounds: string[] = [];
    const restored = makeSystem(FLOOR, [], restoredSounds);
    restored.restoreState(original.snapshotState(), (type) => (type === SHAMBLER.id ? SHAMBLER : undefined));
    combatFor(restored).restoreState(combatFor(original).snapshotState(), registry);
    restored.setFrozen(true);
    advance(original, 0.05, hands);
    advance(restored, 0.05, hands);
    for (const sounds of [originalSounds, restoredSounds]) {
      expect(sounds.filter((event) => event === BASE_WEAPON.hitSound || event === FISTS_MELEE.hitSound)).toEqual([
        expected,
      ]);
    }
  });

  it('saves the remaining phase, hits once after restore, alternates fists, and cancels when hands change', () => {
    const originalResults: string[] = [];
    const original = makeSystem(FLOOR, originalResults);
    const { id, actor } = makeTarget(original);
    const ray = headRay(actor, id);
    expect(start(original, ray)).toBe(true);
    for (let tick = 0; tick < 4; tick++) {
      advance(original, 0.05);
    }
    const initialHealth = actor.regions.head!;
    const state = original.snapshotState();
    const actionState = combatFor(original).snapshotState();
    const restoredResults: string[] = [];
    const restored = makeSystem(FLOOR, restoredResults);
    restored.restoreState(state, (type) => (type === SHAMBLER.id ? SHAMBLER : undefined));
    combatFor(restored).restoreState(actionState, registry);
    restored.setFrozen(true);
    expect(combatFor(restored).activeMeleeAction?.elapsed).toBe(0.2);
    for (const system of [original, restored]) {
      advance(system, 0.05);
      expect(system.store.get(id)?.regions.head).toBe(initialHealth - BASE_WEAPON.damage);
      for (let tick = 0; tick < 16; tick++) {
        advance(system, 0.05);
      }
    }
    expect(originalResults).toHaveLength(1);
    expect(restoredResults).toHaveLength(1);

    const first: MeleeWeapon = FISTS_MELEE;
    const heldOffhand = makeSystem();
    expect(
      combatFor(heldOffhand).beginMeleeSwing({
        ...ray,
        weapon: first,
        profile: 'fists',
        hand: 'right',
        twoHanded: false,
        hands: { right: null, left: 12 },
      }),
    ).toBe(true);
    expect(combatFor(heldOffhand).activeMeleeAction?.hand).toBe('right');
    for (let tick = 0; tick < 16; tick++) {
      advance(heldOffhand, 0.05, { right: null, left: 12 });
    }
    expect(
      combatFor(heldOffhand).beginMeleeSwing({
        ...ray,
        weapon: first,
        profile: 'fists',
        twoHanded: false,
        hands: { right: null, left: null },
      }),
    ).toBe(true);
    expect(
      combatFor(heldOffhand).activeMeleeAction?.hand,
      'a right-only jab does not consume the next alternating fist',
    ).toBe('right');

    const fists = makeSystem();
    expect(
      combatFor(fists).beginMeleeSwing({
        ...ray,
        weapon: first,
        profile: 'fists',
        twoHanded: false,
        hands: { right: null, left: null },
      }),
    ).toBe(true);
    expect(combatFor(fists).activeMeleeAction?.hand).toBe('right');
    for (let tick = 0; tick < 16; tick++) {
      advance(fists, 0.05, { right: null, left: null });
    }
    expect(
      combatFor(fists).beginMeleeSwing({
        ...ray,
        weapon: first,
        profile: 'fists',
        twoHanded: false,
        hands: { right: null, left: null },
      }),
    ).toBe(true);
    expect(combatFor(fists).activeMeleeAction?.hand).toBe('left');

    const swapping = makeSystem();
    const { id: swapId, actor: swapTarget } = makeTarget(swapping);
    expect(start(swapping, headRay(swapTarget, swapId))).toBe(true);
    const health = swapTarget.regions.head;
    advance(swapping, 0.1, { right: 12, left: null });
    expect(combatFor(swapping).activeMeleeAction).toBeUndefined();
    for (let tick = 0; tick < 10; tick++) {
      advance(swapping, 0.1, { right: 12, left: null });
    }
    expect(swapTarget.regions.head).toBe(health);
    expect(combatFor(swapping).snapshotState().playerAttackWait).toBe(0);
  });

  it('scales a swing impulse with the strength of the striker wherever its class feeds strength', () => {
    const meleeClass = [...registry.meleeClasses.values()].find(
      (candidate) => candidate.attributes?.impulse?.strength,
    )!;
    const swing = (strength: number) =>
      resolvePlayerMeleeWeapon(FISTS_MELEE, meleeClass, { attributes: { strength } }, 1).impulse;
    expect(swing(2 * ATTRIBUTE_AVERAGE)).toBeGreaterThan(swing(ATTRIBUTE_AVERAGE));
    expect(swing(ATTRIBUTE_AVERAGE / 2)).toBeLessThan(swing(ATTRIBUTE_AVERAGE));
  });

  it('applies injured-arm cooldown slowdown to fist swings', () => {
    const uninjured = resolvePlayerMeleeWeapon(FISTS_MELEE, undefined, {}, 1);
    const injuredBody = new Body(BODY_TUNING_FIXTURE);
    injuredBody.impact(1, 'rightArm');
    const injured = resolvePlayerMeleeWeapon(FISTS_MELEE, undefined, {}, injuredBody.consequences.swingSlowdown);

    expect(injured.cooldown).toBeGreaterThan(uninjured.cooldown);
  });

  it('lets a weapon override every class contact default and divides its cooldown by its own speed', () => {
    const defaults = fixtureMeleeClass({ damageVariance: 0.3, speedMultiplier: 1.5 });
    const base: MeleeWeapon = { ...FISTS_MELEE, damage: 1, reach: 3, cooldown: 1 };
    const overridden = resolveMeleeWeapon(
      {
        ...base,
        type: 'blunt',
        damageVariance: 0,
        headDamageMultiplier: 2.5,
        limbDamageMultiplier: 0.75,
        speedMultiplier: 2,
      },
      defaults,
    );
    expect(overridden).toMatchObject({
      damageVariance: 0,
      headDamageMultiplier: 2.5,
      limbDamageMultiplier: 0.75,
      speedMultiplier: 2,
      cooldown: base.cooldown / 2,
    });
  });

  it('a class with the larger head multiplier takes fewer head hits to kill', () => {
    const withoutDismemberment: ActorDef = {
      ...SHAMBLER,
      dismember: { chance: 0, headOnKillChance: 0 },
    };
    const MaxHits = 20;
    const hitsToKill = (meleeClass: MeleeClassDef): number => {
      const system = makeSystem();
      const { id, actor } = makeTarget(system, withoutDismemberment);
      const weapon = resolveMeleeWeapon(
        { ...FISTS_MELEE, damage: SHAMBLER.regions.head! / 4, reach: 3, cooldown: 1, type: 'blunt' },
        meleeClass,
      );
      let hits = 0;
      while (system.store.get(id) && hits < MaxHits) {
        const ray = headRay(actor, id);
        system.swing(ray.origin, ray.direction, weapon);
        hits += 1;
      }
      return hits;
    };
    const lowHead = hitsToKill(fixtureMeleeClass({ headDamageMultiplier: 1 }));
    const highHead = hitsToKill(fixtureMeleeClass({ headDamageMultiplier: 3 }));

    expect(lowHead).toBeLessThan(MaxHits);
    expect(highHead).toBeLessThan(lowHead);
  });

  it('cut contact severs a limb where equal blunt damage does not', () => {
    const withoutDismemberment: ActorDef = {
      ...SHAMBLER,
      dismember: { chance: 0, headOnKillChance: 0 },
    };
    const armHealth = SHAMBLER.regions.leftArm!;
    const bluntScale = registry.meleeClasses.get('blunt')!.limbDamageMultiplier;
    const cutScale = registry.meleeClasses.get('cut')!.limbDamageMultiplier;
    const sameBaseDamage = armHealth / ((bluntScale + cutScale) / 2);
    const remainingArm = (type: 'blunt' | 'cut'): number => {
      const system = makeSystem();
      const { id, actor } = makeTarget(system, withoutDismemberment);
      const weapon = resolveMeleeWeapon(
        { ...FISTS_MELEE, damage: sameBaseDamage, damageVariance: 0, reach: 3, cooldown: 1, type },
        registry.meleeClasses.get(type)!,
      );
      const ray = regionRay(actor, id, 'leftArm');
      system.swing(ray.origin, ray.direction, weapon);
      return actor.regions.leftArm!;
    };

    expect(remainingArm('cut')).toBe(0);
    expect(remainingArm('blunt')).toBeGreaterThan(0);
  });

  it('keeps the dismemberment stream aligned when damage spread is zero', () => {
    const withoutDismemberment: ActorDef = {
      ...SHAMBLER,
      dismember: { chance: 0, headOnKillChance: 0 },
    };
    const hitWithVariance = (damageVariance: number) => {
      const system = makeSystem(FLOOR, [], [], { seed: 419 });
      const { id, actor } = makeTarget(system, withoutDismemberment);
      const ray = regionRay(actor, id, 'torso');
      const weapon = resolveMeleeWeapon(
        { ...FISTS_MELEE, damage: 1, reach: 3, cooldown: 1, type: 'blunt', damageVariance },
        registry.meleeClasses.get('blunt')!,
      );
      expect(system.swing(ray.origin, ray.direction, weapon)).toBe(id);
      return actor.dismemberRng.state();
    };

    expect(hitWithVariance(0)).toEqual(hitWithVariance(registry.meleeClasses.get('blunt')!.damageVariance));
  });

  it('a class with the larger damage variance spreads seeded contact damage wider, within its variance', () => {
    const withoutDismemberment: ActorDef = {
      ...SHAMBLER,
      dismember: { chance: 0, headOnKillChance: 0 },
    };
    const Narrow = 0.1;
    const Wide = 0.5;
    const contactDamage = (damageVariance: number, seed: number): number => {
      const system = makeSystem(FLOOR, [], [], { seed });
      const { id, actor } = makeTarget(system, withoutDismemberment);
      const weapon = resolveMeleeWeapon(
        { ...FISTS_MELEE, damage: 1, reach: 3, cooldown: 1, type: 'blunt' },
        fixtureMeleeClass({ damageVariance }),
      );
      const ray = regionRay(actor, id, 'torso');
      system.swing(ray.origin, ray.direction, weapon);
      return SHAMBLER.regions.torso! - actor.regions.torso!;
    };
    const seeds = [1, 2, 3, 4, 5, 6, 7, 8];
    const steady = contactDamage(0, seeds[0]!);
    expect(steady).toBeGreaterThan(0);
    const span = (damageVariance: number) => {
      const samples = seeds.map((seed) => contactDamage(damageVariance, seed));
      for (const sample of samples) {
        expect(sample).toBeGreaterThanOrEqual(steady * (1 - damageVariance) - 1e-9);
        expect(sample).toBeLessThanOrEqual(steady * (1 + damageVariance) + 1e-9);
      }
      return Math.max(...samples) - Math.min(...samples);
    };

    expect(span(0)).toBe(0);
    expect(span(Narrow)).toBeGreaterThan(0);
    expect(span(Narrow)).toBeLessThan(span(Wide));
    expect(contactDamage(Wide, 31)).toBe(contactDamage(Wide, 31));
  });
});

/** A melee class row of the test's own: neutral multipliers and no spread unless the case sets them. */
const fixtureMeleeClass = (overrides: Partial<MeleeClassDef>): MeleeClassDef => ({
  id: 'fixture-class',
  pose: 'blunt',
  damageVariance: 0,
  headDamageMultiplier: 1,
  limbDamageMultiplier: 1,
  speedMultiplier: 1,
  ...overrides,
});
