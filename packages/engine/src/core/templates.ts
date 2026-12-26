// Building templates (`packages/deadvox/DESIGN.md`, "Generating the world in layers"): ASCII layers
// with a palette. A template is compiled once against the registry: every cell gets a
// block id, and furniture marks become pieces anchored at their lowest corner. A
// placement puts it in the world at an origin, turned by quarter turns, and stamps
// whatever part of it falls inside a chunk, so buildings that span chunks come out
// the same whichever chunk generates first.

import { type AftermathOdds, aftermathWeight, innerAftermathOdds } from './aftermathOdds.ts';
import type { Chunk } from './chunk.ts';
import type { SpawnTimeWindowField } from './clock.ts';
import { compareCodeUnits } from './codeUnitOrder.ts';
import type { Registry, TemplateDef } from './content.ts';
import { CHUNK, type Vec3 } from './coords.ts';
import { type LootContext, type LootDepth, lootDepthOf } from './loot.ts';
import type { Tip } from './orientation.ts';
import { pickWeighted, Rng } from './random.ts';
import { PLAN_KEY_PREFIX } from './schema/parkedVehicle.ts';
import type { SpillDef } from './schema/templates.ts';
import type {
  DecalDef,
  DoorLockDef,
  FixedLootItemDef,
  GroundLootSupply,
  KitAnchor,
  KitPort,
  KitRef,
  LayoutVehicle,
  MapAssemblyDef,
  MapPieceDef,
  TemplateAccess,
} from './schema.ts';
import { TEMPLATE_BLOCK_SIZE } from './settlementSpawns.ts';
import { constructFlight } from './stairFlight.ts';
import { compileOwnership, ownershipCell } from './templateOwnership.ts';
import type { TerrainPlacement } from './terrainPlan.ts';
import { parkedRoom, turnedFacing } from './vehicleProjection.ts';

/** Horizontal front facings follow WORLD_NORTH in coords.ts. */
export type Facing = 'n' | 'e' | 's' | 'w';
/** Quarter turns clockwise seen from above: a turn takes north to east. */
export type Turn = 0 | 1 | 2 | 3;

const FACINGS: readonly Facing[] = ['n', 'e', 's', 'w'];

export const turnFacing = (facing: Facing, turn: Turn): Facing => FACINGS[(FACINGS.indexOf(facing) + turn) % 4]!;

/** The turn that puts `facing` where `target` already faces: the inverse of `turnFacing`. */
export const turnToward = (facing: Facing, target: Facing): Turn =>
  ((FACINGS.indexOf(target) - FACINGS.indexOf(facing) + 4) % 4) as Turn;

/** A piece's cells as [x, y, z], seen from the template after its authored pose. */
export const pieceSize = (size: readonly [number, number, number], facing: Facing, tip?: Tip): Vec3 => {
  let tipped: Vec3 = [size[0], size[1], size[2]];
  if (tip === 'back' || tip === 'front') {
    tipped = [size[0], size[2], size[1]];
  } else if (tip === 'left' || tip === 'right') {
    tipped = [size[1], size[0], size[2]];
  }
  if (facing === 'e' || facing === 'w') {
    return [tipped[2], tipped[1], tipped[0]];
  }
  return tipped;
};

/** Every [x, y, z] in a box, in (y, z, x) order: lowest layer first, then rows, then cells. */
export function* cellsOf([sx, sy, sz]: readonly [number, number, number]): Generator<Vec3> {
  for (let y = 0; y < sy; y++) {
    for (let z = 0; z < sz; z++) {
      for (let x = 0; x < sx; x++) {
        yield [x, y, z];
      }
    }
  }
}

type TemplateCells = Pick<TemplateDef, 'size' | 'layers'>;

/** The character at a template cell, or undefined outside the layers. */
const charAt = (template: TemplateCells, x: number, y: number, z: number): string | undefined => {
  const row = template.layers[y]?.[z] ?? '';
  return row.length === template.size[0] ? row[x] : [...row][x];
};

function* markedCells(template: TemplateCells, char: string): Generator<Vec3> {
  const [sx, sy, sz] = template.size;
  for (let y = 0; y < sy; y++) {
    for (let z = 0; z < sz; z++) {
      const text = template.layers[y]?.[z] ?? '';
      const row = text.length === sx ? text : [...text];
      for (let x = row.indexOf(char); x >= 0 && x < sx; x = row.indexOf(char, x + 1)) {
        yield [x, y, z];
      }
    }
  }
}

/**
 * Splits the cells marked with a character into whole pieces of a size. Pieces are
 * found from their lowest corner: the first unclaimed marked cell in (y, z, x) order.
 * Returns the anchors, or why the marks don't split into whole pieces.
 */
export const findPieces = (
  template: TemplateCells,
  char: string,
  piece: Vec3,
): { anchors: Vec3[]; problem?: undefined } | { anchors?: undefined; problem: string } => {
  const claimed = new Set<string>();
  /** Claims the piece anchored at a cell; false if any of its cells isn't marked or is taken. */
  const claim = (x: number, y: number, z: number): boolean => {
    for (const [dx, dy, dz] of cellsOf(piece)) {
      const key = `${x + dx},${y + dy},${z + dz}`;
      if (charAt(template, x + dx, y + dy, z + dz) !== char || claimed.has(key)) {
        return false;
      }
      claimed.add(key);
    }
    return true;
  };
  const anchors: Vec3[] = [];
  for (const [x, y, z] of markedCells(template, char)) {
    if (claimed.has(`${x},${y},${z}`)) {
      continue;
    }
    if (!claim(x, y, z)) {
      return { problem: `the piece at [${x}, ${y}, ${z}] needs ${piece.join(' × ')} cells marked "${char}"` };
    }
    anchors.push([x, y, z]);
  }
  return { anchors };
};

/** Actual door-lock occurrences, not unused palette declarations. */
export const templateLockIds = (registry: Registry, template: TemplateDef | MapPieceDef): string[] =>
  Object.entries(template.palette).flatMap(([char, entry]) => {
    if (typeof entry === 'string' || !('lock' in entry) || !entry.lock || !entry.furniture) {
      return [];
    }
    const furniture = registry.furniture.get(entry.furniture);
    if (!furniture?.door) {
      return [];
    }
    const { id } = entry.lock;
    return (findPieces(template, char, pieceSize(furniture.size, entry.facing ?? 'n', entry.tip)).anchors ?? []).map(
      () => id,
    );
  });

/** The door locks a compiled building carries, once per placed door, so stacked storeys and assembly pieces count. */
export const compiledLockIds = (registry: Registry, template: CompiledTemplate): string[] =>
  template.pieces.flatMap(({ furniture, lock }) => (lock && registry.furniture.get(furniture)?.door ? [lock.id] : []));

/** Boards an authored door starts with: a `boardings` id on one of its faces. */
interface PieceBoarding {
  type: string;
  side: 'front' | 'back';
}

