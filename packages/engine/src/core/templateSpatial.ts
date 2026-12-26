// Static spatial acceptance, not recipe closure and not runtime navigation. Doors may be opened.
import { BlockEntities, boardableDoor, isBodyDoor } from './blockEntities.ts';
import { claimed } from './capabilities.ts';
import { type ClimbLink, climbCertificate } from './climbCertificate.ts';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import { Inventory } from './inventory.ts';
import { pileInReach, reachTuning, standingChestMetres } from './reach.ts';
import type { StairDef } from './schema.ts';
import { TEMPLATE_BLOCK_SIZE } from './settlementSpawns.ts';
import { spillAt } from './siteSpill.ts';
import { actorBodyDimensions, spawnOverlappingSolidBlock } from './spawnClearance.ts';
import { type FlightPlan, planFlight, STAIR_BODY_HALF_WIDTH, STAIR_BODY_HEIGHT } from './stairFlight.ts';
import { ownershipCell } from './templateOwnership.ts';
import {
  type CompiledTemplate,
  cellsOf,
  type Facing,
  type Placement,
  placedBlockAt,
  placedPieces,
  placedPoint,
} from './templates.ts';

const BODY_HEIGHT = STAIR_BODY_HEIGHT;
const BODY_HALF_WIDTH = STAIR_BODY_HALF_WIDTH;

function* bodyCells([x, feet, z]: Vec3): Generator<Vec3> {
  for (let y = Math.floor(feet); y < Math.ceil(feet + BODY_HEIGHT); y++) {
    for (let bz = Math.floor(z - BODY_HALF_WIDTH); bz < Math.ceil(z + BODY_HALF_WIDTH); bz++) {
      for (let bx = Math.floor(x - BODY_HALF_WIDTH); bx < Math.ceil(x + BODY_HALF_WIDTH); bx++) {
        yield [bx, y, bz];
      }
    }
  }
}
export type SpatialIssue = [string, string];

export const templateBodySpace = (registry: Registry, template: CompiledTemplate) => {
  const space = new TemplateSpace(registry, template);
  return { standing: (position: Vec3) => space.standing(position), clear: (position: Vec3) => space.clear(position) };
};
export const clearStartEntrance = (registry: Registry, template: CompiledTemplate): boolean => {
  const entrance = template.access?.entrance;
  if (!(entrance && new TemplateSpace(registry, { ...template, pieces: [] }).standing(entrance))) {
    return false;
  }
  const space = new TemplateSpace(registry, template);
  return [...bodyCells(entrance)].every(([x, y, z]) => !space.occupied(x, y, z, false));
};
const key = (pos: Vec3): string => pos.join(',');
const FLOOD_STEPS: readonly (readonly [number, number])[] = [
  [0.5, 0],
  [-0.5, 0],
  [0, 0.5],
  [0, -0.5],
];

