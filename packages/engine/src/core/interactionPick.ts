import type { ModelBox } from '@skelly/thing-core/schema';
import type { BlockEntity } from './blockEntities.ts';
import type { Vec3 } from './coords.ts';
import type { EntityId } from './entities.ts';
import { type FacePosition, mountedAxes } from './faceAnchor.ts';
import { type FurniturePart, type FurniturePickOptions, pickFurnitureAndObstruction } from './furniturePick.ts';
import type { Inventory, Pile } from './inventory.ts';
import { PILE_GRID } from './inventoryScale.ts';
import type { Item } from './items.ts';
import { footprint } from './items.ts';
import type { Body } from './physics.ts';
import { PILE_BUNDLE_WIDTH, type PileFloor, type PileLayout, pileBundleHeight, pileLayout } from './pileLayout.ts';
import { rayBoxDistance } from './rayBox.ts';
import type { SolidAt } from './raycast.ts';
import { pileScatterPlacements } from './scatterPile.ts';
import { PILE_DISPLAY_KIND } from './schema.ts';
import type { VehicleFiller } from './vehicleFillers.ts';
import type { VehiclePartProjection } from './vehicleProjection.ts';

export type InteractionTarget =
  | { readonly kind: 'cell'; readonly cell: Vec3; readonly distanceBlocks: number }
  | {
      readonly kind: 'furniture';
      readonly entity: BlockEntity;
      readonly distanceBlocks: number;
      readonly part?: FurniturePart;
    }
  | { readonly kind: 'item'; readonly item: Item; readonly distanceBlocks: number }
  | { readonly kind: 'body'; readonly id: EntityId; readonly distanceBlocks: number }
  | { readonly kind: 'deadBody'; readonly id: number; readonly distanceBlocks: number }
  | {
      readonly kind: 'vehicle';
      readonly vehicleId: number;
      readonly fittingId: string;
      /** The stowage slot of `fittingId` whose kit is picked; absent when the part itself is. */
      readonly slot?: string;
      /** The cap of `fittingId` that is picked, and the fitting of the tank it fills; null for a cap leading to none. */
      readonly filler?: { readonly port: string; readonly tankId: string | null };
      readonly distanceBlocks: number;
    }
  | {
      /** An opening of the ways in of the seat the player occupies, aimed at from it. */
      readonly kind: 'doorway';
      readonly vehicleId: number;
      /** The seat it was aimed at from. */
      readonly seat: string;
      readonly owner: string;
      readonly opening: string;
      readonly distanceBlocks: number;
    };

interface ItemHit {
  readonly item: Item;
  readonly distanceBlocks: number;
}

type BodyTarget = Extract<InteractionTarget, { kind: 'body' | 'deadBody' }>;

interface BodyEntry {
  readonly id: EntityId;
  /** Where the body lies, which aim is measured against. */
  readonly anchor: Readonly<Vec3>;
  /** The search box, which allows for the drawn body's drift. */
  readonly body: Pick<Body, 'pos' | 'halfWidth' | 'height'>;
}

interface InteractionPickOptions extends FurniturePickOptions {
  readonly isOpaque: SolidAt;
  readonly inventory: Pick<Inventory, 'registry' | 'piles' | 'mounted' | 'resolveFace'>;
  readonly worldSeed: number;
  readonly hasModel: (id: string) => boolean;
  /** The floor piles rest on, as they are drawn. */
  readonly floor?: PileFloor;
  /** Saved dead bodies, which F searches. */
  readonly deadBodies?: Iterable<BodyEntry>;
  /** Downed bodies, which F clears. */
  readonly downedBodies?: Iterable<BodyEntry>;
  /**
   * Occupied vehicle parts, each picked by its own boxes and its stowed kit by the kit's. When given, `isSolid` and
   * `isOpaque` must leave vehicle cells out: the cells round each box outward, so they would hide the part behind its
   * own rasterized cells.
   */
  readonly vehicleParts?: Iterable<Pick<VehiclePartProjection, 'vehicleId' | 'fittingId' | 'boxes' | 'stowed'>>;
  /** The vehicle filler cap the ray meets with no vehicle's part in front (`vehicleFillers.ts`). */
  readonly vehicleFiller?: (direction: Vec3) => { filler: VehicleFiller; distanceMetres: number } | undefined;
}