/** A piece of furniture in a template, in template coordinates. */
interface Piece {
  lootUsage?: LootContext['usage'];
  lootDepth?: LootDepth;
  lock?: DoorLockDef;
  boarding?: PieceBoarding;
  fixed?: true;
  items?: readonly FixedLootItemDef[];
  spill?: SpillDef;
  /** An authored worn share that replaces the furniture's seeded wear roll. */
  wear?: number;
  /** A battery piece's stored energy at the start, as a share of its capacity. */
  stored?: number;
  furniture: string;
  /** The palette's loot table. */
  loot?: string | undefined;
  facing: Facing;
  tip?: Tip;
  pos: Vec3;
  size: Vec3;
}

/** A vehicle in a template's own cells: the room it takes, and the point in it where it is parked. */
export interface TemplateVehicle extends Omit<LayoutVehicle, 'placementKey' | 'position'> {
  readonly pos: Vec3;
  readonly size: Vec3;
  readonly at: Vec3;
}

export interface GroundLootMarker {
  readonly pos: Vec3;
  readonly supply: GroundLootSupply;
  readonly lootUsage?: LootContext['usage'];
  readonly lootDepth?: LootDepth;
}

export interface SpawnMarker extends SpawnTimeWindowField {
  outfitMix?: string;
  actor: string;
  chance: number;
  pos: Vec3;
}

export interface VoxelProvenance {
  readonly condition?: TemplateDef['condition'];
  readonly owner: string;
  readonly source: string;
  readonly variant: string;
  readonly slotPath: string;
  readonly turn: Turn;
}

export interface CompiledTemplate {
  readonly condition?: { readonly mean: number; readonly spread: number; readonly paneThreshold: number };
  readonly lootContext: LootContext;
  readonly id: string;
  readonly size: Vec3;
  /** A block id per cell, x + sx * (z + sz * y). Furniture and spawn cells are air. */
  readonly blocks: Uint16Array;
  /** One where the cell is "the ground here": nothing is stamped and the site's surface shows. */
  readonly ground?: Uint8Array;
  /** Zero is unclaimed, one owns occupancy, two owns air. */
  readonly ownership?: Uint8Array;
  readonly reserved?: Uint8Array;
  /** One where the cell lies in a doorway slot whose every alternative stays passable, so walks may cross it. */
  readonly doorway?: Uint8Array;
  readonly provenance?: readonly (VoxelProvenance | undefined)[];
  readonly anchors?: Readonly<Record<string, KitAnchor>>;
  readonly ports?: readonly KitPort[];
  /** The piece's road passage through this template's own coordinates; compilation projects it as it projects ports. */
  readonly route?: readonly Vec3[];
  readonly pieces: readonly Piece[];
  readonly vehicles?: readonly TemplateVehicle[];
  readonly spawns: readonly SpawnMarker[];
  readonly groundLoot?: readonly GroundLootMarker[];
  readonly decals?: readonly DecalDef[];
  readonly access?: TemplateAccess;
  /** The support layer of the declared ground floor, relative to the lowest template layer. */
  readonly groundLayer?: number;
}

/** Whether every block and furniture id in a template's palette exists; `compileTemplate` needs that. */
export const templateResolves = (registry: Registry, template: TemplateDef): boolean =>
  Object.values(template.palette).every((entry) =>
    typeof entry === 'string'
      ? registry.blockIds.has(entry)
      : (entry.furniture === undefined || registry.furniture.has(entry.furniture)) &&
        (entry.loot === undefined || registry.loot.has(entry.loot)) &&
        (entry.spawn === undefined || registry.actors.has(entry.spawn)) &&
        (entry.vehicle === undefined || registry.vehicleBlueprints.has(entry.vehicle.blueprint)),
  );

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: palette compilation resolves furniture and spawn encodings in one authored scan.
const compileMarkers = (registry: Registry, template: TemplateDef) => {
  const pieces: Piece[] = [];
  const spawns: SpawnMarker[] = [];
  const groundLoot: GroundLootMarker[] = [];
  for (const [char, entry] of Object.entries(template.palette)) {
    if (typeof entry === 'string') {
      continue;
    }
    if (entry.groundLoot !== undefined) {
      for (const pos of markedCells(template, char)) {
        groundLoot.push({
          pos,
          supply: entry.groundLoot,
          ...(entry.lootUsage === undefined ? {} : { lootUsage: entry.lootUsage }),
          ...(entry.lootTier === undefined ? {} : { lootDepth: { tier: entry.lootTier } }),
        });
      }
      continue;
    }
    if (entry.spawn !== undefined) {
      for (const pos of cellsOf(template.size)) {
        if (charAt(template, ...pos) === char) {
          spawns.push({
            actor: entry.spawn,
            ...(entry.outfitMix === undefined ? {} : { outfitMix: entry.outfitMix }),
            chance: entry.chance ?? 1,
            pos,
            ...(entry.window ? { window: entry.window } : {}),
          });
        }
      }
      continue;
    }
    if (entry.furniture === undefined) {
      continue;
    }
    const def = registry.furniture.get(entry.furniture)!;
    const facing = entry.facing ?? 'n';
    const size = pieceSize(def.size, facing, entry.tip);
    for (const pos of findPieces(template, char, size).anchors ?? []) {
      pieces.push({
        furniture: def.id,
        loot: entry.loot,
        ...(entry.lootUsage === undefined ? {} : { lootUsage: entry.lootUsage }),
        ...(entry.lootTier === undefined ? {} : { lootDepth: { tier: entry.lootTier } }),
        facing,
        ...(entry.tip ? { tip: entry.tip } : {}),
        pos,
        size,
        ...(entry.lock ? { lock: entry.lock } : {}),
        ...(entry.boarding ? { boarding: { ...entry.boarding } } : {}),
        ...(entry.fixed ? { fixed: true as const } : {}),
        ...(entry.spill ? { spill: entry.spill } : {}),
        ...(entry.wear === undefined ? {} : { wear: entry.wear }),
        ...(entry.stored === undefined ? {} : { stored: entry.stored }),
        ...(entry.items ? { items: entry.items } : {}),
      });
    }
  }
  return { pieces, spawns, groundLoot };
};

/** The vehicles a template's marks draw, each in the room its blueprint needs at its facing. */
const compileVehicles = (registry: Registry, template: TemplateDef): TemplateVehicle[] =>
  Object.entries(template.palette).flatMap(([char, entry]) => {
    if (typeof entry === 'string' || !entry.vehicle) {
      return [];
    }
    const { vehicle } = entry;
    const room = parkedRoom(registry, vehicle, TEMPLATE_BLOCK_SIZE);
    return (findPieces(template, char, room.size).anchors ?? []).map((pos) => ({
      ...vehicle,
      pos,
      size: room.size,
      at: pos.map((value, axis) => value + room.at[axis]!) as Vec3,
    }));
  });