class TemplateSpace {
  readonly registry: Registry;
  readonly template: CompiledTemplate;
  readonly solids: Set<number>;
  readonly furniture: Uint8Array;
  /** Every furniture cell this space's answers have read, when it notes them; see `agrees`. */
  readonly read: Set<number> | undefined;
  constructor(registry: Registry, template: CompiledTemplate, options?: { noteReads?: boolean }) {
    this.registry = registry;
    this.template = template;
    this.read = options?.noteReads ? new Set() : undefined;
    this.solids = new Set(registry.blocks.flatMap((block, index) => (block.solid ? [index] : [])));
    const [sx, sy, sz] = template.size;
    this.furniture = new Uint8Array(sx * sy * sz);
    for (const piece of template.pieces) {
      const flags =
        Number(this.furnitureStops(piece.furniture, false)) | (Number(this.furnitureStops(piece.furniture, true)) << 1);
      this.stop(piece, flags);
    }
    // A parked vehicle's whole room, doors open or not: no walk may count on the gaps in one.
    for (const vehicle of template.vehicles ?? []) {
      this.stop(vehicle, 3);
    }
  }
  private stop({ pos: [px, py, pz], size }: { readonly pos: Vec3; readonly size: Vec3 }, flags: number): void {
    if (flags === 0) {
      return;
    }
    const [sx, sy, sz] = this.template.size;
    for (const [dx, dy, dz] of cellsOf(size)) {
      const x = px + dx;
      const y = py + dy;
      const z = pz + dz;
      if (x >= 0 && x < sx && y >= 0 && y < sy && z >= 0 && z < sz) {
        this.furniture[x + sx * (z + sz * y)]! |= flags;
      }
    }
  }
  terrain(x: number, y: number, z: number): boolean {
    const [sx, sy, sz] = this.template.size;
    return (
      x < 0 ||
      y < 0 ||
      z < 0 ||
      x >= sx ||
      y >= sy ||
      z >= sz ||
      this.template.ownership?.[x + sx * (z + sz * y)] === 0 ||
      this.solids.has(this.template.blocks[x + sx * (z + sz * y)]!)
    );
  }
  furnitureStops(id: string, doorsOpen: boolean): boolean {
    const def = this.registry.furniture.get(id)!;
    return def.door ? !doorsOpen : def.solid !== false;
  }
  occupied(x: number, y: number, z: number, doorsOpen: boolean): boolean {
    if (this.terrain(x, y, z)) {
      return true;
    }
    const [sx, , sz] = this.template.size;
    const index = x + sx * (z + sz * y);
    this.read?.add(index);
    return (this.furniture[index]! & (doorsOpen ? 2 : 1)) !== 0;
  }
  /**
   * Whether `other`, over the same blocks, holds the same furniture in every cell this space has read, so it would
   * have answered alike. A space that notes no reads agrees with none.
   */
  agrees(other: TemplateSpace): boolean {
    if (!this.read) {
      return false;
    }
    for (const index of this.read) {
      if (this.furniture[index] !== other.furniture[index]) {
        return false;
      }
    }
    return true;
  }
  clear([x, feet, z]: Vec3): boolean {
    // Hot at content build: the flood calls this per candidate step, so no generator or tuples.
    const yEnd = Math.ceil(feet + BODY_HEIGHT);
    const zEnd = Math.ceil(z + BODY_HALF_WIDTH);
    const xEnd = Math.ceil(x + BODY_HALF_WIDTH);
    for (let y = Math.floor(feet); y < yEnd; y++) {
      for (let bz = Math.floor(z - BODY_HALF_WIDTH); bz < zEnd; bz++) {
        for (let bx = Math.floor(x - BODY_HALF_WIDTH); bx < xEnd; bx++) {
          if (this.occupied(bx, y, bz, true)) {
            return false;
          }
        }
      }
    }
    return true;
  }
  standing(pos: Vec3): boolean {
    const [x, feet, z] = pos;
    if (!this.clear(pos)) {
      return false;
    }
    for (let bz = Math.floor(z - BODY_HALF_WIDTH); bz < Math.ceil(z + BODY_HALF_WIDTH); bz++) {
      for (let bx = Math.floor(x - BODY_HALF_WIDTH); bx < Math.ceil(x + BODY_HALF_WIDTH); bx++) {
        const [sx, sy, sz] = this.template.size;
        const support = feet - 1;
        if (
          bx >= 0 &&
          bx < sx &&
          bz >= 0 &&
          bz < sz &&
          support >= 0 &&
          support < sy &&
          this.template.ownership?.[bx + sx * (bz + sz * support)] !== 0 &&
          this.occupied(bx, support, bz, true)
        ) {
          return true;
        }
      }
    }
    return false;
  }
  flightIssues(stair: StairDef, index: number): SpatialIssue[] {
    const floors = new Map(this.template.access!.storeys.map((floor) => [floor.id, floor.floor]));
    const path = `.access.stairs[${index}]`;
    const plan = planFlight(stair, this.template.size);
    if (
      !plan ||
      floors.get(stair.from) !== stair.lower[1] ||
      floors.get(stair.to) !== stair.upper[1] ||
      !this.solids.has(this.registry.blockIds.get(stair.block) ?? -1)
    ) {
      return [
        [
          path,
          'flight needs a solid block, joined floor ids/heights, and one-block rises along a straight, aligned run',
        ],
      ];
    }
    const issues: SpatialIssue[] = [];
    if ([-1, 0, plan.rise, plan.rise + 1].flatMap(plan.row).some(([x, feet, z]) => !this.terrain(x, feet - 1, z))) {
      issues.push([path, 'flight needs supported landings at both ends']);
    }
    const blocked = this.flightHeadroom(stair, plan);
    if (blocked) {
      issues.push([path, `flight needs standing and step-up headroom; blocked cell [${blocked.join(',')}]`]);
    }
    return issues;
  }
  private *flightSamples(stair: StairDef, plan: FlightPlan): Generator<Vec3> {
    // Sample the same half-grid route and raise-then-move envelope as the floor flood.
    // A wide body can overlap two future treads, so clearance follows their support heights.
    const rows = Array.from({ length: plan.rise + 3 }, (_, i) => i - 1).flatMap(plan.row);
    const along = plan.direction[0] === 0 ? 2 : 0;
    const across = along === 0 ? 2 : 0;
    const crossMin = stair.lower[across] - stair.width / 2;
    for (
      let cross = Math.ceil((crossMin + BODY_HALF_WIDTH) * 2) / 2;
      cross <= crossMin + stair.width - BODY_HALF_WIDTH;
      cross += 0.5
    ) {
      let previous: Vec3 = [...stair.lower];
      for (let distance = 0; distance <= plan.rise + 1; distance += 0.5) {
        const pos: Vec3 = [...stair.lower];
        pos[along] += plan.direction[along] * distance;
        pos[across] = cross;
        const columns = [...bodyCells([pos[0], 0, pos[2]])].filter((cell) => cell[1] === 0);
        pos[1] = Math.max(
          ...rows.filter(([x, , z]) => columns.some(([bx, , bz]) => bx === x && bz === z)).map((row) => row[1]),
        );
        const sweep = pos[1] > previous[1] ? [[previous[0], pos[1], previous[2]] as Vec3, pos] : [pos];
        yield* sweep;
        previous = pos;
      }
    }
  }
  private flightHeadroom(stair: StairDef, plan: FlightPlan): Vec3 | undefined {
    for (const sample of this.flightSamples(stair, plan)) {
      const blocked = [...bodyCells(sample)].find(([x, y, z]) => this.occupied(x, y, z, false));
      if (blocked) {
        return blocked;
      }
    }
    return undefined;
  }
  private addFlightHeadroom(stair: StairDef, layer: number, cells: Set<string>): void {
    const plan = planFlight(stair, this.template.size);
    if (!plan) {
      return;
    }
    for (let step = 1; step < plan.rise; step++) {
      for (const [x, , z] of plan.row(step)) {
        cells.add(`${x},${z}`);
      }
    }
    for (const sample of this.flightSamples(stair, plan)) {
      for (const [x, y, z] of bodyCells(sample)) {
        if (y === layer) {
          cells.add(`${x},${z}`);
        }
      }
    }
  }
  private hasFloorOpeningOutsideHeadroom(floor: number, headroom: Set<string>, reached: Set<string>): boolean {
    const [sx, , sz] = this.template.size;
    const layer = floor - 1;
    for (let z = 0; z < sz; z++) {
      for (let x = 0; x < sx; x++) {
        const block = this.template.blocks[x + sx * (z + sz * layer)]!;
        const standingHere = reached.has(key([x + 0.5, floor, z + 0.5]));
        if (standingHere && !(this.solids.has(block) || headroom.has(`${x},${z}`))) {
          return true;
        }
      }
    }
    return false;
  }
  upperFloorOpeningIssues(reached: Set<string>): SpatialIssue[] {
    const access = this.template.access!;
    const floors = new Map(access.storeys.map((floor) => [floor.id, floor.floor]));
    for (const floor of access.storeys) {
      const incoming = access.stairs.filter(
        (stair) => stair.to === floor.id && (floors.get(stair.from) ?? floor.floor) < floor.floor,
      );
      if (incoming.length === 0) {
        continue;
      }
      const headroom = new Set<string>();
      for (const stair of incoming) {
        this.addFlightHeadroom(stair, floor.floor - 1, headroom);
      }
      if (this.hasFloorOpeningOutsideHeadroom(floor.floor, headroom, reached)) {
        return [['.access.stairs', 'upper-storey floor opening extends beyond flight footprint and headroom']];
      }
    }
    return [];
  }
  canMove(from: Vec3, next: Vec3): boolean {
    if (!this.standing(next)) {
      return false;
    }
    // The physics step-up sweep raises the body one block before moving sideways.
    return next[1] <= from[1] || (this.clear([from[0], next[1], from[2]]) && this.clear(next));
  }
  reached(entrance: Vec3, within: (position: Vec3) => boolean = () => true): Set<string> {
    return this.extend(new Set([key(entrance)]), [entrance], within);
  }
  /** Adds to `reached` every position a body walks to from the positions in `queue` without leaving `within`. */
  extend(reached: Set<string>, queue: Vec3[], within: (position: Vec3) => boolean): Set<string> {
    for (const from of queue) {
      for (const [dx, dz] of FLOOD_STEPS) {
        for (const dy of [0, 1, -1]) {
          const next: Vec3 = [from[0] + dx, from[1] + dy, from[2] + dz];
          const id = key(next);
          if (!reached.has(id) && within(next) && this.canMove(from, next)) {
            reached.add(id);
            queue.push(next);
          }
        }
      }
    }
    return reached;
  }
  floorIssues(reached: Set<string>): SpatialIssue[] {
    const issues: SpatialIssue[] = [];
    const [sx, , sz] = this.template.size;
    for (const floor of this.template.access!.storeys) {
      let cells = 0;
      let disconnected = false;
      for (let z = 0.5; z < sz; z += 0.5) {
        for (let x = 0.5; x < sx; x += 0.5) {
          const pos: Vec3 = [x, floor.floor, z];
          if (this.standing(pos)) {
            cells += 1;
            disconnected ||= !reached.has(key(pos));
          }
        }
      }
      if (cells === 0 || disconnected) {
        issues.push([
          '.access.storeys',
          `storey "${floor.id}" has floor space unreachable from the entrance through openings, openable doors and flights`,
        ]);
      }
    }
    return issues;
  }
}

