import type { ItemDef, Registry } from '@skelly/engine/content';
import { type ActorRegions, posedHumanoidRegionBoxes } from '@skelly/engine/internal/core/actorRegions.ts';
import { HUMANOID_REGION_NAMES } from '@skelly/engine/internal/core/humanoidRegionNames.ts';
import { type PelletShot, projectileShot } from '@skelly/engine/internal/core/pellets.ts';
import { VehicleOccupancy } from '@skelly/engine/internal/core/vehicleOccupancy.ts';
import {
  FirearmMechanics,
  type FirearmShotInput,
  type FirearmTrajectory,
} from '@skelly/engine/internal/game/firearmHandling.ts';
import type { ResolvedFirearmTrajectory } from '@skelly/engine/internal/game/session.ts';
import { HandlingQueue, Inventory, type Item } from '@skelly/engine/inventory';
import { actorPoseInputFor, type HumanoidHitRegion } from '@skelly/engine/pose';
import { createSession, IDLE } from '@skelly/engine/session';
import { projectVehicleParts } from '@skelly/engine/vehicles';
import { makeScale, type Vec3, World } from '@skelly/engine/world';
import type { ModelBox } from '@skelly/thing-core/schema';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { PLAYER } from './playerFixture.ts';
import { chargedRifle, rifleAmmunition } from './rifleFixture.ts';

const registry = baseRegistry();
const RIFLES = ['rifle_assault', 'rifle_ak'] as const;
const BLOCK = 0.5;

/** Aimed down the sights, so the round flies along the view: straight ahead (-z) at eye height. */
const shotInput = (item: Item): FirearmShotInput => ({
  item,
  seed: 71,
  simTime: 1,
  feet: [0, 0, 0],
  eye: [0, PLAYER.eye / BLOCK, 0],
  yaw: 0,
  pitch: 0,
  aimFrame: { yaw: 0, pitch: 0 },
  blockSize: BLOCK,
  ready: true,
  sprinting: false,
  aimingDownSights: true,
});

const runtime = (
  onTrajectory?: (trajectory: ResolvedFirearmTrajectory) => void,
  isSolid: (x: number, y: number, z: number) => boolean = (_x, y) => y < 0,
) =>
  createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world: new World(),
    isSolid,
    isOpaque: () => false,
    scale: makeScale(BLOCK),
    seed: 71,
    start: 0,
    spawn: [0, 0, 0],
    ready: () => true,
    controls: {
      active: () => false,
      intent: () => IDLE,
      yaw: () => 0,
      pitch: () => 0,
      walking: () => false,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
    ...(onTrajectory ? { onFirearmTrajectory: onTrajectory } : {}),
  });

type AmmoData = NonNullable<ItemDef['ammo']>;

/** Region health a projectile should take: the cartridge's damage, scaled on the head, less the region's resistance. */
const expectedLoss = (ammo: AmmoData, region: HumanoidHitRegion, before: ActorRegions): number => {
  const shambler = registry.actors.get('shambler')!;
  const scale = region === 'head' ? (ammo.headDamageMultiplier ?? 1) : 1;
  const resistance = shambler.damageResistance?.[ammo.damageKind]?.[region] ?? 0;
  return Math.min(before[region]!, ammo.damage * scale * (1 - resistance));
};

const changedRegions = (before: ActorRegions, after: ActorRegions): HumanoidHitRegion[] =>
  HUMANOID_REGION_NAMES.filter((region) => after[region] !== before[region]);