const checkDecalDoors = (registry: Registry, template: TemplateDef, pieces: readonly Piece[]): void => {
  for (const decal of template.decals ?? []) {
    if (!decal.door) {
      continue;
    }
    const piece = pieces.find((candidate) => candidate.pos.every((v, axis) => v === decal.door![axis]));
    const door = piece && registry.furniture.get(piece.furniture)?.door;
    if (!door || door.hatch) {
      throw new Error(`${template.id}: decal attachment needs an upright door anchor`);
    }
  }
};

export const templateEnvelope = (
  definition: TemplateDef | MapAssemblyDef,
): Pick<CompiledTemplate, 'size' | 'groundLayer'> => {
  const ground = definition.access?.storeys.find((storey) => storey.id === definition.access?.ground);
  return {
    size: [...definition.size],
    ...(definition.access ? { groundLayer: (ground?.floor ?? 1) - 1 } : {}),
  };
};

/** Each cell's block, and which cells are the ground itself. */
const paintCells = (registry: Registry, template: TemplateDef): { blocks: Uint16Array; ground: Uint8Array } => {
  const [sx, sy, sz] = template.size;
  const blocks = new Uint16Array(sx * sy * sz);
  const ground = new Uint8Array(blocks.length);
  for (const [x, y, z] of cellsOf(template.size)) {
    const entry = template.palette[charAt(template, x, y, z) ?? ''];
    const index = x + sx * (z + sz * y);
    blocks[index] = typeof entry === 'string' ? registry.blockIds.get(entry)! : 0;
    ground[index] = Number(typeof entry === 'object' && entry.ground === true);
  }
  return { blocks, ground };
};

/** Resolves a template's palette against the registry. The validator has already checked it. */
export const compileTemplate = (
  registry: Registry,
  template: TemplateDef,
  source = contentPointer(registry, 'templates', template.id),
): CompiledTemplate => {
  const { pieces, spawns, groundLoot } = compileMarkers(registry, template);
  const vehicles = compileVehicles(registry, template);
  checkDecalDoors(registry, template, pieces);
  const { blocks, ground } = paintCells(registry, template);
  if (template.ownership && (template.access?.stairs.length ?? 0) > 0) {
    throw new Error(`${template.id}: owned pieces must author stair geometry, not use a post-pass flight`);
  }
  for (const stair of template.access?.stairs ?? []) {
    constructFlight(blocks, template.size, stair, registry.blockIds.get(stair.block) ?? 0);
  }
  return {
    id: template.id,
    lootContext: template.lootContext,
    ...(template.condition ? { condition: template.condition } : {}),
    ...templateEnvelope(template),
    blocks,
    ...(ground.includes(1) ? { ground } : {}),
    ...compileOwnership(template, blocks, [...pieces, ...vehicles], source),
    pieces,
    ...(vehicles.length > 0 ? { vehicles } : {}),
    spawns,
    groundLoot,
    ...(template.decals ? { decals: template.decals } : {}),
    ...(template.access ? { access: template.access } : {}),
  };
};

/** A template put in the world. `origin` is the lowest corner of its turned footprint; layer 0 is at origin[1]. */
export interface Placement {
  readonly lootContext?: LootContext;
  readonly template: CompiledTemplate;
  readonly origin: Vec3;
  readonly turn: Turn;
  /** The power grid the placement's powered pieces join with other placements of the same key; unkeyed, its own. */
  readonly grid?: string;
  /** No wiring reaches its powered pieces while they stand as placed; it has no power region either. */
  readonly wired?: false;
}

/** Width along x and depth along z once turned; reads any template or definition shape that carries a size. */
export const footprint = ({
  template,
  turn,
}: {
  readonly template: { readonly size: Vec3 };
  readonly origin?: Vec3;
  readonly turn: Turn;
}): [number, number] => (turn % 2 === 0 ? [template.size[0], template.size[2]] : [template.size[2], template.size[0]]);

/** The world box a placement fills: its lowest corner and the corner past its highest, in blocks. */
export const placementBounds = (placement: Placement): { min: Vec3; max: Vec3 } => {
  const [width, depth] = footprint(placement);
  const { origin } = placement;
  return {
    min: [...origin] as Vec3,
    max: [origin[0] + width, origin[1] + placement.template.size[1], origin[2] + depth],
  };
};

/** Where a template cell's (x, z) lands, relative to the origin. */
export const turned = (size: Vec3, turn: Turn, x: number, z: number): [number, number] => {
  const [sx, , sz] = size;
  switch (turn) {
    case 1:
      return [sz - 1 - z, x];
    case 2:
      return [sx - 1 - x, sz - 1 - z];
    case 3:
      return [z, sx - 1 - x];
    default:
      return [x, z];
  }
};

/** The template cell that lands on (u, v) relative to the origin: the inverse of `turned`. */
export const unturned = (size: Vec3, turn: Turn, u: number, v: number): [number, number] => {
  const [sx, , sz] = size;
  switch (turn) {
    case 1:
      return [v, sz - 1 - u];
    case 2:
      return [sx - 1 - u, sz - 1 - v];
    case 3:
      return [sx - 1 - v, u];
    default:
      return [u, v];
  }
};

/** The authored block at a world cell, including air; undefined outside this placement. */
export const placedBlockAt = (placement: Placement, [x, y, z]: Vec3): number | undefined => {
  const { template, origin, turn } = placement;
  const [u, v] = unturned(template.size, turn, x - origin[0], z - origin[2]);
  const h = y - origin[1];
  const [sx, sy, sz] = template.size;
  if (!(u >= 0 && u < sx && v >= 0 && v < sz && h >= 0 && h < sy)) {
    return undefined;
  }
  const index = u + sx * (v + sz * h);
  return template.ownership?.[index] === 0 || template.ground?.[index] ? undefined : template.blocks[index];
};

/** Writes the part of a placed template that falls inside the chunk. */
export const stampPlacement = (chunk: Chunk, placement: TerrainPlacement): void => {
  const { template, origin, turn } = placement;
  const [sx, sy, sz] = template.size;
  const [w, d] = footprint(placement);
  const base: Vec3 = [chunk.cx * CHUNK, chunk.cy * CHUNK, chunk.cz * CHUNK];
  const lo = [origin[0], origin[1], origin[2]].map((v, i) => Math.max(v - base[i]!, 0));
  const hi = [origin[0] + w, origin[1] + sy, origin[2] + d].map((v, i) => Math.min(v - base[i]!, CHUNK));
  for (let ly = lo[1]!; ly < hi[1]!; ly++) {
    const y = base[1] + ly - origin[1];
    for (let lz = lo[2]!; lz < hi[2]!; lz++) {
      for (let lx = lo[0]!; lx < hi[0]!; lx++) {
        const [x, z] = unturned(template.size, turn, base[0] + lx - origin[0], base[2] + lz - origin[2]);
        const index = x + sx * (z + sz * y);
        if (template.ownership?.[index] !== 0 && !template.ground?.[index]) {
          chunk.set(lx, ly, lz, template.blocks[index]!);
        }
      }
    }
  }
};