function* doorFaceCells(
  template: CompiledTemplate,
  piece: CompiledTemplate['pieces'][number],
  across: number,
): Generator<Vec3> {
  const [sx, , sz] = template.size;
  const [x0, y0, z0] = piece.pos;
  const [width, height, depth] = piece.size;
  const acrossX = piece.facing === 'e' || piece.facing === 'w';
  if (across < 0 || across >= (acrossX ? sx : sz)) {
    return;
  }
  const alongStart = acrossX ? z0 : x0;
  const alongLength = acrossX ? depth : width;
  for (let y = y0; y < y0 + height; y += 1) {
    for (let along = alongStart; along < alongStart + alongLength; along += 1) {
      yield acrossX ? [across, y, along] : [along, y, across];
    }
  }
}

const solidDoorFace = (
  template: CompiledTemplate,
  solids: Set<number>,
  piece: CompiledTemplate['pieces'][number],
  across: number,
): boolean => {
  let cells = 0;
  for (const [x, y, z] of doorFaceCells(template, piece, across)) {
    cells += 1;
    if (!solids.has(template.blocks[x + template.size[0] * (z + template.size[2] * y)]!)) {
      return false;
    }
  }
  return cells > 0;
};

export const templateDoorIssues = (registry: Registry, template: CompiledTemplate): SpatialIssue[] => {
  const solids = new Set(registry.blocks.flatMap((block, index) => (block.solid ? [index] : [])));
  return template.pieces.flatMap((piece, index) => {
    const def = registry.furniture.get(piece.furniture);
    // A hatch opens into the space above and below it, not across a wall.
    if (!def?.door || isBodyDoor(def) || def.door.hatch) {
      return [];
    }
    const acrossX = piece.facing === 'e' || piece.facing === 'w';
    const [x, , z] = piece.pos;
    const [width, , depth] = piece.size;
    const face = acrossX ? x : z;
    const thickness = acrossX ? width : depth;
    const blocked = [-1, thickness].some((offset) => solidDoorFace(template, solids, piece, face + offset));
    return blocked ? [[`.pieces[${index}]`, 'opens onto solid cells on one side'] as SpatialIssue] : [];
  });
};