const nearerItem = (current: ItemHit | undefined, candidate: ItemHit | undefined): ItemHit | undefined => {
  if (!candidate) {
    return current;
  }
  if (
    !current ||
    candidate.distanceBlocks < current.distanceBlocks ||
    (candidate.distanceBlocks === current.distanceBlocks && candidate.item.uid < current.item.uid)
  ) {
    return candidate;
  }
  return current;
};

const modelHit = (options: {
  readonly inventory: Pick<Inventory, 'registry'>;
  readonly pile: Pile;
  readonly model: PileLayout['models'][number];
  readonly origin: Vec3;
  readonly direction: Vec3;
  readonly maxDistance: number;
  readonly blockSize: number;
}): ItemHit | undefined => {
  const { inventory, pile, model, origin, direction, maxDistance, blockSize } = options;
  const { placed } = model;
  const def = inventory.registry.items.get(placed.item.type);
  if (!def) {
    return undefined;
  }
  const [w, h] = footprint(def, placed.rotated!);
  const heightBlocks = Math.max(0.15, w / PILE_GRID.w, h / PILE_GRID.h);
  const base = model.at[1] / blockSize;
  const distanceBlocks = rayBoxDistance({
    origin,
    direction,
    low: [pile.pos[0] + placed.x! / PILE_GRID.w, base, pile.pos[2] + placed.y! / PILE_GRID.h],
    high: [
      pile.pos[0] + (placed.x! + w) / PILE_GRID.w,
      base + heightBlocks,
      pile.pos[2] + (placed.y! + h) / PILE_GRID.h,
    ],
    maxDistance,
  });
  return distanceBlocks === undefined ? undefined : { item: placed.item, distanceBlocks };
};

const bundleHit = (options: {
  readonly inventory: Pick<Inventory, 'registry'>;
  readonly pile: Pile;
  readonly layout: PileLayout;
  readonly origin: Vec3;
  readonly direction: Vec3;
  readonly maxDistance: number;
  readonly blockSize: number;
}): ItemHit | undefined => {
  const { inventory, pile, layout, origin, direction, maxDistance, blockSize } = options;
  const { bundle } = layout;
  const heightBlocks = pileBundleHeight(inventory.registry, bundle) / blockSize;
  const halfWidth = PILE_BUNDLE_WIDTH / 2;
  const base = layout.bundleBase / blockSize;
  const distanceBlocks = rayBoxDistance({
    origin,
    direction,
    low: [pile.pos[0] + 0.5 - halfWidth, base, pile.pos[2] + 0.5 - halfWidth],
    high: [pile.pos[0] + 0.5 + halfWidth, base + heightBlocks, pile.pos[2] + 0.5 + halfWidth],
    maxDistance,
  });
  const item = [...bundle].sort((a, b) => a.item.uid - b.item.uid)[0]?.item;
  return distanceBlocks === undefined || !item ? undefined : { item, distanceBlocks };
};

const SCATTER_PICK_HALF_EXTENTS_METRES: Vec3 = [0.025, 0.006, 0.025];