export type TemplateSlot = MapAssemblyDef['slots'][number];
export type TemplateAssembly = MapAssemblyDef;

export interface AssemblyContext {
  readonly seed: number;
  readonly siteId: string;
  readonly slotPath?: string;
  readonly ancestors?: readonly string[];
  readonly style?: string;
  readonly pieceCache?: Map<string, CompiledTemplate>;
  /** The aftermath odds in force, already merged so the innermost scope wins per tag. */
  readonly aftermathOdds?: AftermathOdds | undefined;
  /**
   * Told the alternative each slot of the compiled template draws, by slot path, so a review tool can find a seed
   * that draws a chosen one; a nested slot is told only from the alternative its parent slot drew.
   */
  readonly onDraw?: (slotPath: string, drawn: KitRef) => void;
  /** Admission needs every drawable alternative in root coordinates, not only the seeded draw. */
  readonly onVariants?: ((size: Vec3, variants: PlacedPiece[][]) => void) | undefined;
}

export const contentPointer = (registry: Registry, section: string, id: string): string => {
  const origin = registry.contentOrigins.get(`${section}:${id}`);
  return origin ? `${origin.source}:${origin.path}` : `${section}:${id}`;
};

const compilePieceTemplate = (registry: Registry, piece: MapPieceDef, styleId: string): CompiledTemplate => {
  const source = contentPointer(registry, 'mapPieces', piece.id);
  const style = registry.mapStyles.get(styleId);
  if (!style) {
    throw new Error(`${source}: missing style ${styleId}`);
  }
  const palette: TemplateDef['palette'] = {};
  for (const [char, entry] of Object.entries(piece.palette)) {
    if (!('role' in entry)) {
      palette[char] = entry;
      continue;
    }
    const binding = style.bindings[entry.material];
    if (!binding || binding.role !== entry.role || !registry.blockIds.has(binding.block)) {
      throw new Error(
        `${source}.palette[${char}]: ${entry.role} cannot take material ${entry.material} from ${contentPointer(registry, 'mapStyles', style.id)}`,
      );
    }
    palette[char] = binding.block;
  }
  const literal: TemplateDef = {
    id: piece.id,
    lootContext: piece.lootContext,
    size: piece.size,
    layers: piece.layers,
    ...(piece.condition ? { condition: piece.condition } : {}),
    ...(piece.decals ? { decals: piece.decals } : {}),
    palette,
    ownership: piece.ownership,
  };
  if (!templateResolves(registry, literal)) {
    throw new Error(`${source}: unresolved piece palette`);
  }
  return compileTemplate(registry, literal, source);
};

export const compileMapPiece = (
  registry: Registry,
  piece: MapPieceDef,
  context?: AssemblyContext,
): CompiledTemplate => {
  const styleId = context?.style ?? piece.style;
  const key = JSON.stringify([piece.id, styleId]);
  let compiled = context?.pieceCache?.get(key);
  if (!compiled) {
    compiled = compilePieceTemplate(registry, piece, styleId);
    context?.pieceCache?.set(key, compiled);
  }
  const owner = context?.slotPath ?? piece.id;
  return {
    ...compiled,
    anchors: piece.anchors,
    ports: piece.ports,
    ...(piece.route ? { route: piece.route.map((point) => [...point] as Vec3) } : {}),
    provenance: compiled.provenance!.map((entry) => entry && { ...entry, owner, slotPath: owner }),
  };
};

const compileKitRef = (registry: Registry, ref: KitRef, inherited: AssemblyContext): CompiledTemplate => {
  const context = ref.style ? { ...inherited, style: ref.style } : inherited;
  if (ref.style && !registry.mapStyles.has(ref.style)) {
    throw new Error(`seed=${context.seed} slot=${context.slotPath}: unknown style ${ref.style}`);
  }
  if (ref.kind === 'piece') {
    const piece = registry.mapPieces.get(ref.id);
    if (!piece) {
      throw new Error(`seed=${context.seed} slot=${context.slotPath}: missing piece ${ref.id}`);
    }
    return compileMapPiece(registry, piece, context);
  }
  const assembly = registry.mapAssemblies.get(ref.id);
  if (!assembly) {
    throw new Error(`seed=${context.seed} slot=${context.slotPath}: missing assembly ${ref.id}`);
  }
  return compileAssembly(registry, assembly, context);
};

const slotLabel = (context: AssemblyContext, assembly: TemplateAssembly, slot: TemplateSlot): string =>
  `seed=${context.seed} site=${context.siteId} slot=${context.slotPath ?? assembly.id}/${slot.id} turn=${slot.turn}`;

const traversalContract = (registry: Registry, template: CompiledTemplate): string => {
  const occupied = new Set<number>();
  const ladders: string[] = [];
  const layer = template.size[0] * template.size[2];
  for (const piece of template.pieces) {
    const def = registry.furniture.get(piece.furniture)!;
    if (def.climbable) {
      ladders.push(JSON.stringify([piece.pos, piece.size, piece.facing]));
    }
    const blocksBody = def.door ? piece.lock?.locked === true : def.solid !== false;
    if (!blocksBody) {
      continue;
    }
    for (const offset of cellsOf(piece.size)) {
      const at = offset.map((value, axis) => value + piece.pos[axis]!) as Vec3;
      const index = ownershipCell(template.size, at);
      if (template.reserved?.[index] === 1 || template.reserved?.[index + layer] === 1) {
        occupied.add(index);
      }
    }
  }
  return JSON.stringify([
    Object.entries(template.anchors ?? {})
      .sort(([a], [b]) => compareCodeUnits(a, b))
      .map(([id, anchor]) => [id, anchor.kind, anchor.at]),
    [...occupied].sort((a, b) => a - b),
    ladders.sort(compareCodeUnits),
  ]);
};

export const kitSlotChoices = (registry: Registry, slot: TemplateSlot): { ref: KitRef; weight: number }[] => {
  if ((slot.choices === undefined) === (slot.pool === undefined)) {
    throw new Error('needs exactly one of choices or pool');
  }
  if (slot.choices) {
    return slot.choices;
  }
  const pool = registry.mapPools.get(slot.pool!);
  if (!pool) {
    throw new Error(`unknown map pool ${slot.pool}`);
  }
  return pool.choices.map(({ ref, weight, atLeast, atMost }) => {
    if (atLeast !== undefined || atMost !== undefined) {
      throw new Error(`slot pool ${pool.id} cannot carry atLeast or atMost`);
    }
    if (ref.kind === 'template') {
      throw new Error(`slot pool ${pool.id} needs a piece or assembly, not template ${ref.id}`);
    }
    return { ref, weight };
  });
};