export const templateSpillIssues = (registry: Registry, template: CompiledTemplate): SpatialIssue[] => {
  if (!template.pieces.some((piece) => piece.spill)) {
    return [];
  }
  const space = new TemplateSpace(registry, template);
  const [sx, , sz] = template.size;
  const issues: SpatialIssue[] = [];
  for (const piece of template.pieces) {
    if (!piece.spill) {
      continue;
    }
    const path = `.pieces[${piece.pos.join(',')}].spill`;
    const { damageKind, radiusMetres } = piece.spill;
    if (!registry.damageKinds.has(damageKind)) {
      issues.push([path, `unknown damage kind "${damageKind}"`]);
    }
    if (2 * radiusMetres > Math.min(sx, sz) * TEMPLATE_BLOCK_SIZE) {
      issues.push([path, 'spill exceeds template']);
      continue;
    }
    const { pos, floor } = spillAt(piece, piece.spill, TEMPLATE_BLOCK_SIZE, (cell) =>
      placedBlockAt({ template, origin: [0, 0, 0], turn: 0 }, cell),
    );
    if (
      !space.standing(pos) ||
      floor.some(
        ({ cell: [x, y, z], original }) =>
          original === undefined || !space.solids.has(original) || space.occupied(x, y + 1, z, false),
      )
    ) {
      issues.push([path, 'spill needs clear space on a solid floor']);
    }
  }
  return issues;
};

export const templateSpawnClearanceIssues = (registry: Registry, template: CompiledTemplate): SpatialIssue[] => {
  const space = new TemplateSpace(registry, template);
  const [sx, sy, sz] = template.size;
  return template.spawns.flatMap((spawn, index) => {
    const type = registry.actors.get(spawn.actor);
    if (!type) {
      return [];
    }
    const blocked = spawnOverlappingSolidBlock(
      spawn.pos,
      actorBodyDimensions(type, TEMPLATE_BLOCK_SIZE),
      (x, y, z) => x >= 0 && y >= 0 && z >= 0 && x < sx && y < sy && z < sz && space.occupied(x, y, z, false),
    );
    return blocked
      ? [[`.spawns[${index}]`, `spawn body overlaps solid cell [${blocked.join(',')}]`] as SpatialIssue]
      : [];
  });
};

const reservedBody = (
  template: CompiledTemplate,
  [x, feet, z]: Vec3,
  free: (cell: Vec3) => boolean = () => false,
): boolean => {
  const { reserved } = template;
  if (!reserved) {
    return true;
  }
  // Hot at content build: the flood calls this per candidate step, as it does `TemplateSpace`, `clear`.
  const [sx, sy, sz] = template.size;
  const [x0, y0, z0] = [Math.floor(x - BODY_HALF_WIDTH), Math.floor(feet), Math.floor(z - BODY_HALF_WIDTH)];
  const [xEnd, yEnd, zEnd] = [
    Math.ceil(x + BODY_HALF_WIDTH),
    Math.ceil(feet + BODY_HEIGHT),
    Math.ceil(z + BODY_HALF_WIDTH),
  ];
  if (x0 < 0 || y0 < 0 || z0 < 0 || xEnd > sx || yEnd > sy || zEnd > sz) {
    return false;
  }
  for (let y = y0; y < yEnd; y++) {
    for (let bz = z0; bz < zEnd; bz++) {
      for (let bx = x0; bx < xEnd; bx++) {
        if (reserved[bx + sx * (bz + sz * y)] !== 1 && !free([bx, y, bz])) {
          return false;
        }
      }
    }
  }
  return true;
};

