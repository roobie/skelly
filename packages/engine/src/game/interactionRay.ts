// What a ray from an eye meets in the live session: the inputs of the interaction pick, built for the origin and
// direction given, and how far off the first thing stands that the player can't reach through.

import type { Actor } from '../core/actorState.ts';
import type { ActorSystem } from '../core/actorSystem.ts';
import type { BlockEntities } from '../core/blockEntities.ts';
import { cablePartsOf } from '../core/cableState.ts';
import type { Vec3 } from '../core/coords.ts';
import type { MapEntityStore } from '../core/entities.ts';
import { pickFurnitureAndObstruction } from '../core/furniturePick.ts';
import { pickInteractionTarget } from '../core/interactionPick.ts';
import type { Inventory } from '../core/inventory.ts';
import type { LadderHold } from '../core/ladders.ts';
import type { PileFloor } from '../core/pileLayout.ts';
import type { RayAt, SolidAt } from '../core/raycast.ts';
import { reachTuning } from '../core/reach.ts';
import { pickVehicleFiller } from '../core/vehicleFillers.ts';
import { vehiclePartAlong } from '../core/vehiclePartRay.ts';
import type { VehicleParts } from '../core/vehicleParts.ts';

/** The interaction pick's world inputs. */
export interface InteractionPickWorld {
  readonly worldSeed: number;
  readonly isSolid: RayAt;
  readonly isOpaque: SolidAt;
}

export interface InteractionRayScene {
  readonly inventory: Inventory;
  readonly blockSize: number;
  readonly pick: InteractionPickWorld;
  /** Named part by part, so the session can build one without its own type coming round. */
  readonly session: {
    readonly inventory: Inventory;
    readonly entities: BlockEntities;
    readonly vehicleParts: VehicleParts;
    readonly ladderHold: Pick<LadderHold, 'on'>;
    readonly pileFloor: PileFloor;
    readonly actorStore: Pick<MapEntityStore<Actor>, 'entries'>;
    readonly actors: Pick<ActorSystem, 'searchBody'>;
  };
}

export const interactionRay = (scene: InteractionRayScene, origin: Vec3, direction: Vec3) => {
  const { inventory, blockSize: s, pick, session } = scene;
  const { registry } = inventory;
  const maxDistance = reachTuning(registry).useReachMetres / s;
  // The pick is bounded, so it asks only the builds whose bounds meet the box around its whole ray.
  const length = Math.hypot(...direction);
  const end = origin.map((value, axis) => value + (length === 0 ? 0 : (direction[axis]! / length) * maxDistance));
  const corner = (choose: (a: number, b: number) => number) =>
    origin.map((value, axis) => choose(value, end[axis]!) * s) as Vec3;
  const { vehicleParts } = session;
  const nearVehicles = vehicleParts.near(corner(Math.min), corner(Math.max));
  return {
    inventory,
    entities: session.entities,
    cableParts: cablePartsOf(inventory, s),
    origin,
    direction,
    maxDistance,
    blockSize: s,
    worldSeed: pick.worldSeed,
    // Vehicles take part through their part boxes, so the cell queries leave them out.
    isSolid: pick.isSolid,
    isOpaque: pick.isOpaque,
    vehicleParts: nearVehicles.flatMap((id) => vehicleParts.partsOf(id)),
    vehicleFiller: (unit: Vec3) =>
      pickVehicleFiller({
        registry,
        vehicles: inventory.vehicles,
        parts: vehicleParts,
        vehicleIds: nearVehicles,
        origin: origin.map((value) => value * s) as Vec3,
        direction: unit,
        maxDistanceMetres: maxDistance * s,
      }),
    throughLadders: session.ladderHold.on,
    // Piles lay out as drawn once their content's models load, never by load timing (`packages/deadvox/CONTROLS.md`, "Replay boundary").
    hasModel: (id: string) => registry.models.has(id),
    floor: session.pileFloor,
    downedBodies: [...session.actorStore.entries()]
      .filter(([, actor]) => actor.incapacitated)
      .map(([id, actor]) => ({ id, anchor: actor.body.pos, body: session.actors.searchBody(actor) })),
    deadBodies: [...session.inventory.deadBodies.values()].map((body) => ({
      id: body.id,
      anchor: body.body.pos,
      body: session.inventory.deadBodySearchBody(body, s),
    })),
  };
};

/**
 * How far along a unit direction, in blocks, the first thing stands: terrain, a piece that stops a hand whether or
 * not it can be picked, a vehicle part, or whatever the ordinary pick takes.
 */
export const obstructionAlong = (scene: InteractionRayScene, origin: Vec3, direction: Vec3): number | undefined => {
  const ray = interactionRay(scene, origin, direction);
  const { obstructionDistanceBlocks } = pickFurnitureAndObstruction({
    ...ray,
    isSolid: (x, y, z) => ray.isSolid(x, y, z) || ray.isOpaque(x, y, z),
  });
  const part = vehiclePartAlong(ray.vehicleParts, {
    origin: origin.map((value) => value * ray.blockSize) as Vec3,
    direction,
    maxDistanceMetres: ray.maxDistance * ray.blockSize,
  });
  const distances = [
    obstructionDistanceBlocks,
    part && part.distanceMetres / ray.blockSize,
    pickInteractionTarget(ray)?.distanceBlocks,
  ].filter((distance): distance is number => distance !== undefined);
  return distances.length === 0 ? undefined : Math.min(...distances);
};
