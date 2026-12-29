import type { ModelBox } from '@skelly/thing-core/schema';
import { BlockEntities, type BlockEntity } from './blockEntities.ts';
import type { CitySite } from './citySite.ts';
import { terrainSolid, worldOpaque, worldSolid } from './collision.ts';
import { CHUNK, toChunk, type Vec3 } from './coords.ts';
import { authoredBodyPos, humanBodySearchBox } from './deadBody.ts';
import { Inventory } from './inventory.ts';
import { registerLayoutVehicles, resolveSiteVehicles } from './layoutVehicles.ts';
import { raycast } from './raycast.ts';
import { type Box, bodyBox, pileDistance, reachTuning, standingChestMetres } from './reach.ts';
import { makeScale } from './scale.ts';
import { TEMPLATE_BLOCK_SIZE } from './settlementSpawns.ts';
import type { FurnitureSpawn } from './site.ts';
import { sitePalette, terrainShapeOf } from './sitePalette.ts';
import { STAIR_BODY_HALF_WIDTH, STAIR_BODY_HEIGHT } from './stairFlight.ts';
import { footprint, type Placement } from './templates.ts';
import { createTerrainEvaluator } from './terrainEvaluator.ts';
import { VehicleParts } from './vehicleParts.ts';
import { World } from './world.ts';

const key = (point: readonly number[]) => point.join(',');

const nearest = (queue: Vec3[], to: Readonly<Vec3>): Vec3 => {
  const distance = (point: Vec3) =>
    Math.abs(point[0] - to[0]) + Math.abs(point[1] - to[1]) + Math.abs(point[2] - to[2]);
  let closest = 0;
  for (let i = 1; i < queue.length; i++) {
    if (distance(queue[i]!) < distance(queue[closest]!)) {
      closest = i;
    }
  }
  return queue.splice(closest, 1)[0]!;
};

const reconstruct = (parents: Map<string, Vec3 | undefined>, point: Vec3, to: Readonly<Vec3>): Vec3[] => {
  const route: Vec3[] = [[...to], point];
  let previous = parents.get(key(point));
  while (previous) {
    route.push(previous);
    previous = parents.get(key(previous));
  }
  return route.reverse();
};

export class ScenarioRouteSpace {
  readonly world = new World();
  readonly entities: BlockEntities;
  readonly site: CitySite;
  private readonly chunks = new Set<string>();
  private readonly columns = new Set<string>();
  private readonly admittedLocks = new Set<string>();
  private readonly standingCache = new Map<string, boolean>();
  private readonly clearCache = new Map<string, boolean>();
  private readonly furnitureReach: number;
  private readonly terrain;
  /** The ground's height in metres, as the game's own. */
  get groundAt() {
    return this.terrain.groundAt;
  }
  private readonly parked: Inventory;
  private readonly ground;
  private readonly solid;
  private readonly opaque;

  constructor(site: CitySite) {
    this.site = site;
    this.entities = new BlockEntities(site.registry, site.seed);
    this.furnitureReach = Math.ceil(
      Math.max(
        ...site.placements.flatMap((placement) =>
          placement.template.pieces.flatMap((piece) => [piece.size[0] - 1, piece.size[2] - 1]),
        ),
        0,
      ) / CHUNK,
    );
    this.terrain = createTerrainEvaluator({
      seed: site.seed,
      scale: makeScale(TEMPLATE_BLOCK_SIZE),
      blocks: sitePalette(site.registry).terrain,
      shape: terrainShapeOf(site.registry),
      site: site.terrain,
      structures: [],
    });
    // The parked vehicles stand as play stands them, so a way one blocks does not pass as clear.
    const inventory = new Inventory(site.registry, undefined, this.entities);
    const ground = { blockSize: TEMPLATE_BLOCK_SIZE, seed: site.seed, groundAt: this.terrain.groundAt };
    registerLayoutVehicles(inventory, resolveSiteVehicles(site.registry, site, ground).vehicles);
    this.parked = inventory;
    const parked = { vehicles: inventory.vehicles, blockSize: TEMPLATE_BLOCK_SIZE };
    this.ground = terrainSolid(this.world, site.registry);
    this.solid = worldSolid(this.world, site.registry, this.entities, parked);
    this.opaque = worldOpaque(this.world, site.registry, this.entities, parked);
  }