export const templateClimbCertificate = (
  registry: Registry,
  placement: Placement,
  link: ClimbLink,
): string | undefined => {
  const { template } = placement;
  const space = new TemplateSpace(registry, template);
  const entities = new BlockEntities(registry);
  const ladderCells = new Set<string>();
  for (const piece of template.pieces) {
    if (registry.furniture.get(piece.furniture)?.climbable) {
      for (const offset of cellsOf(piece.size)) {
        ladderCells.add(offset.map((value, axis) => value + piece.pos[axis]!).join(','));
      }
    }
  }
  for (const piece of placedPieces(placement)) {
    if (registry.furniture.get(piece.furniture)?.corpse) {
      continue;
    }
    entities.add({
      type: piece.furniture,
      pos: piece.pos,
      size: piece.size,
      facing: piece.facing,
      ...(piece.lock ? { lock: piece.lock } : {}),
    });
  }
  const origin = placedPoint(placement, [0, 0, 0]);
  const xAxis = placedPoint(placement, [1, 0, 0]).map((value, axis) => value - origin[axis]!);
  const zAxis = placedPoint(placement, [0, 0, 1]).map((value, axis) => value - origin[axis]!);
  const local = (point: Readonly<Vec3>): Vec3 => {
    const offset = point.map((value, axis) => value - origin[axis]!);
    return [
      offset.reduce((sum, value, axis) => sum + value * xAxis[axis]!, 0),
      offset[1]!,
      offset.reduce((sum, value, axis) => sum + value * zAxis[axis]!, 0),
    ];
  };
  // Ladder cells are owned connector furniture, not owned-air reservations.
  const admittedBody = (point: Vec3): boolean =>
    !template.reserved ||
    [...bodyCells(point)].every(
      ([x, y, z]) =>
        x >= 0 &&
        x < template.size[0] &&
        y >= 0 &&
        y < template.size[1] &&
        z >= 0 &&
        z < template.size[2] &&
        (template.reserved?.[x + template.size[0] * (z + template.size[2] * y)] === 1 ||
          ladderCells.has([x, y, z].join(','))),
    );
  const clear = (point: Readonly<Vec3>): boolean => admittedBody(local(point)) && space.clear(local(point));
  const standing = (point: Readonly<Vec3>): boolean => admittedBody(local(point)) && space.standing(local(point));
  return climbCertificate(
    {
      entities,
      entityAt: (point) => entities.at(...point),
      clear,
      solid: (cell) => {
        const [x, y, z] = local([cell[0] + 0.5, cell[1], cell[2] + 0.5]).map(Math.floor) as Vec3;
        return space.occupied(x, y, z, true);
      },
      standing,
      connected: (from, to) => from[1] === to[1] && templateStandingRoute(registry, template, local(from), local(to)),
      sweep: (from, to, supported = true) => {
        const steps = Math.max(1, Math.ceil(Math.hypot(...to.map((value, axis) => value - from[axis]!)) * 4));
        for (let step = 0; step <= steps; step++) {
          const point = from.map((value, axis) => value + ((to[axis]! - value) * step) / steps) as Vec3;
          if (!(supported ? standing(point) : clear(point))) {
            return false;
          }
        }
        return true;
      },
    },
    link,
  );
};

export const templateStandingRoute = (registry: Registry, template: CompiledTemplate, from: Vec3, to: Vec3): boolean =>
  templateStandingRouteBeside(registry, template)(from, to);

/** Whether a body at full clearance sweeps every segment of an authored route with support under it. A route's
 * end mouths sit on the piece boundary, where the mated neighbour provides the body's far side, so sampling stays a
 * body's half width inside those two ends only; every interior point, bends included, must stand inside this
 * template alone. */
export const templateRoutePassable = (
  registry: Registry,
  template: CompiledTemplate,
  route: readonly Vec3[],
): boolean => {
  const { standing } = templateBodySpace(registry, template);
  const margin = BODY_HALF_WIDTH + 0.05;
  for (let index = 1; index < route.length; index++) {
    const from = route[index - 1]!;
    const to = route[index]!;
    const length = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
    const start = index === 1 ? margin : 0;
    const end = index === route.length - 1 ? margin : 0;
    if (length <= start + end) {
      return false;
    }
    const steps = Math.max(1, Math.ceil((length - start - end) * 4));
    for (let step = 0; step <= steps; step++) {
      const along = start + ((length - start - end) * step) / steps;
      const point = from.map((value, axis) => value + ((to[axis]! - value) * along) / length) as Vec3;
      if (!standing(point)) {
        return false;
      }
    }
  }
  return true;
};

/** Whether a body walks between two standing points through reserved circulation and the cells `free` admits. */
export const templateStandingRouteBeside = (
  registry: Registry,
  template: CompiledTemplate,
  free?: (cell: Vec3) => boolean,
): ((from: Vec3, to: Vec3) => boolean) => {
  const space = new TemplateSpace(registry, template);
  const reserved = (position: Vec3): boolean => reservedBody(template, position, free);
  const walks = new Map<string, Set<string>>();
  const walked = (from: Vec3): Set<string> => {
    let reached = walks.get(key(from));
    if (!reached) {
      reached = space.reached(from, reserved);
      walks.set(key(from), reached);
    }
    return reached;
  };
  return (from, to) =>
    space.standing(from) && space.standing(to) && reserved(from) && reserved(to) && walked(from).has(key(to));
};