const nestedVariants = (
  visit: AssemblyContext['onVariants'],
  assembly: TemplateAssembly,
  slot: TemplateSlot,
  weight: number,
): AssemblyContext['onVariants'] => {
  if (!visit || weight <= 0) {
    return undefined;
  }
  return (size, variants) =>
    visit(
      assembly.size,
      variants.map((pieces) => placedPieces({ template: { size, pieces }, origin: slot.at, turn: slot.turn })),
    );
};

const resolveSlot = (
  registry: Registry,
  assembly: TemplateAssembly,
  slot: TemplateSlot,
  context: AssemblyContext,
): Placement => {
  const label = `${slotLabel(context, assembly, slot)} source=${contentPointer(registry, 'mapAssemblies', assembly.id)}.slots[${assembly.slots.indexOf(slot)}]`;
  let resolved: ReturnType<typeof kitSlotChoices>;
  try {
    resolved = kitSlotChoices(registry, slot);
  } catch (error) {
    throw new Error(`${label}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  const refKey = (ref: KitRef) => `${ref.kind}:${ref.id}${ref.style ? `@${ref.style}` : ''}`;
  const choices = [...resolved].sort((a, b) => {
    const left = refKey(a.ref);
    const right = refKey(b.ref);
    return compareCodeUnits(left, right);
  });
  if (choices.length === 0 || new Set(choices.map((choice) => refKey(choice.ref))).size !== choices.length) {
    throw new Error(`${label}: choices must be nonempty and unique`);
  }
  const candidates = choices.map((choice) => {
    if (!(Number.isFinite(choice.weight) && choice.weight > 0)) {
      throw new Error(`${label} variant=${refKey(choice.ref)}: weight must be finite and positive`);
    }
    const weight = aftermathWeight(registry, choice, context.aftermathOdds);
    let template: CompiledTemplate;
    // Every alternative compiles, so its nested draws wait until the pick says which alternative is shown.
    const nestedDraws: [string, KitRef][] = [];
    try {
      template = compileKitRef(registry, choice.ref, {
        ...context,
        slotPath: `${context.slotPath ?? assembly.id}/${slot.id}`,
        ...(context.onDraw ? { onDraw: (path: string, ref: KitRef) => nestedDraws.push([path, ref]) } : {}),
        onVariants: nestedVariants(context.onVariants, assembly, slot, weight),
      });
    } catch (error) {
      throw new Error(
        `${label} variant=${refKey(choice.ref)}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    const placement = { template, origin: slot.at, turn: slot.turn };
    const [width, depth] = footprint(placement);
    if (width !== slot.size[0] || template.size[1] !== slot.size[1] || depth !== slot.size[2]) {
      throw new Error(`${label} variant=${template.id}: piece must equal its delegated slot`);
    }
    return {
      weight,
      ref: choice.ref,
      placement,
      nestedDraws,
    };
  });
  const reference = candidates[0]!.placement.template;
  const portContract = (template: CompiledTemplate) =>
    JSON.stringify([[...(template.ports ?? [])].sort((a, b) => compareCodeUnits(a.id, b.id)), template.route ?? null]);
  for (const { placement } of candidates) {
    if (
      placement.template.ownership!.some(
        (claim, index) =>
          (claim !== 0) !== (reference.ownership![index] !== 0) ||
          placement.template.reserved![index] !== reference.reserved![index],
      ) ||
      placement.template.blocks.some(
        (block, index) =>
          Boolean(registry.blocks[block]?.solid) !== Boolean(registry.blocks[reference.blocks[index]!]?.solid),
      ) ||
      portContract(placement.template) !== portContract(reference) ||
      traversalContract(registry, placement.template) !== traversalContract(registry, reference)
    ) {
      throw new Error(
        `${label} variant=${placement.template.id}: alternatives need the same ownership domain and reserved voids, with equal solid support and ports, route, anchors, reserved-body furniture collision and ladder geometry`,
      );
    }
  }
  // A zeroed alternative still compiles above, so its contract holds for any odds a scenario or mod sets.
  const drawn = pickWeighted(
    candidates,
    Rng.stream(context.seed, JSON.stringify([context.siteId, context.slotPath ?? assembly.id, slot.id])),
  );
  if (!drawn) {
    throw new Error(`${label}: aftermath odds leave no alternative`);
  }
  if (context.onVariants && candidates.length > 1) {
    context.onVariants(
      assembly.size,
      candidates.filter(({ weight }) => weight > 0).map(({ placement }) => placedPieces(placement)),
    );
  }
  context.onDraw?.(`${context.slotPath ?? assembly.id}/${slot.id}`, drawn.ref);
  for (const [path, ref] of drawn.nestedDraws) {
    context.onDraw?.(path, ref);
  }
  return drawn.placement;
};

export const placedPort = (placement: Placement, port: KitPort): KitPort => {
  const low = placedPoint(placement, port.clearance.min);
  const high = placedPoint(
    placement,
    port.clearance.min.map((value, axis) => value + port.clearance.size[axis]!) as Vec3,
  );
  return {
    ...port,
    at: placedPoint(placement, port.at),
    standing: placedPoint(placement, port.standing),
    facing: port.facing === 'up' || port.facing === 'down' ? port.facing : turnFacing(port.facing, placement.turn),
    clearance: {
      min: low.map((value, axis) => Math.min(value, high[axis]!)) as Vec3,
      size: low.map((value, axis) => Math.abs(value - high[axis]!)) as Vec3,
    },
  };
};

const OPPOSITE_PORT: Record<KitPort['facing'], KitPort['facing']> = {
  n: 's',
  e: 'w',
  s: 'n',
  w: 'e',
  up: 'down',
  down: 'up',
};

/** Whether two ports mate exactly: same socket type and traversal, opposite facings, one point and one aperture. */
export const portsMate = (a: KitPort, b: KitPort): boolean =>
  a.type === b.type &&
  a.traversal === b.traversal &&
  a.facing === OPPOSITE_PORT[b.facing] &&
  a.at.every((value, axis) => value === b.at[axis]) &&
  a.aperture.every((value, axis) => value === b.aperture[axis]);