  private load(x: number, y: number, z: number): void {
    const cell: Vec3 = [toChunk(x), toChunk(y), toChunk(z)];
    const chunkKey = key(cell);
    if (this.chunks.has(chunkKey)) {
      return;
    }
    this.chunks.add(chunkKey);
    const chunk = this.terrain.generateChunk(cell);
    this.world.addChunk(chunk);
    // A preceding-column piece can obstruct this chunk; the fixed initial world needs only one load.
    for (let dx = 0; dx <= this.furnitureReach; dx++) {
      for (let dz = 0; dz <= this.furnitureReach; dz++) {
        this.loadFurniture(cell[0] - dx, cell[2] - dz);
      }
    }
  }

  private loadFurniture(cx: number, cz: number): void {
    const column = key([cx, cz]);
    if (this.columns.has(column)) {
      return;
    }
    this.columns.add(column);
    for (const spawn of this.site.furnitureIn(cx, cz)) {
      if (this.site.registry.furniture.get(spawn.spec.type)?.corpse) {
        continue;
      }
      const entity = this.entities.add(spawn.spec)!;
      // Only reversible, initially unlocked doors belong to the construction route.
      if (this.entities.defOf(entity).door && (!entity.lock?.locked || this.admittedLocks.has(entity.lock.id))) {
        entity.open = true;
      }
    }
  }

  admitLock(id: string): void {
    this.admittedLocks.add(id);
    for (const entity of this.entities.all) {
      if (entity.lock?.id === id) {
        entity.open = true;
      }
    }
    this.standingCache.clear();
    this.clearCache.clear();
  }

  /** Opens `ids` for one proof only, so a key one route carries can't open doors for another route's proof. */
  withLocks<T>(ids: readonly string[], prove: () => T): T {
    const added = [...new Set(ids)].filter((id) => !this.admittedLocks.has(id));
    for (const id of added) {
      this.admitLock(id);
    }
    try {
      return prove();
    } finally {
      for (const id of added) {
        this.admittedLocks.delete(id);
        for (const entity of this.entities.all) {
          if (entity.lock?.id === id && entity.lock.locked) {
            entity.open = false;
          }
        }
      }
      if (added.length > 0) {
        this.standingCache.clear();
        this.clearCache.clear();
      }
    }
  }

  blocked(x: number, y: number, z: number): boolean {
    this.load(x, y, z);
    return this.solid(x, y, z);
  }

  /** Whether the built ground is solid at a cell, with no regard for what furniture or vehicles stand there. */
  built(x: number, y: number, z: number): boolean {
    this.load(x, y, z);
    return this.ground(x, y, z);
  }

  /** The boxes a parked vehicle blocks with as it was built; none for a placement that built none. */
  vehicleBoxes(placementKey: string): readonly ModelBox[] {
    const { registry, vehicles } = this.parked;
    const id = vehicles.idForPlacementKey(placementKey);
    return id === undefined ? [] : VehicleParts.of(registry, vehicles, TEMPLATE_BLOCK_SIZE).boxesOf(id);
  }

  clear(point: Readonly<Vec3>): boolean {
    const cached = this.clearCache.get(key(point));
    if (cached !== undefined) {
      return cached;
    }
    const result = this.bodyClear(point);
    this.clearCache.set(key(point), result);
    return result;
  }

  private bodyClear([x, feet, z]: Readonly<Vec3>): boolean {
    for (let y = Math.floor(feet); y < Math.ceil(feet + STAIR_BODY_HEIGHT); y++) {
      for (let bz = Math.floor(z - STAIR_BODY_HALF_WIDTH); bz < Math.ceil(z + STAIR_BODY_HALF_WIDTH); bz++) {
        for (let bx = Math.floor(x - STAIR_BODY_HALF_WIDTH); bx < Math.ceil(x + STAIR_BODY_HALF_WIDTH); bx++) {
          if (this.blocked(bx, y, bz)) {
            return false;
          }
        }
      }
    }
    return true;
  }