const hitPile = (options: {
  readonly inventory: Pick<Inventory, 'registry'>;
  readonly pile: Pile;
  readonly origin: Vec3;
  readonly direction: Vec3;
  readonly maxDistance: number;
  readonly blockSize: number;
  readonly worldSeed: number;
  readonly hasModel: (id: string) => boolean;
  readonly floor: PileFloor | undefined;
}): ItemHit | undefined => {
  const { inventory, pile, origin, direction, maxDistance, blockSize, worldSeed, hasModel, floor } = options;
  const regularPile = {
    ...pile,
    items: pile.items.filter(
      ({ item }) => inventory.registry.items.get(item.type)?.pileDisplay !== PILE_DISPLAY_KIND.scatter,
    ),
  };
  const layout = pileLayout(inventory.registry, regularPile, blockSize, { hasModel, floor });
  let nearest: ItemHit | undefined;
  for (const model of layout.models) {
    nearest = nearerItem(nearest, modelHit({ inventory, pile, model, origin, direction, maxDistance, blockSize }));
  }
  nearest = nearerItem(nearest, bundleHit({ inventory, pile, layout, origin, direction, maxDistance, blockSize }));
  for (const { item, position } of pileScatterPlacements({
    registry: inventory.registry,
    pile,
    worldSeed,
    blockSize,
    floor,
  })) {
    const low = position.map(
      (coordinate, axis) => coordinate / blockSize - SCATTER_PICK_HALF_EXTENTS_METRES[axis]! / blockSize,
    ) as Vec3;
    const high = position.map(
      (coordinate, axis) => coordinate / blockSize + SCATTER_PICK_HALF_EXTENTS_METRES[axis]! / blockSize,
    ) as Vec3;
    const distanceBlocks = rayBoxDistance({ origin, direction, low, high, maxDistance });
    nearest = nearerItem(nearest, distanceBlocks === undefined ? undefined : { item, distanceBlocks });
  }
  return nearest;
};

/**
 * A mounted item's box in blocks: its model's drawn bounds placed as drawing places them, so every visible edge picks;
 * a cube of its footprint when the model has no drawn bounds.
 */
const mountedBox = (
  registry: Inventory['registry'],
  item: Item,
  support: FacePosition,
  blockSize: number,
): { low: Vec3; high: Vec3 } => {
  const definition = registry.items.get(item.type)!;
  const model = definition.model === undefined ? undefined : registry.models.get(definition.model);
  const bounds = model?.drawnBounds;
  const backing = model?.anchors?.support;
  if (!(bounds && backing)) {
    const [w, h] = footprint(definition, false);
    const radius = Math.max(0.15, w / PILE_GRID.w, h / PILE_GRID.h) / 2;
    const center = support.point.map((value, axis) => value + support.normal[axis]! * radius) as Vec3;
    return { low: center.map((value) => value - radius) as Vec3, high: center.map((value) => value + radius) as Vec3 };
  }
  const axes = mountedAxes(support.normal);
  const low = [...support.point] as Vec3;
  const high = [...support.point] as Vec3;
  for (const [index, axis] of axes.entries()) {
    const from = (bounds.min[index]! - backing[index]!) / blockSize;
    const to = (bounds.max[index]! - backing[index]!) / blockSize;
    for (let world = 0; world < 3; world++) {
      low[world] = low[world]! + Math.min(from * axis[world]!, to * axis[world]!);
      high[world] = high[world]! + Math.max(from * axis[world]!, to * axis[world]!);
    }
  }
  return { low, high };
};

const nearestGroundItem = (options: InteractionPickOptions, direction: Vec3): ItemHit | undefined => {
  let nearest: ItemHit | undefined;
  for (const { item, anchor } of options.inventory.mounted) {
    const support = options.inventory.resolveFace(anchor);
    if (!support) {
      continue;
    }
    const distanceBlocks = rayBoxDistance({
      origin: options.origin,
      direction,
      ...mountedBox(options.inventory.registry, item, support, options.blockSize),
      maxDistance: options.maxDistance,
    });
    nearest = nearerItem(nearest, distanceBlocks === undefined ? undefined : { item, distanceBlocks });
  }
  for (const pile of options.inventory.piles.values()) {
    nearest = nearerItem(
      nearest,
      hitPile({
        inventory: options.inventory,
        pile,
        origin: options.origin,
        direction,
        maxDistance: options.maxDistance,
        blockSize: options.blockSize,
        worldSeed: options.worldSeed,
        hasModel: options.hasModel,
        floor: options.floor,
      }),
    );
  }
  return nearest;
};