export const templateWalkingRoutes = (
  registry: Registry,
  template: CompiledTemplate,
  from: Vec3,
  targets: readonly Vec3[],
): boolean[] => {
  const space = new TemplateSpace(registry, template);
  const standing = targets.map((point) => space.standing(point));
  if (!(space.standing(from) && standing.some(Boolean))) {
    return targets.map(() => false);
  }
  const reached = space.reached(from);
  return targets.map((point, index) => standing[index]! && reached.has(key(point)));
};

export const templateWalkingRoute = (registry: Registry, template: CompiledTemplate, from: Vec3, to: Vec3): boolean =>
  templateWalkingRoutes(registry, template, from, [to])[0]!;

type TemplateObstacleQuery = Pick<TemplateSpace, 'occupied'>;

export const templateReachObstacles = (
  registry: Registry,
  template: CompiledTemplate,
  space: TemplateObstacleQuery = new TemplateSpace(registry, template),
) => ({
  blockSize: TEMPLATE_BLOCK_SIZE,
  obstacles: { isSolid: (x: number, y: number, z: number) => space.occupied(x, y, z, true), version: 0 },
});

export const templateReachableStandingPositions = (
  registry: Registry,
  template: CompiledTemplate,
  options?: { entrance?: Vec3; within?: (position: Vec3) => boolean },
): Vec3[] => {
  if (!template.access) {
    return [];
  }
  return [
    ...new TemplateSpace(registry, template).reached(options?.entrance ?? template.access.entrance, options?.within),
  ].map((position) => position.split(',').map(Number) as Vec3);
};

export const templateGroundLootReservations = (template: CompiledTemplate, poses: readonly Vec3[]): SpatialIssue[] => {
  const reserved = new Set(poses.flatMap((pose) => [...bodyCells(pose)].map(key)));
  return (template.groundLoot ?? []).flatMap((point, index): SpatialIssue[] =>
    reserved.has(key(point.pos)) ? [[`.groundLoot[${index}]`, 'ground loot overlaps a reserved route pose']] : [],
  );
};

/** Where ground loot lies; what it supplies is `groundLootSupplyIssues`. */
export const templateGroundLootIssues = (registry: Registry, template: CompiledTemplate): SpatialIssue[] => {
  if (!template.groundLoot?.length) {
    return [];
  }
  const space = new TemplateSpace(registry, template);
  const inventory = new Inventory(registry);
  if (!(reachTuning(registry) && claimed(registry.player, 'player'))) {
    return [['.groundLoot', 'ground loot needs player inventory reach tuning and the player body']];
  }
  const issues: SpatialIssue[] = [];
  const poses = Object.values(template.anchors ?? {})
    .filter((anchor) => anchor.kind === 'standing')
    .map((anchor) => anchor.at);
  poses.push(...(template.ports ?? []).map((port) => port.standing));
  if (template.access) {
    poses.push(template.access.entrance, ...template.access.stairs.flatMap((stair) => [stair.lower, stair.upper]));
  }
  issues.push(...templateGroundLootReservations(template, poses));
  const [sx, sy, sz] = template.size;
  template.groundLoot.forEach((point, index) => {
    const path = `.groundLoot[${index}]`;
    const [x, y, z] = point.pos;
    const feet: Vec3 = [x + 0.5, y, z + 0.5];
    const support = x + sx * (z + sz * (y - 1));
    if (
      !point.pos.every(Number.isInteger) ||
      x < 0 ||
      x >= sx ||
      y < 1 ||
      y >= sy ||
      z < 0 ||
      z >= sz ||
      !registry.blocks[template.blocks[support]!]?.solid ||
      !space.standing(feet) ||
      !pileInReach(
        {
          inventory,
          position: feet,
          chestHeightMetres: standingChestMetres(registry),
          ...templateReachObstacles(registry, template, space),
        },
        point.pos,
      )
    ) {
      issues.push([path, 'ground loot needs a solid floor, standing body clearance and visible reach']);
    }
    const cell = x + sx * (z + sz * y);
    const inPort = template.ports?.some(({ clearance: { min, size } }) =>
      point.pos.every((value, axis) => value >= min[axis]! && value < min[axis]! + size[axis]!),
    );
    const inDoor = template.pieces.some(
      (piece) =>
        registry.furniture.get(piece.furniture)?.door &&
        x + 1 > piece.pos[0] - BODY_HALF_WIDTH &&
        x < piece.pos[0] + piece.size[0] + BODY_HALF_WIDTH &&
        y + 1 > piece.pos[1] &&
        y < piece.pos[1] + piece.size[1] &&
        z + 1 > piece.pos[2] - BODY_HALF_WIDTH &&
        z < piece.pos[2] + piece.size[2] + BODY_HALF_WIDTH,
    );
    if (template.reserved?.[cell] || inPort || inDoor) {
      issues.push([path, 'ground loot must keep out of reserved circulation, gateways and door approaches']);
    }
  });
  return issues;
};