  standing(point: Readonly<Vec3>): boolean {
    const cached = this.standingCache.get(key(point));
    if (cached !== undefined) {
      return cached;
    }
    const result = this.supported(point);
    this.standingCache.set(key(point), result);
    return result;
  }

  private supported(point: Readonly<Vec3>): boolean {
    if (!this.clear(point)) {
      return false;
    }
    const [x, feet, z] = point;
    for (let bz = Math.floor(z - STAIR_BODY_HALF_WIDTH); bz < Math.ceil(z + STAIR_BODY_HALF_WIDTH); bz++) {
      for (let bx = Math.floor(x - STAIR_BODY_HALF_WIDTH); bx < Math.ceil(x + STAIR_BODY_HALF_WIDTH); bx++) {
        if (this.blocked(bx, Math.floor(feet) - 1, bz)) {
          return true;
        }
      }
    }
    return false;
  }

  sweep(from: Readonly<Vec3>, to: Readonly<Vec3>, supported = true): boolean {
    const steps = Math.max(1, Math.ceil(Math.hypot(...to.map((value, axis) => value - from[axis]!)) * 4));
    for (let step = 0; step <= steps; step++) {
      const point = from.map((value, axis) => value + ((to[axis]! - value) * step) / steps) as Vec3;
      if (!(supported ? this.standing(point) : this.clear(point))) {
        return false;
      }
    }
    return true;
  }

  path(
    from: Readonly<Vec3>,
    to: Readonly<Vec3>,
    options: { steps?: boolean; placement?: Placement } = {},
  ): Vec3[] | undefined {
    if ((!options.steps && from[1] !== to[1]) || !this.standing(from) || !this.standing(to)) {
      return undefined;
    }
    const service = options.placement ?? this.site.plan.service!;
    const [width, depth] = footprint(service);
    const authoredSurface =
      !options.placement && from[1] === this.site.plan.floor + 1 && (this.site.plan.lots?.length ?? 0) > 0;
    const bounds = authoredSurface
      ? this.site.bounds
      : {
          x0: Math.min(from[0], to[0], service.origin[0] - 2),
          x1: Math.max(from[0], to[0], service.origin[0] + width + 2),
          z0: Math.min(from[2], to[2], service.origin[2] - 2),
          z1: Math.max(from[2], to[2], service.origin[2] + depth + 2),
        };
    const within = ([x, y, z]: Vec3) =>
      x >= bounds.x0 &&
      x <= bounds.x1 &&
      z >= bounds.z0 &&
      z <= bounds.z1 &&
      (!options.steps || (y >= Math.min(from[1], to[1]) && y <= Math.max(from[1], to[1])));
    return this.search(from, to, within, options.steps ?? false);
  }

  private *neighbours(point: Vec3, steps: boolean): Generator<Vec3> {
    for (const [dx, dz] of [
      [0.5, 0],
      [-0.5, 0],
      [0, 0.5],
      [0, -0.5],
    ]) {
      for (const dy of steps ? [0, 1, -1] : [0]) {
        yield [point[0] + dx!, point[1] + dy, point[2] + dz!];
      }
    }
  }

  private search(
    from: Readonly<Vec3>,
    to: Readonly<Vec3>,
    within: (point: Vec3) => boolean,
    steps: boolean,
  ): Vec3[] | undefined {
    const queue: Vec3[] = [[...from]];
    const parents = new Map<string, Vec3 | undefined>([[key(from), undefined]]);
    while (queue.length > 0) {
      const point = nearest(queue, to);
      if (point[1] === to[1] && Math.hypot(point[0] - to[0], point[2] - to[2]) <= 0.5 && this.sweep(point, to)) {
        return reconstruct(parents, point, to);
      }
      for (const next of this.neighbours(point, steps)) {
        if (
          within(next) &&
          !parents.has(key(next)) &&
          (point[1] === next[1] ? this.sweep(point, next) : this.step(point, next))
        ) {
          parents.set(key(next), point);
          queue.push(next);
        }
      }
    }
    return undefined;
  }