/**
 * Where along a ray of unit `direction` it passes closest to `point`, never behind its origin, and how far it passes
 * from it there.
 */
const rayPass = (origin: Vec3, direction: Vec3, point: Readonly<Vec3>): { alongBlocks: number; missBlocks: number } => {
  const offset = point.map((value, axis) => value - origin[axis]!);
  const alongBlocks = Math.max(
    0,
    offset.reduce((sum, value, axis) => sum + value * direction[axis]!, 0),
  );
  return {
    alongBlocks,
    missBlocks: Math.hypot(...offset.map((value, axis) => value - alongBlocks * direction[axis]!)),
  };
};

/**
 * The downed or dead body the ray meets that it passes nearest to where it lies. A search box allows for its drawn body's
 * drift, so the boxes of bodies lying together overlap and usually hold the eye: ranked by where the ray enters,
 * they would all tie and F would reach only the first, wherever the player aims. For the same reason a box can reach
 * through a wall, so a body competes only if the eye can see where it lies; one behind a wall never hides one in front,
 * and an equal aim goes to the nearer body.
 */
const aimedBody = (
  options: InteractionPickOptions,
  direction: Vec3,
  hidden: (anchor: Readonly<Vec3>) => boolean,
): BodyTarget | undefined => {
  const groups: [BodyTarget['kind'], Iterable<BodyEntry>][] = [
    ['body', options.downedBodies ?? []],
    ['deadBody', options.deadBodies ?? []],
  ];
  let aimed: { readonly target: BodyTarget; readonly alongBlocks: number; readonly missBlocks: number } | undefined;
  for (const [kind, bodies] of groups) {
    for (const { id, anchor, body } of bodies) {
      const { pos, halfWidth, height } = body;
      const distanceBlocks = rayBoxDistance({
        origin: options.origin,
        direction,
        low: [pos[0] - halfWidth, pos[1], pos[2] - halfWidth],
        high: [pos[0] + halfWidth, pos[1] + height, pos[2] + halfWidth],
        maxDistance: options.maxDistance,
      });
      if (distanceBlocks === undefined) {
        continue;
      }
      const pass = rayPass(options.origin, direction, anchor);
      if (aimsCloser(pass, aimed) && !hidden(anchor)) {
        aimed = { target: { kind, id, distanceBlocks }, ...pass };
      }
    }
  }
  return aimed?.target;
};

const aimsCloser = (
  pass: { alongBlocks: number; missBlocks: number },
  best: { alongBlocks: number; missBlocks: number } | undefined,
): boolean =>
  !best ||
  pass.missBlocks < best.missBlocks ||
  (pass.missBlocks === best.missBlocks && pass.alongBlocks < best.alongBlocks);

const nearestVehiclePart = (
  options: InteractionPickOptions,
  direction: Vec3,
): Extract<InteractionTarget, { kind: 'vehicle' }> | undefined => {
  let nearest: Extract<InteractionTarget, { kind: 'vehicle' }> | undefined;
  const consider = (boxes: Iterable<ModelBox>, target: Omit<NonNullable<typeof nearest>, 'distanceBlocks'>) => {
    for (const { min, max } of boxes) {
      const distanceBlocks = rayBoxDistance({
        origin: options.origin,
        direction,
        low: min.map((metres) => metres / options.blockSize) as Vec3,
        high: max.map((metres) => metres / options.blockSize) as Vec3,
        maxDistance: options.maxDistance,
      });
      if (distanceBlocks !== undefined && (!nearest || distanceBlocks < nearest.distanceBlocks)) {
        nearest = { ...target, distanceBlocks };
      }
    }
  };
  for (const { vehicleId, fittingId, boxes, stowed } of options.vehicleParts ?? []) {
    consider(boxes, { kind: 'vehicle', vehicleId, fittingId });
    for (const { slot, boxes: kit } of stowed) {
      consider(kit, { kind: 'vehicle', vehicleId, fittingId, slot });
    }
  }
  return nearest;
};