export const templateStoreyIssues = (template: CompiledTemplate): SpatialIssue[] => {
  const { access } = template;
  if (!access) {
    return [];
  }
  const floors = new Map(access.storeys.map((floor) => [floor.id, floor.floor]));
  if (
    floors.size !== access.storeys.length ||
    new Set(floors.values()).size !== floors.size ||
    !floors.has(access.ground) ||
    access.storeys.some((floor) => floor.floor < 1 || floor.floor + BODY_HEIGHT > template.size[1])
  ) {
    return [['.access.storeys', 'storeys need unique ids/heights, a ground storey, and room for a standing body']];
  }
  return [];
};

export const templateSpatialIssues = (registry: Registry, template: CompiledTemplate): SpatialIssue[] => {
  const { access } = template;
  if (!access) {
    return [];
  }
  const metadata = templateStoreyIssues(template);
  if (metadata.length > 0) {
    return metadata;
  }
  const space = new TemplateSpace(registry, template);
  const issues = access.stairs.flatMap((stair, index) => space.flightIssues(stair, index));
  if (issues.length > 0) {
    return issues;
  }
  if (!space.standing(access.entrance)) {
    return [['.access.entrance', 'entrance needs support and standing headroom']];
  }
  const reached = space.reached(access.entrance);
  const openingIssues = space.upperFloorOpeningIssues(reached);
  if (openingIssues.length > 0) {
    return openingIssues;
  }
  if (groundEdges(template, reached).size === 0) {
    return [['.access.entrance', 'entrance must reach a standing opening at the footprint edge on the ground storey']];
  }
  return space.floorIssues(reached);
};

/** The footprint edges, by facing at turn 0, that a ground-storey standing position in `reached` opens onto. */
const groundEdges = (template: CompiledTemplate, reached: ReadonlySet<string>): Set<Facing> => {
  const [sx, , sz] = template.size;
  const ground = template.access?.storeys.find((floor) => floor.id === template.access?.ground)?.floor;
  const edges = new Set<Facing>();
  for (const point of reached) {
    const [x, y, z] = point.split(',').map(Number) as Vec3;
    if (y !== ground) {
      continue;
    }
    if (z <= 1) {
      edges.add('n');
    }
    if (x >= sx - 1) {
      edges.add('e');
    }
    if (z >= sz - 1) {
      edges.add('s');
    }
    if (x <= 1) {
      edges.add('w');
    }
  }
  return edges;
};

/**
 * The footprint edges a body reaches on the ground storey walking from the entrance through reserved circulation, the
 * only air body proofs may rely on, and the cells `free` admits; none without access.
 */
export const templateEntranceEdges = (
  registry: Registry,
  template: CompiledTemplate,
  free?: (cell: Vec3) => boolean,
): Set<Facing> => groundEdges(template, reservedReach(registry, template, free));

/** The cells a walk may cross through a door leaf that opens: the placed half of the doorway contract
 * (`packages/engine/src/core/templates.ts`, `doorway`). A locked or boarded leaf passes, because a key or forcing
 * opens the lock and breaking blows a boarded leaf open. */
const doorwayFree = (registry: Registry, template: CompiledTemplate): ((cell: Vec3) => boolean) => {
  const crossed = new Set<string>();
  for (const piece of template.pieces) {
    const def = registry.furniture.get(piece.furniture);
    if (!(def && boardableDoor(def))) {
      continue;
    }
    const [x0, y0, z0] = piece.pos;
    const [w, h, d] = piece.size;
    for (let y = y0; y < y0 + h; y++) {
      for (let z = z0; z < z0 + d; z++) {
        for (let x = x0; x < x0 + w; x++) {
          crossed.add(`${x},${y},${z}`);
        }
      }
    }
  }
  return (cell) => crossed.has(cell.join(',')) || template.doorway?.[ownershipCell(template.size, cell)] === 1;
};

/** Whether a cell lies on the footprint's declared front edge. */
const onEdge = (front: Exclude<Facing, 'up' | 'down'>, [sx, , sz]: Vec3, [x, , z]: Vec3): boolean => {
  if (front === 'n') {
    return z <= 1;
  }
  if (front === 's') {
    return z >= sz - 1;
  }
  return front === 'e' ? x >= sx - 1 : x <= 1;
};

/**
 * The ground-storey cell on the declared front edge that the entrance walk reaches, nearest the entrance: the
 * opening a local approach attaches to (`packages/engine/src/core/lotApproach.ts`, `approachCells`). Undefined
 * when the walk reaches no opening on that edge; the walk crosses doorways as the doorway contract allows.
 */
export const templateFrontOpening = (registry: Registry, template: CompiledTemplate): Vec3 | undefined => {
  const { access } = template;
  if (!access) {
    return undefined;
  }
  const ground = access.storeys.find((storey) => storey.id === access.ground)?.floor;
  const front = access.front ?? 'n';
  let best: Vec3 | undefined;
  for (const point of reservedReach(registry, template, doorwayFree(registry, template))) {
    const cell = point.split(',').map(Number) as Vec3;
    if (cell[1] !== ground || !onEdge(front, template.size, cell)) {
      continue;
    }
    const nearer = (candidate: Vec3): boolean =>
      best === undefined ||
      distance2(candidate, access.entrance) < distance2(best, access.entrance) ||
      (distance2(candidate, access.entrance) === distance2(best, access.entrance) &&
        (candidate[0] < best[0] || (candidate[0] === best[0] && candidate[2] < best[2])));
    if (nearer(cell)) {
      best = cell;
    }
  }
  return best;
};

