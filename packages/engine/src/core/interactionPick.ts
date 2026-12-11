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
import type { SolidAt } from './raycast.ts';
import { pileScatterPlacements } from './scatterPile.ts';
import { PILE_DISPLAY_KIND } from './schema.ts';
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
      readonly distanceBlocks: number;
    };

interface ItemHit {
  readonly item: Item;
  readonly distanceBlocks: number;
}

interface BodyHit {
  readonly id: EntityId;
  readonly distanceBlocks: number;
}

interface RayBox {
  readonly origin: Vec3;
  readonly direction: Vec3;
  readonly low: Vec3;
  readonly high: Vec3;
  readonly maxDistance: number;
}

interface InteractionPickOptions extends FurniturePickOptions {
  readonly isOpaque: SolidAt;
  readonly inventory: Pick<Inventory, 'registry' | 'piles' | 'mounted' | 'resolveFace'>;
  readonly worldSeed: number;
  readonly hasModel: (id: string) => boolean;
  /** The floor piles rest on, as they are drawn. */
  readonly floor?: PileFloor;
  /** Saved dead bodies, which F searches. */
  readonly deadBodies?: Iterable<{ readonly id: number; readonly body: Pick<Body, 'pos' | 'halfWidth' | 'height'> }>;
  /** Downed bodies, which F clears. */
  readonly downedBodies?: Iterable<{
    readonly id: EntityId;
    readonly body: Pick<Body, 'pos' | 'halfWidth' | 'height'>;
  }>;
  /**
   * Occupied vehicle parts, each picked by its own boxes and its stowed kit by the kit's. When given, `isSolid` and
   * `isOpaque` must leave vehicle cells out: the cells round each box outward, so they would hide the part behind its
   * own rasterized cells.
   */
  readonly vehicleParts?: Iterable<Pick<VehiclePartProjection, 'vehicleId' | 'fittingId' | 'boxes' | 'stowed'>>;
}

const rayBoxDistance = ({ origin, direction, low, high, maxDistance }: RayBox): number | undefined => {
  let near = 0;
  let far = maxDistance;
  for (let axis = 0; axis < 3; axis++) {
    const o = origin[axis]!;
    const d = direction[axis]!;
    if (Math.abs(d) < 1e-12) {
      if (o < low[axis]! || o > high[axis]!) {
        return undefined;
      }
      continue;
    }
    let a = (low[axis]! - o) / d;
    let b = (high[axis]! - o) / d;
    if (a > b) {
      [a, b] = [b, a];
    }
    near = Math.max(near, a);
    far = Math.min(far, b);
    if (near > far) {
      return undefined;
    }
  }
  return far >= 0 && near <= maxDistance ? near : undefined;
};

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

const nearestDownedBody = (options: InteractionPickOptions, direction: Vec3): BodyHit | undefined => {
  let nearest: BodyHit | undefined;
  for (const { id, body } of options.downedBodies ?? []) {
    const { pos, halfWidth, height } = body;
    const distanceBlocks = rayBoxDistance({
      origin: options.origin,
      direction,
      low: [pos[0] - halfWidth, pos[1], pos[2] - halfWidth],
      high: [pos[0] + halfWidth, pos[1] + height, pos[2] + halfWidth],
      maxDistance: options.maxDistance,
    });
    if (distanceBlocks !== undefined && (!nearest || distanceBlocks < nearest.distanceBlocks)) {
      nearest = { id, distanceBlocks };
    }
  }
  return nearest;
};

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
  const body = nearestDownedBody(options, direction);
  const deadBody = nearestDownedBody({ ...options, downedBodies: options.deadBodies ?? [] }, direction);
  const vehicle = nearestVehiclePart(options, direction);
  // A stable sort: an item wins a tie with a body, and both win a tie with a vehicle part they rest against.
  const [loose] = [
    item && ({ kind: 'item', ...item } as const),
    body && ({ kind: 'body', ...body } as const),
    deadBody && ({ kind: 'deadBody', ...deadBody } as const),
    vehicle,
  ]
    .filter((target) => target !== undefined)
    .filter((target) => obstructionDistanceBlocks === undefined || target.distanceBlocks <= obstructionDistanceBlocks)
    .sort((a, b) => a.distanceBlocks - b.distanceBlocks);
  if (loose && (!furniture || loose.distanceBlocks < furniture.distanceBlocks)) {
    return loose;
  }
  return furniture
    ? { kind: 'furniture', ...furniture }
    : cell && { kind: 'cell', cell: cell.block, distanceBlocks: cell.distance };
};