  private step(from: Readonly<Vec3>, to: Readonly<Vec3>): boolean {
    const height = Math.max(from[1], to[1]);
    const raisedFrom: Vec3 = [from[0], height, from[2]];
    const raisedTo: Vec3 = [to[0], height, to[2]];
    return (
      this.standing(to) &&
      this.sweep(from, raisedFrom, false) &&
      this.sweep(raisedFrom, raisedTo, false) &&
      this.sweep(raisedTo, to, false)
    );
  }

  /** A route stands its walker up at each point, so it reaches from the standing chest. */
  private chestAbove(point: Readonly<Vec3>): Vec3 {
    return [point[0], point[1] + standingChestMetres(this.site.registry) / TEMPLATE_BLOCK_SIZE, point[2]];
  }

  visibleReach(point: Readonly<Vec3>, entity: BlockEntity): boolean {
    const high = entity.pos.map((value, axis) => value + entity.size[axis]!) as Vec3;
    return this.visibleBoxReach(point, [entity.pos, high], entity);
  }

  /**
   * Whether the fixed holder at `at` shows a face within reach of `point`, as play reaches it: its furniture piece, or
   * the body an authored corpse seeds there in place of a piece. Undefined where no holder stands, as at a ground
   * source.
   */
  holderReach(point: Readonly<Vec3>, at: Readonly<Vec3>): boolean | undefined {
    this.blocked(Math.floor(at[0]), Math.floor(at[1]), Math.floor(at[2]));
    const entity = this.entities.at(...(at as Vec3));
    if (entity) {
      return this.visibleReach(point, entity);
    }
    const spawn = this.spawnAt(at);
    const corpse = spawn && this.site.registry.furniture.get(spawn.spec.type)?.corpse;
    if (!corpse) {
      return undefined;
    }
    const body = humanBodySearchBox(
      this.site.registry,
      corpse.figure,
      authoredBodyPos(spawn.spec),
      TEMPLATE_BLOCK_SIZE,
    );
    return this.visibleBoxReach(point, bodyBox(body));
  }

  /** The site's furniture spawn anchored exactly at `at`, if any. */
  spawnAt(at: Readonly<Vec3>): FurnitureSpawn | undefined {
    return this.site
      .furnitureIn(toChunk(at[0]), toChunk(at[2]))
      .find(({ spec }) => spec.pos.every((value, axis) => value === at[axis]));
  }

  /** Chest to the nearest point of a box, along a clear line that the box's own piece, if any, does not block. */
  private visibleBoxReach(point: Readonly<Vec3>, [low, high]: Box, entity?: BlockEntity): boolean {
    const { reachMetres } = reachTuning(this.site.registry);
    const chest = this.chestAbove(point);
    const target = chest.map((value, axis) => Math.max(low[axis]!, Math.min(value, high[axis]!))) as Vec3;
    return this.visibleTarget(chest, target, reachMetres, entity);
  }

  visibleGroundReach(point: Readonly<Vec3>, target: Readonly<Vec3>): boolean {
    const { reachMetres } = reachTuning(this.site.registry);
    return (
      pileDistance(point, target, TEMPLATE_BLOCK_SIZE) <= reachMetres &&
      this.visibleTarget(this.chestAbove(point), target.map((value) => value + 0.5) as Vec3, Number.POSITIVE_INFINITY)
    );
  }

  private visibleTarget(
    chest: Readonly<Vec3>,
    target: Readonly<Vec3>,
    reachMetres: number,
    entity?: BlockEntity,
  ): boolean {
    const offset = target.map((value, axis) => value - chest[axis]!) as Vec3;
    const distance = Math.hypot(...offset);
    if (distance * TEMPLATE_BLOCK_SIZE > reachMetres) {
      return false;
    }
    if (distance === 0) {
      return true;
    }
    const direction = offset.map((value) => value / distance) as Vec3;
    return (
      raycast([...chest], direction, distance, (x, y, z) => {
        this.load(x, y, z);
        return (entity === undefined || this.entities.at(x, y, z) !== entity) && this.opaque(x, y, z);
      }) === undefined
    );
  }
}