const distance2 = (a: Vec3, b: Vec3): number => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

const reservedReach = (registry: Registry, template: CompiledTemplate, free?: (cell: Vec3) => boolean): Set<string> =>
  template.access
    ? new TemplateSpace(registry, template).reached(template.access.entrance, (position) =>
        reservedBody(template, position, free),
      )
    : new Set();

/** The cells bodies at walked positions stand beside on their own layers, and under up to the first stop overhead. */
interface BodySides {
  readonly beside: Set<string>;
  readonly under: Set<string>;
}

const bodySides = (space: TemplateSpace, positions: Iterable<string>): BodySides => {
  const beside = new Set<string>();
  const under = new Set<string>();
  for (const position of positions) {
    const cells = [...bodyCells(position.split(',').map(Number) as Vec3)];
    const head = Math.max(...cells.map(([, y]) => y));
    for (const [x, y, z] of cells) {
      for (const [dx, dz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        beside.add(key([x + dx, y, z + dz]));
      }
      if (y === head) {
        for (let above = y + 1; !space.occupied(x, above, z, true); above++) {
          under.add(key([x, above, z]));
        }
      }
    }
  }
  return { beside, under };
};

/** Whether a body at `position` can step to one whose cells meet the box bounding `cells`. */
const stepsInto = (cells: readonly Vec3[]): ((position: Vec3) => boolean) => {
  if (cells.length === 0) {
    return () => false;
  }
  const min = [0, 1, 2].map((axis) => Math.min(...cells.map((cell) => cell[axis]!)));
  const max = [0, 1, 2].map((axis) => Math.max(...cells.map((cell) => cell[axis]!)) + 1);
  // A step moves half a block across or one block up or down; see `TemplateSpace`, `extend`.
  const across = (value: number, axis: number) =>
    value - BODY_HALF_WIDTH - 0.5 < max[axis]! && value + BODY_HALF_WIDTH + 0.5 > min[axis]!;
  return ([x, feet, z]) => across(x, 0) && across(z, 2) && feet - 1 < max[1]! && feet + BODY_HEIGHT + 1 > min[1]!;
};

/** One furniture draw a `templateDrawReaches` walk serves. */
export interface FurnitureDraw {
  /** Every piece the draw places; a subset of the template's. */
  readonly pieces: CompiledTemplate['pieces'];
  /** Every vehicle the draw parks, likewise. */
  readonly vehicles: NonNullable<CompiledTemplate['vehicles']>;
  /** The cells beyond reserved circulation its walk may cross: the base's, and some of `extra`. */
  readonly free: (cell: Vec3) => boolean;
  readonly extra: readonly Vec3[];
}

/**
 * For each furniture draw over `template`, whether a body walking from the entrance can stand beside a box: one of its
 * body cells is next to one of the box's cells on the same layer. A box `hung` from a ceiling is beside a body standing
 * under it instead: one of its cells is straight above the body with only open cells between. The walk keeps to
 * reserved circulation and the cells the draw's `free` admits; none without access.
 *
 * Draws differ only in the furniture they leave out and the extra cells they free, so the walk through the base's
 * cells with all the template's pieces at once runs once. A draw re-walks from there only next to its extra cells, or
 * on its own when it leaves out furniture in a cell that walk read, so the cost follows what draws change.
 */
export const templateDrawReaches = (
  registry: Registry,
  template: CompiledTemplate,
  base: (cell: Vec3) => boolean,
): ((draw: FurnitureDraw) => (box: { readonly pos: Vec3; readonly size: Vec3 }, hung?: boolean) => boolean) => {
  const entrance = template.access?.entrance;
  if (!entrance) {
    return () => () => false;
  }
  const shared = new TemplateSpace(registry, template, { noteReads: true });
  const walked = shared.reached(entrance, (position) => reservedBody(template, position, base));
  const sharedSides = bodySides(shared, walked);
  return ({ pieces, vehicles, free, extra }) => {
    const space = new TemplateSpace(registry, { ...template, pieces, vehicles });
    const within = (position: Vec3) => reservedBody(template, position, free);
    let sides: BodySides[];
    if (shared.agrees(space)) {
      const near = stepsInto(extra);
      const queue = [...walked].map((position) => position.split(',').map(Number) as Vec3).filter(near);
      const reached = space.extend(new Set(walked), queue, within);
      sides = [
        sharedSides,
        bodySides(
          space,
          [...reached].filter((position) => !walked.has(position)),
        ),
      ];
    } else {
      sides = [bodySides(space, space.reached(entrance, within))];
    }
    return ({ pos, size }, hung = false) =>
      [...cellsOf(size)].some((offset) => {
        const cell = key(offset.map((value, axis) => value + pos[axis]!) as Vec3);
        return sides.some(({ beside, under }) => (hung ? under : beside).has(cell));
      });
  };
};