const validateJoins = (
  assembly: TemplateAssembly,
  resolved: readonly { slot: TemplateSlot; placement: Placement }[],
  source: string,
): KitPort[] => {
  if (new Set(assembly.joins.map((join) => join.id)).size !== assembly.joins.length) {
    throw new Error(`${source}: duplicate join id`);
  }
  const endpoint = (slotId: string, portId: string): KitPort => {
    const placement = resolved.find(({ slot }) => slot.id === slotId)?.placement;
    const port = placement?.template.ports?.find((item) => item.id === portId);
    if (!(placement && port)) {
      throw new Error(`${source}: missing port ${slotId}.${portId}`);
    }
    return placedPort(placement, port);
  };
  const mate = (a: KitPort, b: KitPort): void => {
    if (!portsMate(a, b)) {
      throw new Error(`${source}: incompatible ports ${a.id} and ${b.id}`);
    }
  };
  const connected = new Set<string>();
  for (const join of assembly.joins) {
    for (const end of [join.a, join.b]) {
      const key = `${end.slot}.${end.port}`;
      if (connected.has(key) || !assembly.slots.some((slot) => slot.id === end.slot)) {
        throw new Error(`${source}: port ${key} is missing or joined more than once`);
      }
      connected.add(key);
    }
    mate(endpoint(join.a.slot, join.a.port), endpoint(`seam_${join.id}`, join.seam.a));
    mate(endpoint(join.b.slot, join.b.port), endpoint(`seam_${join.id}`, join.seam.b));
    connected.add(`seam_${join.id}.${join.seam.a}`);
    connected.add(`seam_${join.id}.${join.seam.b}`);
  }
  const exported = assembly.ports.map((port) => {
    const key = `${port.slot}.${port.port}`;
    if (connected.has(key) || !assembly.slots.some((slot) => slot.id === port.slot)) {
      throw new Error(`${source}: port ${key} cannot be both joined and exported`);
    }
    connected.add(key);
    return { ...endpoint(port.slot, port.port), id: port.id };
  });
  for (const { slot, placement } of resolved) {
    for (const port of placement.template.ports ?? []) {
      if (!connected.has(`${slot.id}.${port.id}`)) {
        throw new Error(`${source}: unmatched port ${slot.id}.${port.id}`);
      }
    }
  }
  return exported;
};

const validateSlots = (assembly: TemplateAssembly): void => {
  const ids = new Set<string>();
  for (const slot of assembly.slots) {
    if (ids.has(slot.id)) {
      throw new Error(`${assembly.id}: duplicate slot ${slot.id}`);
    }
    ids.add(slot.id);
    if (
      slot.at.some(
        (value, axis) => !Number.isInteger(value) || value < 0 || value + slot.size[axis]! > assembly.size[axis]!,
      ) ||
      slot.size.some((value) => !Number.isInteger(value) || value <= 0)
    ) {
      throw new Error(`${assembly.id}/${slot.id}: delegated slot lies outside assembly`);
    }
  }
  if (assembly.size.some((value) => !Number.isInteger(value) || value <= 0)) {
    throw new Error(`${assembly.id}: dimensions must be positive integers`);
  }
};

const sameMouth = (a: Vec3, b: Vec3): boolean => a.every((value, axis) => value === b[axis]);

/** Slot routes chain through shared mouth points into one connected passage: each remaining part attaches at
 * either end of the chain, reversed when authored the other way round, and a part that touches no end of the
 * chain leaves the assembly's road broken, so compilation refuses it. */
export const joinSlotRoutes = (parts: readonly (readonly Vec3[])[], source: string): readonly Vec3[] => {
  const [firstPart, ...pending] = parts;
  if (!firstPart) {
    return [];
  }
  const chain = [...firstPart];
  while (pending.length > 0) {
    const end = chain.at(-1)!;
    const start = chain[0]!;
    const at = pending.findIndex(
      (part) =>
        sameMouth(part[0]!, end) ||
        sameMouth(part.at(-1)!, end) ||
        sameMouth(part[0]!, start) ||
        sameMouth(part.at(-1)!, start),
    );
    if (at < 0) {
      throw new Error(`${source}: slot routes must join into one passage through shared mouth points`);
    }
    const [attached] = pending.splice(at, 1);
    if (sameMouth(attached![0]!, end)) {
      chain.push(...attached!.slice(1));
    } else if (sameMouth(attached!.at(-1)!, end)) {
      chain.push(...attached!.slice(0, -1).reverse());
    } else if (sameMouth(attached!.at(-1)!, start)) {
      // The part ends at the chain start, so its outer mouth leads the passage in authored order.
      chain.unshift(...attached!.slice(0, -1));
    } else {
      // The part starts at the chain start, so its reversed tail leads the passage.
      chain.unshift(...attached!.slice(1).reverse());
    }
  }
  return chain;
};