describe('rifle hits', () => {
  it('fires one projectile with its chambered cartridge’s ammo data, for each rifle calibre', () => {
    for (const type of RIFLES) {
      const { cartridge } = rifleAmmunition(registry, type);
      const ammo = registry.items.get(cartridge)!.ammo!;
      // Content unlike any built-in number, so the shot can only match it by reading the cartridge.
      const changed: Registry = { ...registry, items: new Map(registry.items) };
      changed.items.set(cartridge, {
        ...registry.items.get(cartridge)!,
        ammo: {
          ...ammo,
          damage: ammo.damage * 2,
          impulse: ammo.impulse * 3,
          rangeMetres: ammo.rangeMetres / 2,
          headDamageMultiplier: (ammo.headDamageMultiplier ?? 1) * 1.5,
        },
      });
      const inventory = new Inventory(changed);
      const queue = new HandlingQueue(inventory);
      const shots: PelletShot[] = [];
      const pose = shotInput(inventory.create(type));
      const mechanics = new FirearmMechanics(inventory, queue, {
        blockSize: BLOCK,
        pose: () => pose,
        onEjection: () => undefined,
        onShot: (shot) => shots.push(shot),
      });
      const { rifle } = chargedRifle(inventory, queue, mechanics, { type, rounds: 1 });
      expect(mechanics.fire({ ...shotInput(rifle) })).toBe(true);
      const loaded = changed.items.get(cartridge)!.ammo!;
      expect(shots).toEqual([
        expect.objectContaining({
          directions: [expect.any(Array)],
          damage: loaded.damage,
          impulse: loaded.impulse,
          rangeMetres: loaded.rangeMetres,
          diameterMm: loaded.diameterMm,
          headDamageMultiplier: loaded.headDamageMultiplier,
        }),
      ]);
    }
  });

  it('damages exactly the posed region a projectile’s ray crosses, scaled on the head', () => {
    const shambler = registry.actors.get('shambler')!;
    /**
     * A fresh shambler at `x`, shot from in front of and above `target`'s bulkiest posed box, through its drawn
     * voxels, so the ray is sized from the spawned body; returns the region the ray crosses first, if any.
     */
    const strike = (session: ReturnType<typeof runtime>, ammo: AmmoData, x: number, target: HumanoidHitRegion) => {
      const id = session.actors.add(shambler, [x, 0, -8]);
      const actor = session.actorStore.get(id)!;
      const [box] = [
        ...posedHumanoidRegionBoxes(
          actorPoseInputFor(actor, id, { blockSize: BLOCK, actorFigureFiles: stackActorFigureFiles(registry) }),
        )[target],
      ].sort((a, b) => b.voxelCount - a.voxelCount);
      const aim = box!.voxelCentroid;
      const front: Vec3 = [-actor.facing[0], 0, -actor.facing[2]];
      const origin: Vec3 = [aim[0] + (front[0] * 0.75) / BLOCK, aim[1] + 1, aim[2] + (front[2] * 0.75) / BLOCK];
      const length = Math.hypot(aim[0] - origin[0], aim[1] - origin[1], aim[2] - origin[2]);
      const direction = aim.map((value, axis) => (value - origin[axis]!) / length) as Vec3;
      const region = session.actors.aimAt(origin, direction, {
        type: ammo.damageKind,
        damage: 0,
        reach: ammo.rangeMetres,
        cooldown: 0,
        impulse: 0,
      })?.region as HumanoidHitRegion | undefined;
      const before = { ...actor.regions };
      expect(session.actors.firePellets(projectileShot(ammo, origin, [direction])).hits).toBe(region ? 1 : 0);
      expect(changedRegions(before, actor.regions)).toEqual(region ? [region] : []);
      if (region) {
        expect(before[region]! - actor.regions[region]!).toBeCloseTo(expectedLoss(ammo, region, before));
      }
      return region;
    };
    for (const type of RIFLES) {
      const ammo = registry.items.get(rifleAmmunition(registry, type).cartridge)!.ammo!;
      const session = runtime();
      // One shambler per region, far enough apart that no ray passes another.
      const struck = new Set(
        HUMANOID_REGION_NAMES.map((target, row) => strike(session, ammo, row * 6, target)).filter(
          (region) => region !== undefined,
        ),
      );
      expect(struck.has('head') && struck.size > 1).toBe(true);
    }
  });

  it('a session rifle shot damages the shambler in its line of fire by its cartridge’s data', () => {
    for (const type of RIFLES) {
      const session = runtime();
      const { rifle } = chargedRifle(session.inventory, session.queue, session.firearms, {
        type,
        rounds: 1,
        magazines: session.magazines,
      });
      const ammo = registry.items.get(rifle.firearm!.roundType!)!.ammo!;
      const actor = session.actorStore.get(session.actors.add(registry.actors.get('shambler')!, [0, 0, -6]))!;
      const before = { ...actor.regions };
      expect(session.firearms.fire(shotInput(rifle))).toBe(true);
      const [region, ...others] = changedRegions(before, actor.regions);
      expect([region !== undefined, others]).toEqual([true, []]);
      expect(before[region!]! - actor.regions[region!]!).toBeCloseTo(expectedLoss(ammo, region!, before));
    }
  });

  it('a presentation hook that rewrites the shot trajectory leaves the damage unchanged', () => {
    const damageWith = (onTrajectory?: (trajectory: FirearmTrajectory) => void): ActorRegions => {
      const session = runtime(onTrajectory);
      const { rifle } = chargedRifle(session.inventory, session.queue, session.firearms, {
        rounds: 1,
        magazines: session.magazines,
      });
      const actor = session.actorStore.get(session.actors.add(registry.actors.get('shambler')!, [0, 0, -6]))!;
      const before = { ...actor.regions };
      expect(session.firearms.fire(shotInput(rifle))).toBe(true);
      expect(changedRegions(before, actor.regions)).toHaveLength(1);
      return { ...actor.regions };
    };
    const scrambled = damageWith(({ directions }) => {
      for (const direction of directions) {
        (direction as number[]).splice(0, 3, 0, 1, 0);
      }
    });
    expect(scrambled).toEqual(damageWith());
  });

  it('a session shot at a parked vehicle stops at the vehicle', () => {
    const traces: ResolvedFirearmTrajectory['traces'][number][] = [];
    const session = runtime(({ traces: shot }) => traces.push(...shot));
    const id = session.inventory.registerVehicle({
      blueprint: 'hatchback',
      placementKey: 'rifle-vehicle-target',
      origin: [0, 0, -12],
      facing: 'e',
    });
    // Aim at the middle of the parked body's biggest convex piece; open ground lies behind it.
    const volume = ({ bounds }: { bounds: ModelBox }) =>
      [0, 1, 2].reduce((product, axis) => product * (bounds.max[axis]! - bounds.min[axis]!), 1);
    const [biggest] = projectVehicleParts(registry, id, session.inventory.vehicles.get(id)!, BLOCK)
      .flatMap((part) => part.hulls)
      .sort((a, b) => volume(b) - volume(a));
    const aim = [0, 1, 2].map(
      (axis) => biggest!.vertices.reduce((sum, vertex) => sum + vertex[axis]!, 0) / biggest!.vertices.length / BLOCK,
    );
    const { eye } = shotInput(session.inventory.create('rifle_assault'));
    const [dx, dy, dz] = aim.map((value, axis) => value - eye[axis]!) as Vec3;
    const yaw = Math.atan2(-dx, -dz);
    const pitch = Math.atan2(dy, Math.hypot(dx, dz));
    const { rifle } = chargedRifle(session.inventory, session.queue, session.firearms, {
      rounds: 1,
      magazines: session.magazines,
    });
    expect(session.firearms.fire({ ...shotInput(rifle), yaw, pitch, aimFrame: { yaw, pitch } })).toBe(true);
    const body = VehicleOccupancy.of(registry, session.inventory.vehicles, BLOCK);
    expect(traces).toHaveLength(1);
    // A shot at the cells the pieces fill would stop short of them or past them; it stops on the piece itself.
    const { origin, direction, endpoint } = traces[0]!;
    const exact = body.castRayAtHulls(origin.map((value) => value * BLOCK) as Vec3, direction, 100)!;
    const travelled = Math.hypot(...endpoint.map((value, axis) => (value - origin[axis]!) * BLOCK));
    expect(travelled).toBeCloseTo(exact.distance, 4);
  });

  it('a session shot stopped by a body marks no wall behind it, and a miss marks that wall', () => {
    // A wall across the line of fire, beyond where the shambler stands.
    const wallZ = -12;
    const fireAtWall = (withShambler: boolean) => {
      const traces: ResolvedFirearmTrajectory['traces'][number][] = [];
      const session = runtime(
        ({ traces: shot }) => traces.push(...shot),
        (_x, y, z) => y < 0 || z < wallZ,
      );
      const actor = withShambler
        ? session.actorStore.get(session.actors.add(registry.actors.get('shambler')!, [0, 0, -6]))!
        : undefined;
      const before = actor && { ...actor.regions };
      const { rifle } = chargedRifle(session.inventory, session.queue, session.firearms, {
        rounds: 1,
        magazines: session.magazines,
      });
      expect(session.firearms.fire(shotInput(rifle))).toBe(true);
      expect(traces).toHaveLength(1);
      return { trace: traces[0]!, struck: actor && before ? changedRegions(before, actor.regions).length : 0 };
    };
    const stopped = fireAtWall(true);
    expect(stopped.struck).toBe(1);
    expect(stopped.trace.hit).toBeUndefined();
    expect(stopped.trace.endpoint[2]).toBeGreaterThan(wallZ);
    const missed = fireAtWall(false);
    expect(missed.trace.hit?.block[2]).toBeLessThan(wallZ);
  });
});