/**
 * The vehicle target along the ray: a cap it meets wins over part boxes, since the cap's pick has already tested the
 * ray against every vehicle's shape, which a tilted vehicle's boxes overstate.
 */
const aimedVehicle = (
  options: InteractionPickOptions,
  direction: Vec3,
): Extract<InteractionTarget, { kind: 'vehicle' }> | undefined => {
  const hit = options.vehicleFiller?.(direction);
  if (!hit) {
    return nearestVehiclePart(options, direction);
  }
  const { vehicleId, fittingId, port, tankId } = hit.filler;
  const distanceBlocks = hit.distanceMetres / options.blockSize;
  return { kind: 'vehicle', vehicleId, fittingId, filler: { port, tankId }, distanceBlocks };
};

/** How far above where a body lies the eye must see it, so the floor it lies on never hides it. */
const BODY_SIGHT_LIFT_METRES = 0.25;

/** Whether anything that stops the interaction ray stands between the eye and a body's resting point, however far. */
const bodyHidden = (options: InteractionPickOptions, anchor: Readonly<Vec3>): boolean => {
  const sight = [anchor[0], anchor[1] + BODY_SIGHT_LIFT_METRES / options.blockSize, anchor[2]];
  const toward = sight.map((value, axis) => value - options.origin[axis]!) as Vec3;
  const lengthBlocks = Math.hypot(...toward);
  const { obstructionDistanceBlocks } = pickFurnitureAndObstruction({
    ...options,
    direction: toward,
    maxDistance: lengthBlocks,
    isSolid: (x, y, z) => options.isSolid(x, y, z) || options.isOpaque(x, y, z),
  });
  return obstructionDistanceBlocks !== undefined && obstructionDistanceBlocks < lengthBlocks;
};

/** Picks the nearest target for F, using its furniture ray and reach for loose ground items, downed bodies and vehicle parts too. */
export const pickInteractionTarget = (options: InteractionPickOptions): InteractionTarget | undefined => {
  const { furniture, obstructionDistanceBlocks, cell } = pickFurnitureAndObstruction({
    ...options,
    isSolid: (x, y, z) => options.isSolid(x, y, z) || options.isOpaque(x, y, z),
  });
  const magnitude = Math.hypot(...options.direction);
  if (magnitude === 0 || options.maxDistance < 0 || options.blockSize <= 0) {
    return furniture && { kind: 'furniture', ...furniture };
  }
  const direction = options.direction.map((component) => component / magnitude) as Vec3;
  const item = nearestGroundItem(options, direction);
  const unobstructed = (distanceBlocks: number) =>
    obstructionDistanceBlocks === undefined || distanceBlocks <= obstructionDistanceBlocks;
  const body = aimedBody(options, direction, (anchor) => bodyHidden(options, anchor));
  const vehicle = aimedVehicle(options, direction);
  // A stable sort: an item wins a tie with a body, and both win a tie with a vehicle part they rest against.
  const [loose] = [item && ({ kind: 'item', ...item } as const), body, vehicle]
    .filter((target) => target !== undefined)
    .filter((target) => unobstructed(target.distanceBlocks))
    .sort((a, b) => a.distanceBlocks - b.distanceBlocks);
  if (loose && (!furniture || loose.distanceBlocks < furniture.distanceBlocks)) {
    return loose;
  }
  return furniture
    ? { kind: 'furniture', ...furniture }
    : cell && { kind: 'cell', cell: cell.block, distanceBlocks: cell.distance };
};