export const compileAssembly = (
  registry: Registry,
  assembly: TemplateAssembly,
  context: AssemblyContext,
): CompiledTemplate => {
  if ((assembly.access?.stairs.length ?? 0) > 0) {
    throw new Error(`${assembly.id}: owned pieces must author stair geometry, not use a post-pass flight`);
  }
  const source = contentPointer(registry, 'mapAssemblies', assembly.id);
  if (context.ancestors?.includes(assembly.id)) {
    throw new Error(`${source}: nesting cycle ${[...context.ancestors, assembly.id].join(' -> ')}`);
  }
  // Keep reusable leaf buffers within one immutable compilation, never across registry edits.
  const childContext = {
    ...context,
    pieceCache: context.pieceCache ?? new Map<string, CompiledTemplate>(),
    ancestors: [...(context.ancestors ?? []), assembly.id],
    aftermathOdds: innerAftermathOdds(context.aftermathOdds, assembly.aftermathOdds),
  };
  const seams: TemplateSlot[] = assembly.joins.map((join) => {
    const piece = registry.mapPieces.get(join.seam.piece);
    if (!piece) {
      throw new Error(`${source}.joins[${join.id}]: missing seam piece ${join.seam.piece}`);
    }
    const size: Vec3 = join.seam.turn % 2 === 0 ? [...piece.size] : [piece.size[2], piece.size[1], piece.size[0]];
    return {
      id: `seam_${join.id}`,
      at: join.seam.at,
      size,
      turn: join.seam.turn,
      choices: [{ ref: { kind: 'piece', id: piece.id }, weight: 1 }],
    };
  });
  const slots = [...assembly.slots, ...seams];
  try {
    validateSlots({ ...assembly, slots });
  } catch (error) {
    throw new Error(
      `seed=${context.seed} slot=${context.slotPath ?? assembly.id} source=${source}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  // An assembly that declares a tier range hands it to its pieces, and the innermost range wins, so a storey's range
  // outlasts the building around it. Any other assembly leaves its pieces to the placement's own context.
  const depth = assembly.lootContext.lowerTiers === true ? lootDepthOf(assembly.lootContext) : undefined;
  const handDown = <T extends { lootDepth?: LootDepth }>(item: T): T =>
    depth === undefined || item.lootDepth !== undefined ? item : { ...item, lootDepth: depth };
  // Resolving every slot first prevents chunk demand from owning selection.
  const resolved = slots.map((slot) => ({ slot, placement: resolveSlot(registry, assembly, slot, childContext) }));
  const ports = validateJoins(
    assembly,
    resolved,
    `seed=${context.seed} slot=${context.slotPath ?? assembly.id} source=${source}`,
  );
  // A placed slot's road passage projects into assembly coordinates beside its ports. Slot routes join into one
  // passage through shared mouth points, each attached in whichever orientation fits the chain, so the assembly's
  // route stays connected mouth to mouth whatever order the slots declare.
  const route = joinSlotRoutes(
    resolved.flatMap(({ placement }) =>
      placement.template.route ? [placement.template.route.map((point) => placedPoint(placement, point))] : [],
    ),
    `seed=${context.seed} slot=${context.slotPath ?? assembly.id} source=${source}`,
  );
  return {
    id: assembly.id,
    lootContext: assembly.lootContext,
    anchors: assembly.anchors,
    ports,
    ...(route.length > 0 ? { route } : {}),
    ...templateEnvelope(assembly),
    ...composeAssemblyVoxels(assembly, resolved, context),
    pieces: resolved.flatMap(({ placement }) => placedPieces(placement).map(handDown)),
    vehicles: resolved.flatMap(({ placement }) => turnedVehicles(placement)),
    spawns: resolved.flatMap(({ placement }) => placedSpawns(placement)),
    groundLoot: resolved.flatMap(({ placement }) => placedGroundLoot(placement).map(handDown)),
    decals: resolved.flatMap(({ placement }) => placedDecals(placement)),
    ...(assembly.access ? { access: assembly.access } : {}),
  };
};

const emptyVoxels = (size: Vec3) => {
  const volume = size[0] * size[1] * size[2];
  return {
    size,
    blocks: new Uint16Array(volume),
    ownership: new Uint8Array(volume),
    reserved: new Uint8Array(volume),
    doorway: new Uint8Array(volume),
    provenance: new Array<VoxelProvenance | undefined>(volume),
  };
};

const composeAssemblyVoxels = (
  assembly: TemplateAssembly,
  resolved: readonly { slot: TemplateSlot; placement: Placement }[],
  context: AssemblyContext,
) => {
  const voxels = emptyVoxels(assembly.size);
  for (const { slot, placement } of resolved) {
    const collide = (to: number, at: Vec3, inherited: VoxelProvenance): never => {
      const { reserved, provenance } = voxels;
      throw new Error(
        `${slotLabel(context, assembly, slot)} variant=${placement.template.id} source=${inherited.source}: ` +
          `${reserved[to] ? 'reserved circulation collision' : 'ownership collision'} at ${at.join(',')} between ${provenance[to]!.owner} (${provenance[to]!.source}) and ${inherited.owner}`,
      );
    };
    composePlacement(slot, placement, voxels, collide);
  }
  if (assembly.condition) {
    for (const [index, entry] of voxels.provenance.entries()) {
      if (entry && !entry.condition) {
        voxels.provenance[index] = { ...entry, condition: assembly.condition };
      }
    }
  }
  // A doorway slot stays passable in every draw, even one whose leaf is gone, so the walks that may cross it are
  // recorded where the walk runs: on the compiled assembly itself.
  for (const { slot } of resolved) {
    if (!slot.doorway) {
      continue;
    }
    markDoorway(voxels, slot);
  }
  const { size: _size, ...composed } = voxels;
  return composed;
};

/** Marks one doorway slot's whole cell box as a walk may cross it. */
const markDoorway = (
  voxels: ReturnType<typeof emptyVoxels>,
  slot: { readonly at: Vec3; readonly size: Vec3 },
): void => {
  const [x0, y0, z0] = slot.at;
  const [w, h, d] = slot.size;
  for (let y = y0; y < y0 + h; y++) {
    for (let z = z0; z < z0 + d; z++) {
      for (let x = x0; x < x0 + w; x++) {
        voxels.doorway[ownershipCell(voxels.size, [x, y, z])] = 1;
      }
    }
  }
};

// Hot at content build: plain index arithmetic, no per-cell tuples.
const composePlacement = (
  slot: TemplateSlot,
  { template, origin, turn }: Placement,
  { size, blocks, ownership, reserved, doorway, provenance }: ReturnType<typeof emptyVoxels>,
  collide: (to: number, at: Vec3, inherited: VoxelProvenance) => never,
) => {
  const [sx, sy, sz] = template.size;
  for (let y = 0; y < sy; y++) {
    for (let z = 0; z < sz; z++) {
      for (let x = 0; x < sx; x++) {
        const from = x + sx * (z + sz * y);
        if (template.ownership![from] === 0) {
          continue;
        }
        const [u, v] = turned(template.size, turn, x, z);
        const at: Vec3 = [origin[0] + u, origin[1] + y, origin[2] + v];
        const to = ownershipCell(size, at);
        const inherited = template.provenance![from]!;
        if (ownership[to] !== 0) {
          collide(to, at, inherited);
        }
        blocks[to] = template.blocks[from]!;
        ownership[to] = template.ownership![from]!;
        reserved[to] = template.reserved![from]!;
        doorway[to] = Math.max(doorway[to]!, template.doorway?.[from] ?? 0);
        provenance[to] = { ...inherited, turn: ((inherited.turn + slot.turn) % 4) as Turn };
      }
    }
  }
};

/** A placed piece in world coordinates. */
export interface PlacedPiece {
  lootUsage?: LootContext['usage'];
  lootDepth?: LootDepth;
  lock?: DoorLockDef;
  /** Its side is the door's own face, so it turns with the door's facing. */
  boarding?: PieceBoarding;
  fixed?: true;
  items?: readonly FixedLootItemDef[];
  wear?: number;
  stored?: number;
  spill?: SpillDef;
  furniture: string;
  loot?: string | undefined;
  facing: Facing;
  tip?: Tip;
  /** Its lowest corner, in blocks. */
  pos: Vec3;
  /** Cells along world x, y and z. */
  size: Vec3;
}

/** A door piece's authored lock and boards, which keep their own faces however the template turns. */
const doorFittings = (piece: Piece): Pick<PlacedPiece, 'lock' | 'boarding'> => ({
  ...(piece.lock ? { lock: piece.lock } : {}),
  ...(piece.boarding ? { boarding: piece.boarding } : {}),
});

/** What a piece is authored to start with beyond its stock: a worn share and a battery's stored energy. */
const startingState = ({ wear, stored }: Piece): Pick<PlacedPiece, 'wear' | 'stored'> => ({
  ...(wear === undefined ? {} : { wear }),
  ...(stored === undefined ? {} : { stored }),
});

/** Every piece of furniture of a placed template, in world coordinates. */
export const placedPieces = ({
  template,
  origin,
  turn,
}: {
  readonly template: Pick<CompiledTemplate, 'size' | 'pieces'>;
  readonly origin: Vec3;
  readonly turn: Turn;
}): PlacedPiece[] =>
  template.pieces.map((piece) => {
    const [ax, az] = turned(template.size, turn, piece.pos[0], piece.pos[2]);
    const [bx, bz] = turned(template.size, turn, piece.pos[0] + piece.size[0] - 1, piece.pos[2] + piece.size[2] - 1);
    return {
      furniture: piece.furniture,
      ...doorFittings(piece),
      ...(piece.fixed ? { fixed: true as const } : {}),
      ...(piece.items ? { items: piece.items } : {}),
      ...(piece.spill ? { spill: piece.spill } : {}),
      ...startingState(piece),
      loot: piece.loot,
      ...(piece.lootUsage === undefined ? {} : { lootUsage: piece.lootUsage }),
      ...(piece.lootDepth === undefined ? {} : { lootDepth: piece.lootDepth }),
      facing: turnFacing(piece.facing, turn),
      ...(piece.tip ? { tip: piece.tip } : {}),
      pos: [origin[0] + Math.min(ax, bx), origin[1] + piece.pos[1], origin[2] + Math.min(az, bz)],
      size: [Math.abs(bx - ax) + 1, piece.size[1], Math.abs(bz - az) + 1],
    };
  });

/** A placed template's vehicles in world cells, their rooms turned and their facings with them. */
export const turnedVehicles = ({
  template,
  origin,
  turn,
}: {
  readonly template: Pick<CompiledTemplate, 'size' | 'vehicles'>;
  readonly origin: Vec3;
  readonly turn: Turn;
}): TemplateVehicle[] =>
  (template.vehicles ?? []).map((vehicle) => {
    const { pos, size, at } = vehicle;
    const [ax, az] = turned(template.size, turn, pos[0], pos[2]);
    const [bx, bz] = turned(template.size, turn, pos[0] + size[0] - 1, pos[2] + size[2] - 1);
    return {
      ...vehicle,
      facing: turnedFacing(vehicle.facing, turn),
      pos: [origin[0] + Math.min(ax, bx), origin[1] + pos[1], origin[2] + Math.min(az, bz)],
      size: [Math.abs(bx - ax) + 1, size[1], Math.abs(bz - az) + 1],
      at: placedPoint({ template, origin, turn }, at),
    };
  });

/**
 * The vehicles a placed template parks. Each one's key is the world cell of its room, so the same world gives the same
 * vehicle and no author writes one.
 */
export const placedVehicles = (placement: Placement): LayoutVehicle[] =>
  turnedVehicles(placement).map(({ pos, size: _room, at, ...vehicle }) => ({
    ...vehicle,
    placementKey: `${PLAN_KEY_PREFIX}${pos.join(',')}`,
    position: at.map((cells) => cells * TEMPLATE_BLOCK_SIZE) as Vec3,
  }));

/** Where a template cell lands once the template is placed. */
export const placedCell = (
  { size, origin, turn }: { readonly size: Vec3; readonly origin: Vec3; readonly turn: Turn },
  [x, y, z]: Vec3,
): Vec3 => {
  const [u, v] = turned(size, turn, x, z);
  return [origin[0] + u, origin[1] + y, origin[2] + v];
};

/** Point rotation uses the footprint edges, not the cell-index correction used by turned(). */
export const placedPoint = (
  {
    template,
    origin,
    turn,
  }: { readonly template: Pick<CompiledTemplate, 'size'>; readonly origin: Vec3; readonly turn: Turn },
  [x, y, z]: Vec3,
): Vec3 => {
  const [u, v] = turned(template.size, turn, x - 0.5, z - 0.5);
  return [origin[0] + u + 0.5, origin[1] + y, origin[2] + v + 0.5];
};

export const placedDecals = (placement: Placement): DecalDef[] =>
  (placement.template.decals ?? []).map((decal) => ({
    ...decal,
    at: placedPoint(placement, decal.at),
    ...(decal.door
      ? {
          door: placedPieces(placement)[
            placement.template.pieces.findIndex((piece) => piece.pos.every((v, axis) => v === decal.door![axis]))
          ]!.pos,
        }
      : {}),
    normal: decal.normal === 'up' || decal.normal === 'down' ? decal.normal : turnFacing(decal.normal, placement.turn),
    rotation:
      decal.rotation +
      ((Number(decal.normal === 'down') - Number(decal.normal === 'up')) * placement.turn * Math.PI) / 2,
  }));

export const placedGroundLoot = ({ template, origin, turn }: Placement): GroundLootMarker[] =>
  (template.groundLoot ?? []).map((point) => {
    const [x, z] = turned(template.size, turn, point.pos[0], point.pos[2]);
    return { ...point, pos: [origin[0] + x, origin[1] + point.pos[1], origin[2] + z] };
  });

export const placedSpawns = ({ template, origin, turn }: Placement): SpawnMarker[] =>
  template.spawns.map((spawn) => {
    const [x, z] = turned(template.size, turn, spawn.pos[0], spawn.pos[2]);
    return { ...spawn, pos: [origin[0] + x, origin[1] + spawn.pos[1], origin[2] + z] };
  });

/**
 * A template with its storeys repeated: layer 0 once, then every layer above it
 * (the top one, the roof, becomes the next storey's floor) `storeys` times. For the
 * stress-test city: there are no stairs between the storeys.
 */
export const stackTemplate = (template: CompiledTemplate, storeys: number): CompiledTemplate => {
  if (storeys <= 1) {
    return template;
  }
  if (template.access || template.ownership) {
    throw new Error('Explicit storeys and owned pieces cannot be stress-test stacked');
  }
  const [sx, sy, sz] = template.size;
  const layer = sx * sz;
  const perStorey = sy - 1;
  const height = 1 + perStorey * storeys;
  const blocks = new Uint16Array(sx * height * sz);
  blocks.set(template.blocks.subarray(0, layer), 0);
  const pieces: Piece[] = [];
  const vehicles: TemplateVehicle[] = [];
  const spawns: SpawnMarker[] = [];
  const groundLoot: GroundLootMarker[] = [];
  const raised = ([x, y, z]: Vec3, k: number): Vec3 => [x, y + k * perStorey, z];
  for (let k = 0; k < storeys; k++) {
    blocks.set(template.blocks.subarray(layer), layer * (1 + k * perStorey));
    pieces.push(...template.pieces.map((p) => ({ ...p, pos: [p.pos[0], p.pos[1] + k * perStorey, p.pos[2]] as Vec3 })));
    vehicles.push(...(template.vehicles ?? []).map((v) => ({ ...v, pos: raised(v.pos, k), at: raised(v.at, k) })));
    groundLoot.push(
      ...(template.groundLoot ?? []).map((point) => ({
        ...point,
        pos: [point.pos[0], point.pos[1] + k * perStorey, point.pos[2]] as Vec3,
      })),
    );
    spawns.push(
      ...template.spawns.map((spawn) => ({
        ...spawn,
        pos: [spawn.pos[0], spawn.pos[1] + k * perStorey, spawn.pos[2]] as Vec3,
      })),
    );
  }
  return {
    decals: Array.from({ length: storeys }, (_, k) =>
      (template.decals ?? []).map((decal) => ({
        ...decal,
        at: [decal.at[0], decal.at[1] + k * perStorey, decal.at[2]] as Vec3,
        ...(decal.door ? { door: [decal.door[0], decal.door[1] + k * perStorey, decal.door[2]] as Vec3 } : {}),
      })),
    ).flat(),
    id: `${template.id}×${storeys}`,
    lootContext: template.lootContext,
    ...(template.condition ? { condition: template.condition } : {}),
    size: [sx, height, sz],
    blocks,
    pieces,
    vehicles,
    spawns,
    groundLoot,
  };
};
