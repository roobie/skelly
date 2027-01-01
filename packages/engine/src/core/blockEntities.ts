// Block entities (`packages/deadvox/DESIGN.md`, "Block entities"): furniture with state, such as a
// cupboard's contents or whether a door is open. Each is anchored at its lowest
// corner and spans a box of cells; every cell points back at it, so collision and
// ray casts find it from any of them. Worldgen claims a piece by the corner it
// spawned at, its origin, which stays claimed wherever the piece is carried.

import { type Blow, strengthPast } from './blow.ts';
import { claimed } from './capabilities.ts';
import { ChangeJournal } from './changeJournal.ts';
import { ChunkOccupancy } from './chunkOccupancy.ts';
import { boxColumns, ColumnIndex, envelopeColumns } from './columnIndex.ts';
import { chargerCells } from './consumable.ts';
import type { FurnitureDef, Registry } from './content.ts';
import { CHUNK, type Vec3 } from './coords.ts';
import { coreMessage, coreRefusal, type Refusal } from './coreText.ts';
import { type DestructibleHit, resolveDestructibleHit } from './destructibleHit.ts';
import { EventQueue } from './events.ts';
import type { FallRecord } from './fall.ts';
import { burnGameMilliseconds, type FireState, takesAsFuel } from './heat.ts';
import {
  baselinePart,
  type HousingOverride,
  type HousingSlotView,
  housingBlueprint,
  housingOverridesIssue,
  slotAccepts,
} from './housing.ts';
import {
  damageAtCondition,
  type Item,
  type ItemFactory,
  type ItemState,
  isEmpty,
  type Placed,
  type PlacedState,
  restoreItem,
  restorePlaced,
  snapshotItem,
  snapshotPlaced,
  weightOf,
} from './items.ts';
import { type Pose, rotatedSize, rotationOf, type Tip } from './orientation.ts';
import { type Body, bodyOverlapsBlock } from './physics.ts';
import { socketPoints, type WorldBox } from './powerInstruments.ts';
import { chargedRecipe } from './processRules.ts';
import type { BoardingDef, DoorLockDef, InventoryTuningDef, PartBlueprintDef } from './schema.ts';
import { type ShapeBox, shapeBlocks } from './shapeSolid.ts';
import { freezeSnapshot } from './snapshotData.ts';
import { cellsOf, type Facing } from './templates.ts';
import type { TurretState } from './turret.ts';
import { type WindowOperation, type WindowState, windowParts } from './windowParts.ts';
import { type DoorSide, placementCells } from './worldDestination.ts';

interface ChargingState {
  batteryUid: number;
  atGameMilliseconds: number;
}

/** One socket of a powered piece. */
export interface CableEnd {
  readonly piece: number;
  readonly socket: number;
}

/** A cable plugged in at both ends: its host's socket and the socket of the piece its other end is in. */
export interface LinkedCable<Node> {
  readonly item: Node;
  /** The socket of the piece that holds the record. */
  readonly socket: number;
  readonly to: CableEnd;
}

/**
 * A cable that came out of both sockets and waits for floor to lie on (`packages/deadvox/docs/electricity.md`,
 * "Cable"). Its socket only places it on the piece; it claims none and links nothing.
 */
export interface PendingCoil<Node> {
  readonly item: Node;
  readonly socket: number;
  readonly to?: undefined;
}

export type LaidCable<Node> = LinkedCable<Node> | PendingCoil<Node>;

/** One end of a cable plugged in while the coil stays in the controlled character's hand. */
export interface CableLead {
  readonly socket: number;
  readonly itemUid: number;
}

/**
 * A fired processor's batch: its charge stays owned here, out of reach, until it finishes. It holds either the instant
 * it finishes, or, on a piece that runs on its own firebox, how long that fire must still burn under it.
 */
export type ProcessState<Node> = {
  readonly recipe: string;
  readonly inputs: Node[];
} & (
  | { readonly doneAtGameMilliseconds: number; readonly leftGameMilliseconds?: undefined }
  /** As of the fire's `atGameMilliseconds`. Once the fire has burned that long, the instant takes its place. */
  | { readonly leftGameMilliseconds: number; readonly doneAtGameMilliseconds?: undefined }
);

export interface BlockEntity {
  readonly uid: number;
  /** Furniture id. */
  readonly type: string;
  /** Lowest corner where worldgen spawned it, in blocks. */
  readonly origin: Vec3;
  /** Lowest corner, in blocks; while carried, where it was lifted from. */
  pos: Vec3;
  /** Cells along x, y and z. */
  size: Vec3;
  facing: Facing;
  /** The face it lies on; on its bottom when absent. */
  tip?: Tip | undefined;
  /** Held in the player's hands, so it covers no cells. */
  carried: boolean;
  /** Carrying constrained to the height where it was picked up. */
  floorLocked?: true | undefined;
  /** Fastened where it stands, so it can't be moved. */
  readonly fixed?: true;
  /** One grid per pocket of the furniture's container. */
  pockets?: Placed[][];
  /** The world job on this piece, running or paused, which reserves it (`BlockEntities.useRefusal`). */
  work?: Item | undefined;
  /**
   * The housing slots an event changed, in blueprint order; every other slot is its baseline. Only `BlockEntities`
   * writes them; readers use `BlockEntities.housingView`.
   */
  housing?: readonly HousingOverride<Item>[] | undefined;
  charging?: ChargingState | undefined;
  /** Only `src/core/heat.ts` writes it. */
  fire?: FireState | undefined;
  /** Present while fired. Written by `src/core/processors.ts`, and by `src/core/heat.ts` as its fire burns under it. */
  process?: ProcessState<Item> | undefined;
  /** A turret's head while it is not at rest. */
  turret?: TurretState | undefined;
  /** The cables whose first plug is in this piece. Only `BlockEntities` writes them. */
  cables?: readonly LaidCable<Item>[] | undefined;
  /** The controlled character's lead plugged into this piece. Only `BlockEntities` writes it. */
  lead?: CableLead | undefined;
  /** The uid of the remote a switch box answers. Only `BlockEntities` writes it. */
  pairedRemote?: number | undefined;
  /** A container's contents show once it's been searched. */
  searched: boolean;
  window?: WindowState | undefined;
  /** Doors only. */
  open: boolean;
  lock?: DoorLockDef | undefined;
  bar?: DoorBar | undefined;
  boarding?: Boarding | undefined;
  /** Strength of the blows the piece has taken toward its breach durability; absent while intact. */
  damage?: number | undefined;
  /** A door beaten in: it stands open with no lock and can't be shut again. */
  broken?: true;
}

/** A bar across a door: the side it lies on, which alone opens the door and lifts the bar, and the item it is. */
interface DoorBar {
  side: DoorSide;
  item: string;
}

/**
 * A `boardings` cover on one face of a door leaf or window frame: its side determines the look, while a protective
 * cover refuses opening from either face. `open` is set only on an open curtain.
 */
interface Boarding {
  side: DoorSide;
  type: string;
  open?: true;
}

/** What worldgen asks for: a piece of furniture at a place. */
/** What a housing view reads: a standing piece, or a placement whose piece has not arrived. */
export type HousingAssembly = Pick<BlockEntity, 'type' | 'origin' | 'housing'>;

export interface BlockEntityState {
  uid: number;
  type: string;
  origin: Vec3;
  pos: Vec3;
  size: Vec3;
  facing: Facing;
  tip?: Tip;
  carried?: true;
  floorLocked?: true;
  fixed?: true;
  searched: boolean;
  open: boolean;
  window?: WindowState;
  lock?: DoorLockDef;
  bar?: DoorBar;
  boarding?: Boarding;
  damage?: number;
  broken?: true;
  pockets?: PlacedState[][];
  work?: ItemState;
  housing?: HousingOverride<ItemState>[];
  charging?: ChargingState;
  fire?: FireState;
  process?: ProcessState<ItemState>;
  turret?: TurretState;
  cables?: LaidCable<ItemState>[];
  lead?: CableLead;
  pairedRemote?: number;
}

/** A cable transition the picture and the sound follow. */
export interface CableEvent {
  readonly kind: 'plug' | 'unplug' | 'snap' | 'relay' | 'paired';
  /** The piece it happened at. */
  readonly entityUid: number;
  /** The cable or remote. */
  readonly itemUid: number;
  readonly itemType: string;
  /** Where to hear it, in blocks. */
  readonly pos: Vec3;
}

/** What is plugged into one socket. */
export type CablePlug =
  | { readonly kind: 'lead'; readonly itemUid: number }
  | {
      readonly kind: 'laid';
      readonly host: BlockEntity;
      readonly cable: LinkedCable<Item>;
      /** Which end of the record the socket holds. */
      readonly end: 'host' | 'far';
    };

/**
 * The cables and lead that leave with departing pieces (`BlockEntities.planRelease`), by uid, so a plan made on a
 * projection applies to the live owner.
 */
export interface EndpointRelease {
  readonly drops: readonly { readonly owner: number; readonly host: number; readonly item: Item }[];
  readonly leadPiece?: number;
}

export type DoorOperation = 'open' | 'close' | 'lock' | 'unlock' | 'bar' | 'unbar';

/**
 * What one blow did: nothing below the piece's minimum strength, else damage that may break a door leaf or ruin any
 * other piece, which its caller then destroys (`src/core/furnitureMove.ts`, `ruinFurniture`).
 */
export type BashOutcome = 'resisted' | 'damaged' | 'broken' | 'ruined';

export interface BlockEntitiesState {
  nextUid: number;
  /** The world seed untouched housing slots derive from, so every copy computes the same baselines. */
  seed?: number;
  entities: BlockEntityState[];
}

export interface EntitySpec {
  /** Generated placement input only; the window and frame remain the sole live damage owners. */
  initialCondition?: { readonly value: number; readonly paneThreshold: number };
  lock?: DoorLockDef;
  /** Boards an authored door starts with, as if a player had nailed them on that side. */
  boarding?: Boarding;
  fixed?: true;
  type: string;
  pos: Vec3;
  size: Vec3;
  facing: Facing;
  tip?: Tip;
}

const initialFrameDamage = (spec: EntitySpec, def: FurnitureDef): number | undefined => {
  const initial = spec.initialCondition;
  if (!initial) {
    return;
  }
  if (
    !(
      def.window &&
      [initial.value, initial.paneThreshold].every((value) => Number.isFinite(value) && value >= 0 && value <= 1)
    )
  ) {
    throw new Error('Invalid initial window condition');
  }
  return initial.value === 1 ? undefined : (1 - initial.value) * def.breach.durability;
};

const DOOR_PANEL_THICKNESS = 0.06;
const DOOR_FACE_CLEARANCE = 0.001;
const DOOR_OPEN_TURN = { n: -Math.PI / 2, s: Math.PI / 2, e: -Math.PI / 2, w: Math.PI / 2 } as const;
const FACE_OUTWARD = { n: -1, s: 1, e: 1, w: -1 } as const;

const bodyFacePanelOffset = (facing: Facing, onBodyFace: boolean): number =>
  onBodyFace ? FACE_OUTWARD[facing] * (DOOR_PANEL_THICKNESS / 2 + DOOR_FACE_CLEARANCE) : 0;

const doorPanelTurn = (entity: BlockEntity, onBodyFace: boolean): number => {
  if (!entity.open) {
    return 0;
  }
  const turn = DOOR_OPEN_TURN[entity.facing];
  return onBodyFace ? -turn : turn;
};

/** Oriented door-panel box: metre dimensions and local centre around a world-metre hinge. */
export interface DoorPanelBox {
  pivot: Vec3;
  center: Vec3;
  size: Vec3;
  rotationY: number;
}

/** The visible/pickable thin panel, open or closed, shared by renderer and core picking. */
export const doorPanel = (entity: BlockEntity, blockSize: number, onBodyFace = false): DoorPanelBox => {
  const [x, y, z] = entity.pos;
  const [w, h, d] = entity.size;
  const alongX = entity.facing === 'n' || entity.facing === 's';
  const width = (alongX ? w : d) * blockSize;
  const height = h * blockSize;
  const panelX = onBodyFace ? x + (entity.facing === 'e' ? w : 0) : x + w / 2;
  const panelZ = onBodyFace ? z + (entity.facing === 's' ? d : 0) : z + d / 2;
  const panelOffset = bodyFacePanelOffset(entity.facing, onBodyFace);
  const openTurn = doorPanelTurn(entity, onBodyFace);
  return alongX
    ? {
        pivot: [x * blockSize, y * blockSize, panelZ * blockSize],
        center: [width / 2, height / 2, panelOffset],
        size: [width, height, DOOR_PANEL_THICKNESS],
        rotationY: openTurn,
      }
    : {
        pivot: [panelX * blockSize, y * blockSize, z * blockSize],
        center: [panelOffset, height / 2, width / 2],
        size: [DOOR_PANEL_THICKNESS, height, width],
        rotationY: openTurn,
      };
};

/** A hatch's panel: flat across the top of its cells while shut, upright on its hinge edge (its facing side) when open. */
const hatchPanel = (entity: BlockEntity, blockSize: number): DoorPanelBox => {
  const w = entity.size[0] * blockSize;
  const h = entity.size[1] * blockSize;
  const d = entity.size[2] * blockSize;
  const t = DOOR_PANEL_THICKNESS;
  const pivot: Vec3 = [entity.pos[0] * blockSize, entity.pos[1] * blockSize, entity.pos[2] * blockSize];
  if (!entity.open) {
    return { pivot, center: [w / 2, h - t / 2, d / 2], size: [w, t, d], rotationY: 0 };
  }
  const upright: Record<Facing, Pick<DoorPanelBox, 'center' | 'size'>> = {
    n: { center: [w / 2, h + d / 2, t / 2], size: [w, d, t] },
    s: { center: [w / 2, h + d / 2, d - t / 2], size: [w, d, t] },
    e: { center: [w - t / 2, h + w / 2, d / 2], size: [t, w, d] },
    w: { center: [t / 2, h + w / 2, d / 2], size: [t, w, d] },
  };
  return { pivot, ...upright[entity.facing], rotationY: 0 };
};

/** A bar lying across a door's panel on its barred side, in the panel's frame (`doorPanel`), in metres. */
export const doorBarBox = (
  entity: BlockEntity,
  panel: DoorPanelBox,
  thickness: number,
): Pick<DoorPanelBox, 'center' | 'size'> => {
  const alongX = entity.facing === 'n' || entity.facing === 's';
  const across = alongX ? 2 : 0;
  const outward = FACE_OUTWARD[entity.facing] * (entity.bar?.side === 'back' ? -1 : 1);
  const center: Vec3 = [...panel.center];
  center[across] += (outward * (DOOR_PANEL_THICKNESS + thickness)) / 2;
  const size: Vec3 = [...panel.size];
  size[1] = thickness;
  size[across] = thickness;
  return { center, size };
};

/** The boards nailed on a door's boarded side, in the panel's frame (`doorPanel`), in metres, so they swing with it. */
export const doorBoardingBoxes = (
  entity: BlockEntity,
  panel: DoorPanelBox,
  boarding: BoardingDef,
  blockSize: number,
): Pick<DoorPanelBox, 'center' | 'size'>[] => {
  if (!entity.boarding) {
    return [];
  }
  const alongX = entity.facing === 'n' || entity.facing === 's';
  const across = alongX ? 2 : 0;
  const outward = FACE_OUTWARD[entity.facing] * (entity.boarding.side === 'back' ? -1 : 1);
  const thickness = boarding.thicknessBlocks * blockSize;
  const [, height] = panel.size;
  const bottom = panel.center[1] - height / 2;
  return boarding.boards.map((board) => {
    const center: Vec3 = [...panel.center];
    center[across] += outward * (DOOR_PANEL_THICKNESS / 2 + thickness / 2);
    center[1] = bottom + (board.from + board.height / 2) * height;
    const size: Vec3 = [...panel.size];
    size[1] = board.height * height;
    size[across] = thickness;
    return { center, size };
  });
};

/** The panel a door shows and is picked by: a hatch's, or an upright door's. */
export const panelFor = (entity: BlockEntity, definition: FurnitureDef, blockSize: number): DoorPanelBox =>
  definition.door?.hatch ? hatchPanel(entity, blockSize) : doorPanel(entity, blockSize, isBodyDoor(definition));

export const searchTime = (def: FurnitureDef, { search }: InventoryTuningDef): number => {
  const cells = (def.container?.pockets ?? []).reduce((sum, p) => sum + (p.grid ? p.grid[0] * p.grid[1] : 0), 0);
  return search.minSimSeconds + (search.maxSimSeconds - search.minSimSeconds) * Math.min(1, cells / search.cellsForMax);
};

/**
 * A door that is the front of a shaped container (a cabinet, a safe): its cells are the furniture's body, so they
 * stay solid when it is open. Any other door is a leaf in a doorway, however it is shaped.
 */
export const isBodyDoor = (def: FurnitureDef): boolean =>
  def.door !== undefined && def.shape !== undefined && def.container !== undefined;

/**
 * Whether a kind of door can carry boards or a bar: an upright doorway leaf, not a hatch or a cabinet's front. A
 * boarded side owns the boards' visible face; boarding refuses opening from either face. Admission, templates and saves share it.
 */
export const boardableDoor = (def: FurnitureDef): boolean =>
  def.door !== undefined && !def.door.hatch && !isBodyDoor(def);

/** Whether a cover goes on a kind of piece: a door cover on a boardable door, a window cover on a window's frame. */
export const boardingFits = (def: FurnitureDef, boarding: BoardingDef): boolean =>
  boarding.fits === 'door' ? boardableDoor(def) : def.window !== undefined;

const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
const cellOf = (cell: string): Vec3 => cell.split(',').map(Number) as Vec3;
/** The columns a piece's cells reach into. */
const pieceColumns = ({ pos, size }: Pick<BlockEntity, 'pos' | 'size'>) =>
  envelopeColumns({ x0: pos[0], z0: pos[2], x1: pos[0] + size[0], z1: pos[2] + size[2] });

/** Everything a piece's drawn look and blocking cells follow from, so a view can skip pieces that didn't change. */
export const poseKey = (entity: BlockEntity, wear = 0): string =>
  `${entity.pos}|${entity.size}|${entity.facing}|${entity.tip ?? ''}|${entity.open}|${entity.broken ?? false}|${entity.window ? `${entity.window.open}:${entity.window.pane}:${entity.window.damage}:${entity.window.latched}:${entity.window.frameRemnants}` : ''}|${wear}|${entity.bar?.side ?? ''}|${entity.boarding ? `${entity.boarding.side}:${entity.boarding.type}:${entity.boarding.open ?? false}` : ''}`;

export interface BlockingBox {
  readonly pos: Readonly<Vec3>;
  readonly size: Readonly<Vec3>;
}

/** The offset of a cell's centre from the box's centre, in world blocks. */
const fromCentre = (entity: BlockEntity, [x, y, z]: Readonly<Vec3>): Vec3 =>
  [x, y, z].map((at, axis) => at + 0.5 - entity.pos[axis]! - entity.size[axis]! / 2) as Vec3;

/** The piece's own block, counted from its left, bottom and front, that a world cell lies in. */
const ownBlock = (entity: BlockEntity, size: Readonly<Vec3>, cell: Readonly<Vec3>): Vec3 => {
  const offset = fromCentre(entity, cell);
  return rotationOf(entity).map(
    (axis, own) => axis.reduce((sum, value, world) => sum + value * offset[world]!, 0) + size[own]! / 2 - 0.5,
  ) as Vec3;
};

/** The world cell a piece's own block lies in. */
const worldCell = (entity: BlockEntity, size: Readonly<Vec3>, block: Readonly<Vec3>): Vec3 => {
  const rotation = rotationOf(entity);
  return [0, 1, 2].map(
    (world) =>
      entity.pos[world]! +
      entity.size[world]! / 2 -
      0.5 +
      rotation.reduce((sum, axis, own) => sum + axis[world]! * (block[own]! + 0.5 - size[own]! / 2), 0),
  ) as Vec3;
};

/**
 * The boxes of a turret's gunhouse as it rests, in its piece's cells. They turn, so they are drawn apart from the
 * piece's `shape`, but a player takes them for the same armour. Its round parts only fill out what its boxes stand in.
 */
export const restingGunhouse = ({ turret, power }: FurnitureDef): readonly ShapeBox[] => {
  const look = power?.instruments;
  if (!turret || look?.kind !== 'turret') {
    return [];
  }
  return look.yoke.flatMap((part) =>
    'axis' in part
      ? []
      : [
          {
            position: part.position.map((centre, axis) => turret.pivot[axis]! + centre - part.size[axis]! / 2),
            size: part.size,
          },
        ],
  );
};

/** The piece's own blocks that its drawn look fills, or undefined when the whole box blocks. */
const drawnBlocks = (def: FurnitureDef): readonly Readonly<Vec3>[] | undefined => {
  if (def.shape !== undefined && def.solidFill !== undefined) {
    // Armour flush with a face can round past it, and even that sliver would claim a block that is not the piece's own.
    return shapeBlocks([...def.shape, ...restingGunhouse(def)], def.solidFill).filter((block) =>
      block.every((cell, axis) => cell >= 0 && cell < def.size[axis]!),
    );
  }
  return def.shape !== undefined && def.solid === false && def.door === undefined
    ? shapeBlocks(def.shape, 0)
    : undefined;
};

/** Whether a body's box overlaps any cell of a box of cells at a corner. */
export const boxIntersectsBody = (pos: Readonly<Vec3>, size: Readonly<Vec3>, body: Body): boolean =>
  [...cellsOf(size)].some(([x, y, z]) => bodyOverlapsBlock(body, [pos[0] + x, pos[1] + y, pos[2] + z]));

/**
 * Who stands where something would shut or swing: the player first, as a refusal names them, then any other body.
 * Building doors and vehicle parts share it, so a body stops both alike. A player whose body stands among no bodies,
 * such as one sitting in a seat, is passed as undefined.
 */
export const bodyInTheWay = (
  inTheWay: (body: Body) => boolean,
  player: Body | undefined,
  others: Iterable<Body>,
): 'player' | 'other' | undefined => {
  if (player && inTheWay(player)) {
    return 'player';
  }
  for (const body of others) {
    if (inTheWay(body)) {
      return 'other';
    }
  }
  return undefined;
};

const leafState = (entity: BlockEntity): Pick<BlockEntityState, 'lock' | 'bar' | 'boarding' | 'damage' | 'broken'> => ({
  ...(entity.lock ? { lock: { ...entity.lock } } : {}),
  ...(entity.bar ? { bar: { ...entity.bar } } : {}),
  ...(entity.boarding ? { boarding: { ...entity.boarding } } : {}),
  ...(entity.damage === undefined ? {} : { damage: entity.damage }),
  ...(entity.broken ? { broken: true as const } : {}),
});

const processSnapshot = (entity: BlockEntity, foodAt: number | undefined): Pick<BlockEntityState, 'process'> =>
  entity.process
    ? {
        process: {
          ...entity.process,
          inputs: entity.process.inputs.map((item) => snapshotItem(item, foodAt) as ItemState),
        },
      }
    : {};

/** What runs on a piece over time. */
const runningSnapshot = (entity: BlockEntity): Pick<BlockEntityState, 'charging' | 'fire' | 'turret'> => ({
  ...(entity.charging ? { charging: { ...entity.charging } } : {}),
  ...(entity.fire ? { fire: { ...entity.fire } } : {}),
  ...(entity.turret ? { turret: { ...entity.turret } } : {}),
});

const cablesSnapshot = (entity: BlockEntity, foodAt: number | undefined): Pick<BlockEntityState, 'cables'> =>
  entity.cables === undefined
    ? {}
    : {
        cables: entity.cables.map(({ item, socket, to }) => ({
          item: snapshotItem(item, foodAt) as ItemState,
          socket,
          ...(to === undefined ? {} : { to: { ...to } }),
        })),
      };

const plugSnapshot = (entity: BlockEntity): Pick<BlockEntityState, 'lead' | 'pairedRemote'> => ({
  ...(entity.lead ? { lead: { ...entity.lead } } : {}),
  ...(entity.pairedRemote === undefined ? {} : { pairedRemote: entity.pairedRemote }),
});

const isIndex = (value: number, size: number): boolean => Number.isSafeInteger(value) && value >= 0 && value < size;

export class BlockEntities {
  beforeSupportLoss: (entity: BlockEntity, part?: 'leaf') => boolean = () => true;
  /** Cable transitions for presentation to read. */
  readonly cableEvents = new EventQueue<CableEvent>();
  /** What a session does with a cable transition as it happens; planning copies stay silent. */
  onCableEvent: (event: CableEvent) => void = () => undefined;
  /** The pieces that hold a cable record or the lead. */
  private readonly plugged = new Set<BlockEntity>();
  private readonly turrets = new Set<BlockEntity>();
  private readonly heaters = new Set<BlockEntity>();
  private readonly processors = new Set<BlockEntity>();
  liftRefusal: (entity: BlockEntity) => string | undefined = () => undefined;
  readonly registry: Registry;
  private readonly byOrigin = new Map<string, BlockEntity>();
  private readonly cells = new Map<string, BlockEntity>();
  /** Doorway cells, kept apart so a piece can stand in an open door's cells while the door stays there. */
  private readonly doorways = new Map<string, BlockEntity>();
  /** Derived, never saved: where `cells` and `doorways` hold anything, so a lookup elsewhere skips their key. */
  private readonly occupied = new ChunkOccupancy();
  private readonly masks = new WeakMap<FurnitureDef, ReadonlySet<string>>();
  private readonly boxes = new WeakMap<BlockEntity, { pose: string; boxes: readonly BlockingBox[] }>();
  /**
   * Derived from `byOrigin` and rebuilt on restore, never saved: every explored piece stays in memory, so a lookup
   * must not scan them all (`packages/deadvox/DESIGN.md`, "Edits persist").
   */
  private readonly uids = new Map<number, BlockEntity>();
  /** Each standing piece under every world column its cells reach into. */
  private columns = new ColumnIndex<BlockEntity>([], pieceColumns);
  /** Each piece's place in `byOrigin`, so a by-column lookup lists pieces in the order `all` does. */
  private readonly sequence = new Map<BlockEntity, number>();
  private sequenced = 0;
  /** Derived from the pieces' `carried`, never saved, so asking for the carried piece doesn't scan them all. */
  private held: BlockEntity | undefined;
  private nextUid = 1;
  private worldSeed: number | undefined;
  private swing: number | undefined;
  /** Derived, never saved: a window's boxes as of the `version` that drew them. */
  private readonly windowSolids = new WeakMap<BlockEntity, { version: number; boxes: readonly WorldBox[] }>();
  private windowLightAt = -1;
  private readonly windowLightCells = new Set<string>();
  private readonly windowLightOccupied = new ChunkOccupancy();
  /** Derived, never saved: the standing windows under each world column, so `windowNear` need not scan cells. */
  private windowIndexAt = -1;
  private windowColumns = new ColumnIndex<BlockEntity>([], pieceColumns);
  /** The piece each `standing` step changed, so a view can redraw only those (`standingChangesSince`). */
  private readonly journal = new ChangeJournal<BlockEntity>();
  /** Gravity moves the view has not consumed; derived and deliberately absent from saves. */
  readonly falls = new EventQueue<FallRecord>();
  /** Goes up on every change, so views know when to redraw. */
  version = 0;
  /**
   * Wraps each change to a piece's housing slots, job or cables, its arrival, its ruin, its removal, or where it stands
   * (lift, set-down, slide or fall), which can change what its parts let it produce, so a power
   * owner settles the earlier interval before it and rebalances after (`src/core/sitePower.ts`,
   * `SitePower.aroundChange`). Unset, a change just happens.
   */
  aroundPartsChange: ((entity: BlockEntity, change: () => void) => void) | undefined;

  /**
   * `seed` is the world seed housing baselines and vehicle load-out fills derive from (`src/core/inventory.ts`,
   * `Inventory.registerVehicle`). A fixture without one can hold any piece but cannot read a baseline part or build a
   * drawn load-out, so nothing is ever drawn from a seed the save would not carry.
   */
  constructor(registry: Registry, seed?: number) {
    this.registry = registry;
    this.worldSeed = seed;
  }

  get seed(): number | undefined {
    return this.worldSeed;
  }

  /**
   * Goes up when the standing pieces' cells, poses or blocking change, and when one is ruined. Turning the carried
   * piece, searching or a lock leaves it, so collision and sky light don't rebuild for what can't change them.
   */
  get standing(): number {
    return this.journal.stamp;
  }

  /**
   * The pieces whose cells, pose or blocking changed since `standing` had the given value, repeats included; undefined
   * when the journal no longer reaches back that far, after a restore or for a reader far behind, so the reader must
   * look at every piece.
   */
  standingChangesSince(standing: number): readonly BlockEntity[] | undefined {
    return this.journal.since(standing);
  }

  /**
   * The pieces standing in the world; a carried piece is in the player's hands instead. It walks the pieces lazily, so
   * a caller that adds or removes pieces on the way copies it first.
   */
  get all(): IterableIterator<BlockEntity> {
    return this.standingPieces();
  }

  private *standingPieces(): Generator<BlockEntity, undefined, undefined> {
    for (const entity of this.byOrigin.values()) {
      if (entity !== this.held) {
        yield entity;
      }
    }
  }

  /** Furniture's own content mass plus every item it contains. */
  massKg(entity: BlockEntity): number | undefined {
    const ownMassKg = this.defOf(entity).massKg;
    if (ownMassKg === undefined) {
      return undefined;
    }
    const contentsKg = [
      ...(entity.pockets ?? []).flat().map(({ item }) => item),
      ...(entity.process?.inputs ?? []),
    ].reduce((total, item) => total + weightOf(this.registry, item) / 1000, 0);
    return ownMassKg + contentsKg;
  }

  /** Every piece, the carried one too, so what it holds stays owned while it travels. */
  get records(): IterableIterator<BlockEntity> {
    return this.byOrigin.values();
  }

  get next(): number {
    return this.nextUid;
  }

  /** Origin claims survive movement; occupancy cannot identify an authored fixture behind a barricade. */
  atOrigin(origin: Readonly<Vec3>): BlockEntity | undefined {
    return this.byOrigin.get(key(...origin));
  }

  byUid(uid: number): BlockEntity | undefined {
    return this.uids.get(uid);
  }

  /**
   * The standing pieces whose cells reach into any world column that a box of points, in blocks, spans, in the order
   * `all` lists them. Columns are coarse, so callers still test each piece's own box.
   */
  near(low: Readonly<Vec3>, high: Readonly<Vec3>): BlockEntity[] {
    return this.listed(new Set(this.columns.across(boxColumns(low, high, CHUNK))));
  }

  /** Live pieces in the order `all` lists them. */
  listed(pieces: Iterable<BlockEntity>): BlockEntity[] {
    return [...pieces].sort((a, b) => this.sequence.get(a)! - this.sequence.get(b)!);
  }

  /** The piece in the player's hands. */
  carrying(): BlockEntity | undefined {
    return this.held;
  }

  /** Whether a piece stands in this world: live and not carried. */
  stands(entity: BlockEntity): boolean {
    return this.uids.get(entity.uid) === entity && entity !== this.held;
  }

  snapshotState(foodAt?: number): Readonly<BlockEntitiesState> {
    return this.stateOf([...this.byOrigin.values()], foodAt);
  }

  /**
   * The pieces claiming these origins, as a state that restores on its own with the live allocator. Every piece that
   * holds a cable's record or the lead comes too, so a projection knows every cable that touches what it plans to take
   * away.
   */
  snapshotAt(origins: readonly Readonly<Vec3>[]): Readonly<BlockEntitiesState> {
    const found = new Set<BlockEntity>(this.plugged);
    for (const origin of origins) {
      const entity = this.byOrigin.get(key(...origin));
      if (entity) {
        found.add(entity);
      }
    }
    return this.stateOf([...found]);
  }

  private windowSnapshot(entity: BlockEntity): Pick<BlockEntityState, 'window'> {
    return entity.window ? { window: { ...entity.window } } : {};
  }

  private stateOf(entities: readonly BlockEntity[], foodAt?: number): Readonly<BlockEntitiesState> {
    return freezeSnapshot({
      nextUid: this.nextUid,
      ...(this.worldSeed === undefined ? {} : { seed: this.worldSeed }),
      entities: entities.map((entity) => ({
        uid: entity.uid,
        type: entity.type,
        origin: [...entity.origin],
        pos: [...entity.pos],
        size: [...entity.size],
        facing: entity.facing,
        ...(entity.tip ? { tip: entity.tip } : {}),
        ...(entity.carried ? { carried: true as const } : {}),
        ...(entity.floorLocked ? { floorLocked: true as const } : {}),
        ...(entity.fixed ? { fixed: true as const } : {}),
        searched: entity.searched,
        open: entity.open,
        ...leafState(entity),
        ...this.windowSnapshot(entity),
        ...runningSnapshot(entity),
        ...this.pocketSnapshot(entity, foodAt),
        ...(entity.work === undefined ? {} : { work: snapshotItem(entity.work, foodAt) as ItemState }),
        ...this.housingSnapshot(entity, foodAt),
        ...cablesSnapshot(entity, foodAt),
        ...processSnapshot(entity, foodAt),
        ...plugSnapshot(entity),
      })),
    });
  }

  /**
   * A cold store's food is copied as it stands, not settled to the copy's time: only power's own stretches know how long
   * it has been cold, and a copy must not advance power; see `coldStorage.ts`, `ColdStorage`.
   */
  private pocketSnapshot(entity: BlockEntity, foodAt: number | undefined): Pick<BlockEntityState, 'pockets'> {
    if (entity.pockets === undefined) {
      return {};
    }
    const settleAt = this.registry.furniture.get(entity.type)?.coldFoodRate === undefined ? foodAt : undefined;
    return { pockets: entity.pockets.map((grid) => grid.map((placed) => snapshotPlaced(placed, settleAt))) };
  }

  private housingSnapshot(entity: BlockEntity, foodAt: number | undefined): Pick<BlockEntityState, 'housing'> {
    return entity.housing === undefined
      ? {}
      : {
          housing: entity.housing.map(({ slot, item }) =>
            item ? { slot, item: snapshotItem(item, foodAt) as ItemState } : { slot },
          ),
        };
  }

  restoreState(state: BlockEntitiesState): void {
    const restored = BlockEntities.restoreState(this.registry, state);
    this.byOrigin.clear();
    this.cells.clear();
    this.doorways.clear();
    this.occupied.clear();
    for (const [origin, entity] of restored.byOrigin) {
      this.byOrigin.set(origin, entity);
    }
    for (const [cell, entity] of restored.cells) {
      this.hold(this.cells, cell, entity);
    }
    for (const [cell, entity] of restored.doorways) {
      this.hold(this.doorways, cell, entity);
    }
    this.reindex();
    this.nextUid = restored.nextUid;
    this.worldSeed = restored.worldSeed;
    // A restored count could repeat one a view cached for another state, and the view would keep the stale state.
    this.version = Math.max(this.version, restored.version) + 1;
    // Every piece is new, so the journal restarts past every step a view could have drawn.
    this.journal.restart();
  }

  static restoreState(registry: Registry, state: BlockEntitiesState): BlockEntities {
    if (state.seed !== undefined && !Number.isSafeInteger(state.seed)) {
      throw new Error('Invalid block entity world seed');
    }
    const entities = new BlockEntities(registry, state.seed);
    const ids = new Set<number>();
    for (const saved of state.entities) {
      if (!Number.isSafeInteger(saved.uid) || saved.uid < 1 || ids.has(saved.uid)) {
        throw new Error(`Invalid or duplicate block entity id ${saved.uid}`);
      }
      ids.add(saved.uid);
      entities.validateCarry(saved);
      entities.restoreEntity(saved);
    }
    const maxUid = [...ids].reduce((max, uid) => Math.max(max, uid), 0);
    if (!Number.isSafeInteger(state.nextUid) || state.nextUid <= maxUid) {
      throw new Error('Invalid next block entity id');
    }
    entities.nextUid = state.nextUid;
    return entities;
  }

  private reindex(): void {
    this.uids.clear();
    this.sequence.clear();
    this.plugged.clear();
    this.turrets.clear();
    this.heaters.clear();
    this.processors.clear();
    this.held = undefined;
    for (const entity of this.byOrigin.values()) {
      this.track(entity);
    }
    this.columns = new ColumnIndex(
      [...this.byOrigin.values()].filter(({ carried }) => !carried),
      pieceColumns,
    );
  }

  private track(entity: BlockEntity): void {
    this.uids.set(entity.uid, entity);
    this.sequence.set(entity, this.sequenced);
    this.sequenced += 1;
    this.trackCabled(entity);
    if (this.defOf(entity).turret) {
      this.turrets.add(entity);
    }
    if (this.defOf(entity).heatSource) {
      this.heaters.add(entity);
    }
    if (this.defOf(entity).processor) {
      this.processors.add(entity);
    }
    if (entity.carried) {
      this.held = entity;
    }
  }

  /** Inventory changes only restage pieces whose look depends on their contents. */
  contentsChanged(entity: BlockEntity): void {
    if (this.defOf(entity).stockAppearance || this.defOf(entity).corpse) {
      this.version += 1;
      this.standingChanged(entity);
    }
  }

  /** Records a change to a piece's cells, pose or blocking: a `standing` step. */
  private standingChanged(entity: BlockEntity): void {
    this.journal.record(entity, this.byOrigin.size);
  }

  private index(entity: BlockEntity, filled: boolean): void {
    if (filled) {
      this.columns.put(entity);
    } else {
      this.columns.remove(entity);
    }
  }

  private validateCarry(saved: BlockEntityState): void {
    if (saved.floorLocked && !saved.carried) {
      throw new Error('Only a carried block entity can be floor locked');
    }
    if (saved.carried && this.carrying()) {
      throw new Error('Only one block entity can be carried');
    }
  }

  private restoreEntity(saved: BlockEntityState): void {
    const entity = this.addWithUid(saved, saved.uid, saved.origin);
    if (!entity) {
      throw new Error(`Duplicate block entity origin ${saved.origin.join(',')}`);
    }
    entity.searched = saved.searched;
    if (saved.open && entity.lock?.locked) {
      throw new Error('A locked door cannot be open');
    }
    entity.open = saved.open;
    this.restoreWindow(entity, saved.window);
    this.restoreDamage(entity, saved);
    if (saved.bar) {
      if (this.barRefusal(entity) || !this.registry.items.get(saved.bar.item)?.doorBar) {
        throw new Error('Invalid door bar');
      }
      entity.bar = { side: saved.bar.side, item: saved.bar.item };
    }
    if (saved.boarding) {
      this.restoreBoarding(entity, saved.boarding);
    }
    if (saved.pockets) {
      entity.pockets = saved.pockets.map((grid) =>
        grid.map((placed) => restorePlaced(this.registry, placed, this.defOf(entity).container?.stockpile)),
      );
    }
    if (saved.work) {
      if (saved.carried) {
        throw new Error('A carried piece cannot hold a world job');
      }
      entity.work = restoreItem(this.registry, saved.work);
    }
    if (saved.charging) {
      this.restoreCharging(entity, saved.charging);
    }
    this.restoreTurret(entity, saved.turret);
    this.restoreFire(entity, saved.fire);
    this.restoreProcess(entity, saved.process);
    if (saved.housing) {
      this.restoreHousing(entity, saved.housing);
    }
    if (saved.cables) {
      this.restoreCables(entity, saved.cables);
    }
    this.restorePlugs(entity, saved);
    this.trackCabled(entity);
  }

  /** How many sockets a piece's content authors; none takes no cable. */
  socketCount(entity: BlockEntity): number {
    return this.defOf(entity).power?.sockets?.length ?? 0;
  }

  private restoreCables(entity: BlockEntity, saved: readonly LaidCable<ItemState>[]): void {
    const sockets = this.socketCount(entity);
    if (
      saved.length === 0 ||
      sockets === 0 ||
      saved.some(
        ({ item, socket, to }) =>
          !(this.registry.items.get(item.type)?.cable && isIndex(socket, sockets)) ||
          (to !== undefined &&
            !(
              Number.isSafeInteger(to.piece) &&
              to.piece > 0 &&
              to.piece !== entity.uid &&
              isIndex(to.socket, Number.POSITIVE_INFINITY)
            )),
      )
    ) {
      throw new Error('Invalid saved cable');
    }
    entity.cables = saved.map(({ item, socket, to }) => ({
      item: restoreItem(this.registry, item),
      socket,
      ...(to === undefined ? {} : { to: { ...to } }),
    }));
  }

  private restorePlugs(entity: BlockEntity, saved: BlockEntityState): void {
    if (saved.lead) {
      if (!isIndex(saved.lead.socket, this.socketCount(entity))) {
        throw new Error('Invalid saved cable lead');
      }
      entity.lead = { ...saved.lead };
    }
    if (saved.pairedRemote !== undefined) {
      if (!this.isSwitchBox(entity)) {
        throw new Error('Only a switch box pairs a remote');
      }
      entity.pairedRemote = saved.pairedRemote;
    }
  }

  /** The world point, in blocks, a cable meets a standing piece's socket at. */
  socketPoint(entity: BlockEntity, socket: number): Vec3 | undefined {
    return this.stands(entity) ? socketPoints(entity, this.defOf(entity))[socket] : undefined;
  }

  /** Tells a transition at a piece's socket, or at its middle when it has none. */
  emitCable(
    kind: CableEvent['kind'],
    entity: BlockEntity,
    socket: number | undefined,
    { uid, type }: Pick<Item, 'uid' | 'type'>,
  ): void {
    const pos =
      (socket === undefined ? undefined : socketPoints(entity, this.defOf(entity))[socket]) ??
      (entity.pos.map((value, axis) => value + entity.size[axis]! / 2) as Vec3);
    const event = { kind, entityUid: entity.uid, itemUid: uid, itemType: type, pos };
    this.cableEvents.emit(event);
    this.onCableEvent(event);
  }

  /** A cable-only switch: the piece a remote pairs with. */
  isSwitchBox(entity: BlockEntity): boolean {
    const id = this.defOf(entity).power?.device;
    const device = id === undefined ? undefined : this.registry.powerDevices.get(id);
    return device?.kind === 'switch' && device.cableOnly === true;
  }

  /** Every standing turret, so their step need not walk every piece. */
  turretPieces(): BlockEntity[] {
    return [...this.turrets].filter((entity) => !entity.carried);
  }

  /** Every heat source, standing or carried. */
  heatSources(): Iterable<BlockEntity> {
    return this.heaters;
  }

  /** Every fired processor. */
  *processing(): Iterable<BlockEntity> {
    for (const entity of this.processors) {
      if (entity.process) {
        yield entity;
      }
    }
  }

  /** A piece that is wrecked but still stands, its debris having had no room. */
  ruinedStanding(entity: BlockEntity): boolean {
    return !this.breachable(entity) && (entity.damage ?? 0) >= this.defOf(entity).breach.durability;
  }

  /** Every piece that holds a cable record or the lead, in the order `all` lists them. */
  cabled(): BlockEntity[] {
    return this.listed(this.plugged);
  }

  private trackCabled(entity: BlockEntity): void {
    if (entity.cables || entity.lead) {
      this.plugged.add(entity);
    } else {
      this.plugged.delete(entity);
    }
  }

  /** The one lead, and the piece it is plugged into. */
  leadPiece(): { entity: BlockEntity; lead: CableLead } | undefined {
    for (const entity of this.plugged) {
      if (entity.lead) {
        return { entity, lead: entity.lead };
      }
    }
    return undefined;
  }

  /**
   * What is plugged into a socket: the lead, or one end of a laid cable as its host holds it. A pending coil claims
   * no socket.
   */
  plugAt(entity: BlockEntity, socket: number): CablePlug | undefined {
    if (entity.lead?.socket === socket) {
      return { kind: 'lead', itemUid: entity.lead.itemUid };
    }
    return this.laidPlugAt(entity, socket);
  }

  private laidPlugAt(entity: BlockEntity, socket: number): CablePlug | undefined {
    for (const host of this.plugged) {
      const end = host === entity ? 'host' : 'far';
      const at = ({ socket: near, to }: LaidCable<Item>): boolean =>
        to !== undefined && (end === 'host' ? near === socket : to.piece === entity.uid && to.socket === socket);
      const cable = host.cables?.find(at);
      if (cable) {
        return { kind: 'laid', host, cable: cable as LinkedCable<Item>, end };
      }
    }
    return undefined;
  }

  /** The cable records and lead that stop a piece being taken out: every end at it, and every coil it holds. */
  private holdsCable(entity: BlockEntity): boolean {
    return (
      entity.cables !== undefined ||
      entity.lead !== undefined ||
      [...this.plugged].some((host) => host.cables?.some(({ to }) => to?.piece === entity.uid))
    );
  }

  /** Plugs the lead's end into a socket. The coil stays with its owner. */
  setLead(entity: BlockEntity, lead: CableLead): void {
    if (this.leadPiece() || this.plugAt(entity, lead.socket) || !isIndex(lead.socket, this.socketCount(entity))) {
      throw new Error(`"${entity.type}" cannot take a lead in socket ${lead.socket}`);
    }
    entity.lead = { ...lead };
    this.trackCabled(entity);
    this.version += 1;
  }

  clearLead(entity: BlockEntity): CableLead | undefined {
    const { lead } = entity;
    if (!lead) {
      return undefined;
    }
    entity.lead = undefined;
    this.trackCabled(entity);
    this.version += 1;
    return lead;
  }

  /** Lays a cable its caller has taken from its owner: its host's socket, and the far piece's. */
  layCable(host: BlockEntity, item: Item, socket: number, to: CableEnd): void {
    const far = this.byUid(to.piece);
    if (
      !(this.registry.items.get(item.type)?.cable && far && far !== host) ||
      this.plugAt(host, socket) ||
      this.plugAt(far, to.socket) ||
      !(isIndex(socket, this.socketCount(host)) && isIndex(to.socket, this.socketCount(far)))
    ) {
      throw new Error(`Cannot lay cable ${item.uid} from "${host.type}"`);
    }
    this.changeCables(host, [...(host.cables ?? []), { item, socket, to: { ...to } }]);
  }

  /** Pulls a laid cable out of both sockets, leaving it a pending coil on its host. */
  loosenCable(host: BlockEntity, uid: number): void {
    const cables = host.cables ?? [];
    const cable = cables.find(({ item, to }) => item.uid === uid && to !== undefined);
    if (!cable) {
      throw new Error(`No laid cable ${uid} on "${host.type}"`);
    }
    this.changeCables(
      host,
      cables.map((laid) => (laid === cable ? { item: cable.item, socket: cable.socket } : laid)),
    );
  }

  /** Takes a cable record, laid or pending, out of its host; its caller places the item. */
  takeCable(host: BlockEntity, uid: number): Item {
    const cable = host.cables?.find(({ item }) => item.uid === uid);
    if (!cable) {
      throw new Error(`No cable ${uid} on "${host.type}"`);
    }
    this.changeCables(
      host,
      host.cables!.filter((laid) => laid !== cable),
    );
    return cable.item;
  }

  /**
   * What leaves with a set of departing pieces: every cable touching it, once, and the lead if its piece departs.
   * Each cable falls with one owner, its host if that departs and otherwise its receiving end, so a cable with both
   * ends in the set is not dropped twice. It reads only; `commitRelease` applies it.
   */
  planRelease(departing: ReadonlySet<BlockEntity>): EndpointRelease {
    const drops: EndpointRelease['drops'][number][] = [];
    for (const host of this.cabled()) {
      for (const { item, to } of host.cables ?? []) {
        const owner = [host, to && this.byUid(to.piece)].find((end) => end && departing.has(end));
        if (owner) {
          drops.push({ owner: owner.uid, host: host.uid, item });
        }
      }
    }
    const lead = this.leadPiece();
    return { drops, ...(lead && departing.has(lead.entity) ? { leadPiece: lead.entity.uid } : {}) };
  }

  /** Removes the records a release named, from surviving hosts too. The caller owns the dropped items. */
  commitRelease({ drops, leadPiece }: EndpointRelease): void {
    for (const { host, item } of drops) {
      this.takeCable(this.byUid(host)!, item.uid);
    }
    if (leadPiece !== undefined) {
      this.clearLead(this.byUid(leadPiece)!);
    }
  }

  /** The switch box a remote is paired with. */
  boxPairedTo(remoteUid: number): BlockEntity | undefined {
    for (const entity of this.records) {
      if (entity.pairedRemote === remoteUid) {
        return entity;
      }
    }
    return undefined;
  }

  /** Pairs a switch box, replacing its earlier remote and the remote's earlier box; `undefined` unties it. */
  pairRemote(box: BlockEntity, remoteUid: number | undefined): void {
    if (!this.isSwitchBox(box)) {
      throw new Error(`"${box.type}" pairs no remote`);
    }
    const earlier = remoteUid === undefined ? undefined : this.boxPairedTo(remoteUid);
    if (earlier) {
      earlier.pairedRemote = undefined;
    }
    box.pairedRemote = remoteUid;
    this.version += 1;
  }

  /** A cable change is a parts change, so power settles before it and rewires after. */
  private changeCables(entity: BlockEntity, cables: readonly LaidCable<Item>[]): void {
    this.changeParts(entity, () => {
      entity.cables = cables.length > 0 ? cables : undefined;
      this.trackCabled(entity);
    });
    this.version += 1;
  }

  private restoreHousing(entity: BlockEntity, saved: readonly HousingOverride<ItemState>[]): void {
    const issue = housingOverridesIssue(this.registry, entity.type, saved);
    if (issue) {
      throw new Error(`Invalid saved housing: ${issue}`);
    }
    entity.housing = saved.map(({ slot, item }) =>
      item ? { slot, item: restoreItem(this.registry, item) } : { slot },
    );
  }

  /**
   * A housing's slots as readers see them, deeply frozen and holding no live items: an untouched slot shows its
   * baseline part, computed without writing, so no observation changes what a snapshot or the next item id would be.
   * A placement whose column has not arrived has no piece yet; given its type and origin alone, the view is the
   * baseline that piece will arrive with.
   */
  housingView(entity: HousingAssembly): readonly HousingSlotView[] {
    const blueprint = housingBlueprint(this.registry, entity.type);
    return Object.freeze(blueprint?.slots.map((slot) => this.slotView(entity, blueprint, slot)) ?? []);
  }

  private slotView(
    entity: HousingAssembly,
    blueprint: PartBlueprintDef,
    slot: PartBlueprintDef['slots'][number],
  ): HousingSlotView {
    const override = entity.housing?.find((entry) => entry.slot === slot.id);
    const item = override?.item;
    const part = override
      ? item && Object.freeze({ type: item.type, condition: item.condition, uid: item.uid })
      : (slot.initial ?? slot.failed) && baselinePart(this.baselineSeed(), entity, blueprint, slot);
    return Object.freeze(part ? { slot: slot.id, part } : { slot: slot.id });
  }

  private baselineSeed(): number {
    if (this.worldSeed === undefined) {
      throw new Error('Housing baseline needs a world seed; give these block entities one');
    }
    return this.worldSeed;
  }

  /**
   * Detaches a slot's part, the stored one or a baseline part materialised by `factory`, and records the slot as
   * removed. Its caller has already admitted where the part goes, so a refusal never reaches here.
   */
  takeHousingPart(entity: BlockEntity, slot: string, factory: ItemFactory): Item {
    const part = this.housingView(entity).find((view) => view.slot === slot)?.part;
    if (!part) {
      throw new Error(`Housing slot "${slot}" holds no part`);
    }
    const item =
      entity.housing?.find((entry) => entry.slot === slot)?.item ??
      factory.create(this.registry, part.type, 1, { condition: part.condition });
    this.overrideHousing(entity, slot, undefined);
    return item;
  }

  /** Fits a loose part its caller admitted into an empty slot. */
  fitHousingPart(entity: BlockEntity, slot: string, item: Item): void {
    const def = housingBlueprint(this.registry, entity.type)?.slots.find(({ id }) => id === slot);
    if (!def || this.housingView(entity).find((view) => view.slot === slot)?.part || !slotAccepts(def, item)) {
      throw new Error(`Housing slot "${slot}" cannot take "${item.type}"`);
    }
    this.overrideHousing(entity, slot, item);
  }

  /** Overrides stay once written, even when they match the baseline again: the event happened. */
  private overrideHousing(entity: BlockEntity, slot: string, item: Item | undefined): void {
    const order = (housingBlueprint(this.registry, entity.type)?.slots ?? []).map(({ id }) => id);
    this.changeParts(entity, () => {
      entity.housing = [
        ...(entity.housing ?? []).filter((entry) => entry.slot !== slot),
        item ? { slot, item } : { slot },
      ].sort((a, b) => order.indexOf(a.slot) - order.indexOf(b.slot));
    });
    this.version += 1;
  }

  private changeParts(entity: BlockEntity, change: () => void): void {
    if (this.aroundPartsChange) {
      this.aroundPartsChange(entity, change);
    } else {
      change();
    }
  }

  /**
   * A cover saved on the opening it fits, never beside a bar, so the door's opening side stays one answer. Protective
   * covers go only on a shut window, since boards nailed across the frame keep the sash from swinging; a curtain hangs
   * clear of the sash. A broken leaf keeps its boards: breaking it is how the street gets past them.
   */
  private restoreBoarding(entity: BlockEntity, { side, type, open }: Boarding): void {
    const def = this.registry.boardings.get(type);
    if (
      !(def && boardingFits(this.defOf(entity), def)) ||
      entity.bar ||
      (entity.window?.open && !def.curtain) ||
      (open !== undefined && !(open === true && def.curtain)) ||
      (side !== 'front' && side !== 'back')
    ) {
      throw new Error('Invalid boarding');
    }
    entity.boarding = { side, type, ...(open ? { open } : {}) };
  }

  private restoreWindow(entity: BlockEntity, saved: WindowState | undefined): void {
    const spec = this.defOf(entity).window;
    if (!spec) {
      if (saved !== undefined) {
        throw new Error('Window state on a non-window');
      }
      return;
    }
    if (
      !(
        saved &&
        typeof saved.open === 'boolean' &&
        typeof saved.latched === 'boolean' &&
        typeof saved.frameRemnants === 'boolean' &&
        (saved.pane === 'intact' || saved.pane === 'missing') &&
        Number.isFinite(saved.damage) &&
        saved.damage >= 0 &&
        (saved.pane === 'intact'
          ? saved.damage <= spec.breakForce && !saved.frameRemnants
          : saved.damage === spec.breakForce) &&
        !(saved.open && saved.latched) &&
        !entity.open &&
        !entity.tip
      )
    ) {
      throw new Error('Invalid window state');
    }
    entity.window = { ...saved };
  }

  private restoreCharging(entity: BlockEntity, charging: ChargingState): void {
    entity.charging = { ...charging };
    const spec = this.registry.furniture.get(entity.type)?.charger;
    const grid = spec && entity.pockets?.[spec.pocket];
    if (
      !(spec && grid) ||
      grid.length !== 1 ||
      grid[0]!.item.uid !== charging.batteryUid ||
      grid[0]!.item.count !== 1 ||
      !chargerCells(this.registry.furniture.get(entity.type)!).includes(grid[0]!.item.type) ||
      !Number.isSafeInteger(charging.atGameMilliseconds) ||
      charging.atGameMilliseconds < 0 ||
      entity.carried
    ) {
      throw new Error('Invalid saved charger ownership');
    }
  }

  /** Its shape only: whether the finish is still ahead is the live game's to judge, and a planning copy may hold one due. */
  private restoreProcess(entity: BlockEntity, saved: ProcessState<ItemState> | undefined): void {
    if (!saved) {
      return;
    }
    const { processor: spec, heatSource } = this.defOf(entity);
    const { recipe, doneAtGameMilliseconds, leftGameMilliseconds } = saved;
    const inputs = saved.inputs.map((state) => restoreItem(this.registry, state));
    const stands = spec && entity.searched && !entity.carried && !entity.work && !entity.pockets?.[spec.pocket]?.length;
    const charged = inputs.every((item) => !item.work && isEmpty(item));
    if (!(stands && charged && chargedRecipe(this.registry, entity.type, inputs)?.id === recipe)) {
      throw new Error('Invalid saved firing');
    }
    // A fed piece saves what it still has to burn, any other its finishing instant, and never both.
    const time = heatSource ? leftGameMilliseconds : doneAtGameMilliseconds;
    const other = heatSource ? doneAtGameMilliseconds : leftGameMilliseconds;
    if (!(Number.isSafeInteger(time) && time! > 0 && other === undefined)) {
      throw new Error('Invalid saved firing');
    }
    entity.process = heatSource
      ? { recipe, leftGameMilliseconds: time!, inputs }
      : { recipe, doneAtGameMilliseconds: time!, inputs };
  }

  private restoreFire(entity: BlockEntity, fire: FireState | undefined): void {
    if (!fire) {
      return;
    }
    const source = this.defOf(entity).heatSource;
    const { lit, remainingGameMilliseconds: remaining, atGameMilliseconds: at } = fire;
    const longest = source
      ? Math.max(
          0,
          ...[...this.registry.items.values()]
            .filter((def) => takesAsFuel(source, def))
            .map((def) => burnGameMilliseconds(def.fuel!.burnTimeGameMinutes)),
        )
      : 0;
    const valid = Number.isSafeInteger(remaining) && remaining > 0 && remaining <= longest;
    if (!(valid && Number.isSafeInteger(at) && at >= 0)) {
      throw new Error('Invalid saved fire');
    }
    entity.fire = { lit, remainingGameMilliseconds: remaining, atGameMilliseconds: at };
  }

  private restoreTurret(entity: BlockEntity, turret: TurretState | undefined): void {
    if (!turret) {
      return;
    }
    const { yaw, pitch, lock, wait, target, aimOffset } = turret;
    if (
      !this.defOf(entity).turret ||
      entity.carried ||
      ![yaw, pitch, lock, wait, ...(aimOffset ?? [])].every(Number.isFinite) ||
      (target === undefined) !== (aimOffset === undefined)
    ) {
      throw new Error('Invalid saved turret');
    }
    entity.turret = { ...turret };
  }

  private restoreDamage(entity: BlockEntity, { damage, broken }: BlockEntityState): void {
    if (damage !== undefined && !(Number.isFinite(damage) && damage > 0)) {
      throw new Error('Invalid furniture damage');
    }
    const { durability } = this.defOf(entity).breach;
    if (damage !== undefined && (this.breachable(entity) ? damage >= durability : damage > durability)) {
      throw new Error("A standing piece's damage must stay within its durability, and a door's below it");
    }
    if (!broken) {
      entity.damage = damage;
      return;
    }
    if (!this.breachable(entity)) {
      throw new Error('Only a door leaf can be broken');
    }
    if (!(entity.open && entity.lock === undefined)) {
      throw new Error('A broken door stands open without a lock');
    }
    entity.damage = damage;
    entity.broken = true;
  }

  defOf(entity: BlockEntity): FurnitureDef {
    return this.registry.furniture.get(entity.type)!;
  }

  boardingOf(entity: BlockEntity): BoardingDef | undefined {
    return entity.boarding && this.registry.boardings.get(entity.boarding.type);
  }

  /** Whether a protective cover, boards or a panel rather than a curtain, holds the piece shut. */
  boardedUp(entity: BlockEntity): boolean {
    const boarding = this.boardingOf(entity);
    return boarding !== undefined && boarding.curtain === undefined;
  }

  /** Whether the piece hangs a curtain drawn across its opening. */
  curtainClosed(entity: BlockEntity): boolean {
    return this.boardingOf(entity)?.curtain !== undefined && !entity.boarding!.open;
  }

  /**
   * Adds a piece of furniture. A spec whose origin is already claimed is ignored and returns undefined. A moved or
   * removed piece stays away because a column is furnished once (`packages/engine/src/game/session.ts`, `rolledColumns`), not
   * because of this claim.
   */
  add(spec: EntitySpec): BlockEntity | undefined {
    const entity = this.addWithUid(spec, this.nextUid, spec.pos);
    if (entity) {
      this.nextUid += 1;
      if (spec.boarding) {
        this.restoreBoarding(entity, spec.boarding);
      }
      // A new piece is a change to where pieces stand, so a powered one built in play is wired from this instant.
      this.changeParts(entity, () => undefined);
    }
    return entity;
  }

  private addWithUid(
    spec: EntitySpec & { carried?: true; floorLocked?: true },
    uid: number,
    originAt: Readonly<Vec3>,
  ): BlockEntity | undefined {
    const origin = key(...originAt);
    if (this.byOrigin.has(origin)) {
      return undefined;
    }
    const def = this.registry.furniture.get(spec.type);
    if (!def) {
      throw new Error(`content does not define furniture "${spec.type}"`);
    }
    if (def.corpse) {
      throw new Error('Dead people belong to saved body records');
    }
    const window = this.createWindow(spec, def);
    const entity: BlockEntity = {
      uid,
      type: spec.type,
      origin: [...originAt],
      pos: [...spec.pos],
      size: [...spec.size],
      facing: spec.facing,
      ...(spec.tip ? { tip: spec.tip } : {}),
      carried: spec.carried === true,
      ...(spec.floorLocked ? { floorLocked: true as const } : {}),
      ...(spec.fixed ? { fixed: true as const } : {}),
      searched: false,
      open: false,
      window,
      damage: initialFrameDamage(spec, def),
    };
    if (spec.lock) {
      if (!(def.door && spec.lock.id) || typeof spec.lock.locked !== 'boolean') {
        throw new Error('Invalid door lock');
      }
      entity.lock = { ...spec.lock };
    }
    if (def.container) {
      entity.pockets = def.container.pockets.map(() => []);
    }
    this.byOrigin.set(origin, entity);
    this.track(entity);
    if (!entity.carried) {
      this.occupy(entity, true);
    }
    this.version += 1;
    this.standingChanged(entity);
    return entity;
  }

  private createWindow(spec: EntitySpec, def: FurnitureDef): WindowState | undefined {
    if (!def.window) {
      return undefined;
    }
    if (
      spec.tip !== undefined ||
      !spec.size.every((extent, axis) => extent === rotatedSize(def.size, rotationOf(spec))[axis])
    ) {
      throw new Error('Invalid window aperture geometry');
    }
    const initial = spec.initialCondition;
    const missing = initial ? initial.value < initial.paneThreshold : def.window.initialPane === 'missing';
    return {
      open: false,
      latched: def.window.initialLatched,
      pane: missing ? 'missing' : 'intact',
      damage: missing ? def.window.breakForce : (1 - (initial?.value ?? 1)) * def.window.breakForce,
      frameRemnants: missing,
    };
  }

  private occupy(entity: BlockEntity, filled: boolean): void {
    const cells = this.inDoorway(entity) ? this.doorways : this.cells;
    for (const pos of placementCells(entity)) {
      const cell = key(...pos);
      if (filled) {
        this.hold(cells, cell, entity);
      } else if (cells.get(cell) === entity) {
        cells.delete(cell);
        this.occupied.remove(...pos);
      }
    }
    this.index(entity, filled);
  }

  /** Stores an entity under a cell of `cells` or `doorways`, keeping `occupied` to what the two hold. */
  private hold(stored: Map<string, BlockEntity>, cell: string, entity: BlockEntity): void {
    if (!stored.has(cell)) {
      this.occupied.add(...cellOf(cell));
    }
    stored.set(cell, entity);
  }

  /**
   * An upright door that swings out of its cells: open, they are a passage, which a piece may barricade. A body
   * door's panel stays in its cells, and an open hatch is a drop, so both keep their cells to themselves.
   */
  private inDoorway(entity: BlockEntity): boolean {
    const def = this.defOf(entity);
    return def.window !== undefined || (def.door !== undefined && !def.door.hatch && !isBodyDoor(def));
  }

  /** Whether a standing piece keeps other pieces out of its cells: everything does but a door open in its doorway. */
  fills(entity: BlockEntity): boolean {
    return entity.window
      ? !entity.window.open && entity.window.pane === 'intact'
      : !(entity.open && this.inDoorway(entity));
  }

  /** Takes a standing piece out of its cells into the player's hands. */
  lift(entity: BlockEntity, floorLocked = false): void {
    if (entity.carried || this.carrying()) {
      throw new Error('Already carrying a block entity');
    }
    const refusal = this.firingRefusal(entity) ?? this.liftRefusal(entity);
    if (refusal) {
      throw new Error(refusal);
    }
    this.changeParts(entity, () => {
      this.occupy(entity, false);
      entity.carried = true;
      // A moved turret aims from nowhere it has looked at, here and in `slide` and `drop`.
      entity.turret = undefined;
      this.held = entity;
      entity.floorLocked = floorLocked ? true : undefined;
    });
    this.version += 1;
    this.standingChanged(entity);
  }

  /** Records a floor-drag step, so canceling a drag leaves the piece there. */
  moveCarried(entity: BlockEntity, pos: Readonly<Vec3>): void {
    if (!entity.carried) {
      throw new Error('Only a carried block entity can move');
    }
    if (entity.pos.every((value, axis) => value === pos[axis])) {
      return;
    }
    entity.pos = [...pos];
    this.version += 1;
  }

  /** Turns and tips the carried piece; its box follows, so fit and the put-down preview read the turned box. */
  orient(entity: BlockEntity, pose: Pose): void {
    if (!entity.carried) {
      throw new Error('Only a carried block entity can be turned');
    }
    entity.size = rotatedSize(this.defOf(entity).size, rotationOf(pose));
    entity.facing = pose.facing;
    entity.tip = pose.tip;
    this.version += 1;
  }

  /** Whether any other piece covers a cell of a box at a corner. */
  covered(pos: Readonly<Vec3>, size: Readonly<Vec3>): boolean {
    return [...placementCells({ pos: [...pos], size: [...size] })].some((cell) => this.filling(...cell) !== undefined);
  }

  /** The standing piece that keeps other pieces out of a cell, if any. */
  filling(x: number, y: number, z: number): BlockEntity | undefined {
    const cell = key(x, y, z);
    const piece = this.cells.get(cell);
    if (piece !== undefined) {
      return piece;
    }
    const door = this.doorways.get(cell);
    return door !== undefined && this.fills(door) ? door : undefined;
  }

  /** The window fitted in a cell, whatever its pane and sash do and whatever stands in its opening. */
  windowAt(x: number, y: number, z: number): BlockEntity | undefined {
    const door = this.doorways.get(key(x, y, z));
    return door?.window ? door : undefined;
  }

  /** Stands the carried piece with its lowest corner at a cell; callers check the world there first. */
  place(entity: BlockEntity, pos: Readonly<Vec3>): void {
    if (!entity.carried || this.covered(pos, entity.size)) {
      throw new Error('Cannot place a block entity there');
    }
    this.changeParts(entity, () => {
      entity.pos = [...pos];
      entity.carried = false;
      this.held = undefined;
      entity.floorLocked = undefined;
      this.occupy(entity, true);
    });
    this.version += 1;
    this.standingChanged(entity);
  }

  /** Reindexes a standing floor step without ever claiming the player's hands. */
  slide(entity: BlockEntity, pos: Readonly<Vec3>): void {
    this.changeParts(entity, () => {
      this.occupy(entity, false);
      entity.pos = [...pos];
      entity.turret = undefined;
      this.occupy(entity, true);
    });
    this.version += 1;
    this.standingChanged(entity);
  }

  /** Moves a standing piece straight down, for a piece whose support was taken. */
  drop(entity: BlockEntity, y: number): void {
    const from = [...entity.pos] as Vec3;
    this.changeParts(entity, () => {
      this.occupy(entity, false);
      entity.pos = [entity.pos[0], y, entity.pos[2]];
      entity.turret = undefined;
      this.occupy(entity, true);
    });
    this.version += 1;
    this.standingChanged(entity);
    this.falls.emit({ kind: 'piece', uid: entity.uid, from, to: [...entity.pos] });
  }

  /**
   * Why a standing piece can't be taken out of the world by itself: it holds items, in its pockets or its housing
   * slots, untouched baseline parts included, a cable or the lead is plugged into it, at either end, or it is a door
   * with a piece barricading its doorway. What rests on it is the mover's to check (`src/core/furnitureMove.ts`, `removalRefusal`). See
   * `packages/deadvox/DESIGN.md`, "Edits persist".
   */
  removalRefusal(entity: BlockEntity): string | undefined {
    const messages = claimed(this.registry.ui, 'interface')!.furnitureMoveMessages;
    const firing = this.firingRefusal(entity);
    if (firing) {
      return firing;
    }
    if (entity.pockets?.some((grid) => grid.length > 0) || this.housingView(entity).some(({ part }) => part)) {
      return messages.holdsItems;
    }
    if (this.holdsCable(entity)) {
      return messages.cabled;
    }
    const barricaded = this.inDoorway(entity) && [...placementCells(entity)].some((pos) => this.cells.has(key(...pos)));
    return barricaded ? messages.barricaded : undefined;
  }

  /**
   * Takes a standing piece out of the world for good. A handle from before a restore throws, since its cells now
   * belong to the restored piece; so does a piece `removalRefusal` refuses.
   */
  remove(entity: BlockEntity): void {
    if (this.byOrigin.get(key(...entity.origin)) !== entity) {
      throw new Error('Cannot remove a block entity that is no longer live');
    }
    if (entity.carried) {
      throw new Error('Cannot remove a carried block entity');
    }
    if (entity.work) {
      throw new Error('Cannot remove a block entity that holds a world job');
    }
    const refusal = this.removalRefusal(entity);
    if (refusal) {
      throw new Error(refusal);
    }
    if (!this.beforeSupportLoss(entity)) {
      throw new Error('Support loss was not admitted');
    }
    this.changeParts(entity, () => this.unlink(entity));
  }

  /**
   * Takes a piece out of the world for good, standing or carried, and its pockets with it. Neither loss can be
   * refused, so the removal refusals don't apply: a ruined piece's caller lays what it held on piles
   * (`src/core/furnitureMove.ts`, `ruinFurniture`; `packages/deadvox/DESIGN.md`, "Edits persist"), and a dead
   * character's carried piece with no room goes with its contents (`packages/deadvox/DESIGN.md`, "Character").
   */
  destroy(entity: BlockEntity): void {
    if (this.byOrigin.get(key(...entity.origin)) !== entity) {
      throw new Error('Only a live block entity can be destroyed');
    }
    if (!this.beforeSupportLoss(entity)) {
      throw new Error('Support loss was not admitted');
    }
    this.changeParts(entity, () => {
      if (entity.carried) {
        entity.carried = false;
        entity.floorLocked = undefined;
        this.held = undefined;
      }
      this.unlink(entity);
    });
  }

  private unlink(entity: BlockEntity): void {
    this.occupy(entity, false);
    this.byOrigin.delete(key(...entity.origin));
    this.plugged.delete(entity);
    this.turrets.delete(entity);
    this.heaters.delete(entity);
    this.processors.delete(entity);
    this.uids.delete(entity.uid);
    this.sequence.delete(entity);
    this.version += 1;
    this.standingChanged(entity);
  }

  /** The entity covering a cell: a piece barricading a doorway, rather than its door. */
  at(x: number, y: number, z: number): BlockEntity | undefined {
    const cell = key(x, y, z);
    return this.cells.get(cell) ?? this.doorways.get(cell);
  }

  /** The door in a cell, even behind a piece barricading its doorway. */
  doorAt(x: number, y: number, z: number): BlockEntity | undefined {
    const cell = key(x, y, z);
    const entity = this.doorways.get(cell) ?? this.cells.get(cell);
    return entity && this.defOf(entity).door ? entity : undefined;
  }

  /** Whether an entity's cell stops movement: closed doors and solid furniture do. */
  blocks(entity: BlockEntity): boolean {
    const def = this.defOf(entity);
    if (entity.window) {
      return true;
    }
    return def.door && !isBodyDoor(def) ? !entity.open : def.solid !== false;
  }

  nonWindowSolid(x: number, y: number, z: number): boolean {
    const entity = this.at(x, y, z);
    return entity !== undefined && !entity.window && this.blocks(entity) && this.partAt(entity, x, y, z);
  }

  isSolid(x: number, y: number, z: number): boolean {
    return this.occupied.mayHold(x, y, z) && this.solidInCell(x, y, z);
  }

  private solidInCell(x: number, y: number, z: number): boolean {
    const cell = key(x, y, z);
    const opening = this.doorways.get(cell);
    const entity = this.cells.get(cell) ?? opening;
    return (
      (entity !== undefined && this.blocks(entity) && this.partAt(entity, x, y, z)) ||
      (opening !== undefined && opening !== entity && this.windowBlocksCell(opening, x, y, z))
    );
  }

  /** Whether the entity covering a cell has a part there: a vehicle's or shaped piece's only where it is drawn. */
  hasPartAt(x: number, y: number, z: number): boolean {
    const entity = this.at(x, y, z);
    return entity !== undefined && this.partAt(entity, x, y, z);
  }

  private partAt(entity: BlockEntity, x: number, y: number, z: number): boolean {
    const def = this.defOf(entity);
    if (entity.window) {
      return this.windowBlocksCell(entity, x, y, z);
    }
    const mask = this.mask(def);
    if (mask === undefined) {
      return true;
    }
    if (entity.pos.every(Number.isInteger)) {
      return mask.has(ownBlock(entity, def.size, [x, y, z]).join(','));
    }
    return this.blockingBoxes(entity).some(
      ({ pos, size }) =>
        pos[0] < x + 1 &&
        pos[0] + size[0] > x &&
        pos[1] < y + 1 &&
        pos[1] + size[1] > y &&
        pos[2] < z + 1 &&
        pos[2] + size[2] > z,
    );
  }

  /** A fitted opening with collision in this cell, even behind furniture in its doorway. */
  windowCollisionAt(x: number, y: number, z: number): BlockEntity | undefined {
    const entity = this.doorways.get(key(x, y, z));
    return entity?.window && this.windowBlocksCell(entity, x, y, z) ? entity : undefined;
  }

  /**
   * Whether any window's own box reaches a box of blocks grown by `margin` on every side, so a caller scanning
   * cells can skip clean areas without walking them (#1957). The answer is conservative: a window whose box overlaps
   * may still block no cell in the box, while a window the cell scan would find always overlaps, because its cell
   * lies inside its box. Derived from the standing pieces, so it rebuilds only when `standing` moves, not when a
   * sash turns.
   */
  windowNear(low: Readonly<Vec3>, high: Readonly<Vec3>, margin = 0): boolean {
    if (this.windowIndexAt !== this.standing) {
      this.rebuildWindowColumns();
    }
    const grown = (point: Readonly<Vec3>, by: number) => point.map((value) => value + by) as Vec3;
    for (const entity of this.windowColumns.across(boxColumns(grown(low, -margin), grown(high, margin), CHUNK))) {
      if (this.windowOverlaps(entity, low, high, margin)) {
        return true;
      }
    }
    return false;
  }

  private rebuildWindowColumns(): void {
    this.windowColumns = new ColumnIndex(
      [...this.all].filter(({ window }) => window),
      pieceColumns,
    );
    this.windowIndexAt = this.standing;
  }

  private windowOverlaps(entity: BlockEntity, low: Readonly<Vec3>, high: Readonly<Vec3>, margin: number): boolean {
    return (
      entity.pos[0] < high[0] + margin &&
      entity.pos[0] + entity.size[0] > low[0] - margin &&
      entity.pos[1] < high[1] + margin &&
      entity.pos[1] + entity.size[1] > low[1] - margin &&
      entity.pos[2] < high[2] + margin &&
      entity.pos[2] + entity.size[2] > low[2] - margin
    );
  }

  private windowBlocksCell(entity: BlockEntity, x: number, y: number, z: number): boolean {
    const state = entity.window;
    const spec = this.defOf(entity).window;
    if (!(state && spec)) {
      return false;
    }
    const alongX = entity.facing === 'n' || entity.facing === 's';
    const across = (alongX ? x : z) - entity.pos[alongX ? 0 : 2];
    const up = y - entity.pos[1];
    const width = entity.size[alongX ? 0 : 2];
    const rim = spec.frameWidthBlocks + (state.open ? 0 : spec.sashWidthBlocks);
    return (
      this.windowShut(entity) || across < rim || across + 1 > width - rim || up < rim || up + 1 > entity.size[1] - rim
    );
  }

  /** Whether nothing passes a window's aperture: boards cover it, or its sash is closed over an unbroken pane. */
  private windowShut(entity: BlockEntity): boolean {
    return this.boardedUp(entity) || (entity.window?.open === false && entity.window.pane === 'intact');
  }

  /**
   * Whether a cell lies in a window whose aperture is not shut. `isSolid` still counts the frame's whole cells for
   * bodies, which `apertureShapes` measure against the real frame; a line or a point is stopped by that frame's own
   * boxes (`windowBoxesIn`), not by the cells around them.
   */
  windowOpenAt(x: number, y: number, z: number): boolean {
    const entity = this.doorways.get(key(x, y, z));
    return entity?.window !== undefined && !this.windowShut(entity);
  }

  /**
   * The boxes, in blocks, that a window not shut fills where it is drawn: its frame, its sash and a swung pane, which
   * reaches out of the window's own cells. A shut window is solid whole cells instead (`isSolid`), and a curtain stops
   * sight and light, never a body or a shot. A turned box is bounded by its axis-aligned envelope.
   */
  windowBoxesIn(low: Readonly<Vec3>, high: Readonly<Vec3>): readonly WorldBox[] {
    if (this.windowIndexAt !== this.standing) {
      this.rebuildWindowColumns();
    }
    const found: WorldBox[] = [];
    const reach = this.windowReach();
    const grown = (point: Readonly<Vec3>, by: number) => point.map((value) => value + by) as Vec3;
    for (const entity of this.windowColumns.across(boxColumns(grown(low, -reach), grown(high, reach), CHUNK))) {
      for (const box of this.windowSolidBoxes(entity)) {
        if (box.min.every((value, axis) => value < high[axis]! && box.max[axis]! > low[axis]!)) {
          found.push(box);
        }
      }
    }
    return found;
  }

  /** The furthest, in blocks, that any window's swung pane reaches past its own cells. */
  private windowReach(): number {
    this.swing ??= Math.max(0, ...[...this.registry.furniture.values()].flatMap((def) => (def.window ? def.size : [])));
    return this.swing;
  }

  private windowSolidBoxes(entity: BlockEntity): readonly WorldBox[] {
    if (this.windowShut(entity)) {
      return [];
    }
    const cached = this.windowSolids.get(entity);
    if (cached?.version === this.version) {
      return cached.boxes;
    }
    const definition = this.defOf(entity);
    const boxes = windowParts(entity, definition, 1, this.boardingOf(entity))
      .filter(({ kind }) => kind !== 'curtain')
      .map(({ box }): WorldBox => {
        const c = Math.cos(box.rotationY);
        const s = Math.sin(box.rotationY);
        const center: Vec3 = [
          box.pivot[0] + c * box.center[0] + s * box.center[2],
          box.pivot[1] + box.center[1],
          box.pivot[2] - s * box.center[0] + c * box.center[2],
        ];
        const half: Vec3 = [
          (Math.abs(c) * box.size[0] + Math.abs(s) * box.size[2]) / 2,
          box.size[1] / 2,
          (Math.abs(s) * box.size[0] + Math.abs(c) * box.size[2]) / 2,
        ];
        return {
          min: center.map((value, axis) => value - half[axis]!) as Vec3,
          max: center.map((value, axis) => value + half[axis]!) as Vec3,
        };
      });
    this.windowSolids.set(entity, { version: this.version, boxes });
    return boxes;
  }

  private nonWindowBlocks(entity: BlockEntity | undefined): boolean {
    return entity !== undefined && !entity.window && this.blocks(entity);
  }

  private stopsSight(entity: BlockEntity | undefined): boolean {
    return this.nonWindowBlocks(entity) && !this.defOf(entity!).seeThrough;
  }

  obstructs(x: number, y: number, z: number, _channel: 'sight' | 'light'): boolean {
    if (this.windowLightAt !== this.standing) {
      this.rebuildWindowLight();
    }
    return (
      (this.windowLightOccupied.mayHold(x, y, z) || this.occupied.mayHold(x, y, z)) && this.obstructsInCell(x, y, z)
    );
  }

  private rebuildWindowLight(): void {
    this.windowLightCells.clear();
    this.windowLightOccupied.clear();
    for (const entity of this.all) {
      if (entity.window) {
        for (const { pos } of this.lightBlockingBoxes(entity)) {
          const cell = key(...pos);
          if (!this.windowLightCells.has(cell)) {
            this.windowLightCells.add(cell);
            this.windowLightOccupied.add(...pos);
          }
        }
      }
    }
    this.windowLightAt = this.standing;
  }

  private obstructsInCell(x: number, y: number, z: number): boolean {
    const cell = key(x, y, z);
    if (this.windowLightCells.has(cell)) {
      return true;
    }
    const piece = this.cells.get(cell);
    const doorway = this.doorways.get(cell);
    const entity = piece ?? doorway;
    // The covering piece owns the shape test even when the doorway behind it supplies the obstruction.
    return (this.stopsSight(piece) || this.stopsSight(doorway)) && entity !== undefined && this.partAt(entity, x, y, z);
  }

  lightBlockingBoxes(entity: BlockEntity): readonly BlockingBox[] {
    if (this.defOf(entity).seeThrough) {
      return [];
    }
    if (!entity.window) {
      return this.blockingBoxes(entity);
    }
    const cells = new Map<string, BlockingBox>();
    for (const { kind, box } of windowParts(entity, this.defOf(entity), 1, this.boardingOf(entity))) {
      if (kind === 'pane') {
        continue;
      }
      const c = Math.cos(box.rotationY);
      const s = Math.sin(box.rotationY);
      const center: Vec3 = [
        box.pivot[0] + c * box.center[0] + s * box.center[2],
        box.pivot[1] + box.center[1],
        box.pivot[2] - s * box.center[0] + c * box.center[2],
      ];
      const size: Vec3 = [
        Math.abs(c) * box.size[0] + Math.abs(s) * box.size[2],
        box.size[1],
        Math.abs(s) * box.size[0] + Math.abs(c) * box.size[2],
      ];
      const low = center.map((value, axis) => Math.floor(value - size[axis]! / 2 + 1e-9));
      const high = center.map((value, axis) => Math.ceil(value + size[axis]! / 2 - 1e-9));
      for (let x = low[0]!; x < high[0]!; x++) {
        for (let y = low[1]!; y < high[1]!; y++) {
          for (let z = low[2]!; z < high[2]!; z++) {
            cells.set(key(x, y, z), { pos: [x, y, z], size: [1, 1, 1] });
          }
        }
      }
    }
    return [...cells.values()];
  }

  /** Grid consumers stay conservative; fitted-aperture body clearance follows its thin rails instead. */
  blockingBoxes(entity: BlockEntity): readonly BlockingBox[] {
    const pose = poseKey(entity);
    const cached = this.boxes.get(entity);
    if (cached?.pose === pose) {
      return cached.boxes;
    }
    const boxes = this.blockingBoxesOf(entity);
    this.boxes.set(entity, { pose, boxes });
    return boxes;
  }

  private blockingBoxesOf(entity: BlockEntity): readonly BlockingBox[] {
    if (!this.blocks(entity)) {
      return [];
    }
    const def = this.defOf(entity);
    if (entity.window) {
      return [...placementCells(entity)]
        .filter(([x, y, z]) => this.windowBlocksCell(entity, x, y, z))
        .map((pos) => ({ pos, size: [1, 1, 1] as Vec3 }));
    }
    const mask = this.mask(def);
    if (mask === undefined) {
      return [{ pos: [...entity.pos], size: [...entity.size] }];
    }
    return [...mask].map((block) => ({
      pos: worldCell(entity, def.size, block.split(',').map(Number) as Vec3),
      size: [1, 1, 1],
    }));
  }

  private mask(def: FurnitureDef): ReadonlySet<string> | undefined {
    let mask = this.masks.get(def);
    if (mask === undefined) {
      const blocks = drawnBlocks(def);
      if (blocks === undefined) {
        return undefined;
      }
      mask = new Set(blocks.map((block) => block.join(',')));
      this.masks.set(def, mask);
    }
    return mask;
  }

  /** Whether a body's box overlaps any cell occupied by an entity. */
  bodyIntersects(entity: BlockEntity, body: Body): boolean {
    return !entity.carried && boxIntersectsBody(entity.pos, entity.size, body);
  }

  /**
   * Close an open door only when no body, piece or vehicle is where it shuts. `vehicleIn` answers for each box of
   * cells the shut door stops things with.
   */
  closeDoor(
    entity: BlockEntity,
    player: Body | undefined,
    otherBodies: Iterable<Body>,
    vehicleIn: (box: BlockingBox) => boolean,
  ): 'player' | 'other' | 'vehicle' | undefined {
    if (!(this.defOf(entity).door && entity.open) || entity.broken) {
      return undefined;
    }
    const blocker = bodyInTheWay((body) => this.bodyIntersects(entity, body), player, otherBodies);
    if (blocker) {
      return blocker;
    }
    if (this.inDoorway(entity) && this.covered(entity.pos, entity.size)) {
      return 'other';
    }
    if (this.blockingBoxesOf({ ...entity, open: false }).some(vehicleIn)) {
      return 'vehicle';
    }
    this.setOpen(entity, false);
    return undefined;
  }

  windowRefusal(entity: BlockEntity, operation: WindowOperation, from: Vec3): string | undefined {
    const state = entity.window;
    const spec = this.defOf(entity).window;
    if (!(state && spec)) {
      return coreMessage(this.registry, 'notWindow');
    }
    if (operation === 'openCurtain' || operation === 'closeCurtain') {
      return this.curtainRefusal(entity, operation);
    }
    if (operation === 'open') {
      if (state.open) {
        return coreMessage(this.registry, 'alreadyOpen');
      }
      if (this.boardedUp(entity)) {
        return coreMessage(this.registry, 'boardedUp');
      }
      return state.latched ? coreMessage(this.registry, 'windowLatched') : undefined;
    }
    if (operation === 'close') {
      return state.open ? undefined : coreMessage(this.registry, 'alreadyClosed');
    }
    return this.windowLatchRefusal(entity, operation, from);
  }

  private curtainRefusal(entity: BlockEntity, operation: 'openCurtain' | 'closeCurtain'): string | undefined {
    if (!this.boardingOf(entity)?.curtain) {
      return coreMessage(this.registry, 'noCurtain');
    }
    return this.curtainClosed(entity) === (operation === 'closeCurtain')
      ? coreMessage(this.registry, operation === 'openCurtain' ? 'alreadyOpen' : 'alreadyClosed')
      : undefined;
  }

  private windowLatchRefusal(entity: BlockEntity, operation: 'latch' | 'unlatch', from: Vec3): string | undefined {
    const state = entity.window!;
    const spec = this.defOf(entity).window!;
    if (this.sideOf(entity, from) !== spec.inside && state.pane === 'intact') {
      return coreMessage(this.registry, 'windowLatchInside');
    }
    if (state.open) {
      return coreMessage(this.registry, 'windowOpen');
    }
    return state.latched === (operation === 'latch')
      ? coreMessage(this.registry, operation === 'latch' ? 'windowLatched' : 'windowUnlatched')
      : undefined;
  }

  /** A curtain opens and closes through whatever stands in the opening, since it never stops a body. */
  operateWindow(
    entity: BlockEntity,
    operation: WindowOperation,
    from: Vec3,
    bodies: Iterable<Body>,
  ): string | undefined {
    const reason = this.useRefusal(entity) ?? this.windowRefusal(entity, operation, from);
    if (reason) {
      return reason;
    }
    if (operation === 'openCurtain' || operation === 'closeCurtain') {
      const { side, type } = entity.boarding!;
      entity.boarding = { side, type, ...(operation === 'openCurtain' ? { open: true as const } : {}) };
      this.version += 1;
      this.standingChanged(entity);
      return undefined;
    }
    if (
      operation === 'close' &&
      ([...bodies].some((body) => this.bodyIntersects(entity, body)) ||
        [...placementCells(entity)].some((pos) => this.cells.has(key(...pos))))
    ) {
      return coreMessage(this.registry, 'windowOccupied');
    }
    const state = entity.window!;
    if (operation === 'open' || operation === 'close') {
      state.open = operation === 'open';
    } else {
      state.latched = operation === 'latch';
    }
    this.version += 1;
    this.standingChanged(entity);
    return undefined;
  }

  hitWindowPane(entity: BlockEntity, hit: DestructibleHit): ReturnType<typeof resolveDestructibleHit> | undefined {
    const state = entity.window;
    const spec = this.defOf(entity).window;
    if (!(this.stands(entity) && state && spec && state.pane === 'intact')) {
      return undefined;
    }
    const result = resolveDestructibleHit(state.damage, hit, spec);
    state.damage = result.damage;
    if (result.outcome === 'broken') {
      state.pane = 'missing';
      state.frameRemnants = true;
    }
    this.version += 1;
    this.standingChanged(entity);
    return result;
  }

  /** Native eligibility shared by options and effects; key ids come from held definitions. */
  doorRefusal(entity: BlockEntity, operation: DoorOperation, keys: readonly string[], from?: Vec3): string | undefined {
    const { door } = this.defOf(entity);
    if (!door) {
      return coreMessage(this.registry, 'notDoor');
    }
    switch (operation) {
      case 'open':
        return this.openRefusal(entity, door, from);
      case 'close':
        return this.closeRefusal(entity);
      case 'bar':
        return (
          this.barRefusal(entity) ??
          (entity.open
            ? coreMessage(this.registry, 'barDoorOpen')
            : entity.bar && coreMessage(this.registry, 'alreadyBarred'))
        );
      case 'unbar':
        return this.unbarRefusal(entity, from);
      default:
        return this.lockRefusal(entity, operation === 'lock', keys);
    }
  }

  private openRefusal(
    entity: BlockEntity,
    door: NonNullable<FurnitureDef['door']>,
    from: Vec3 | undefined,
  ): string | undefined {
    if (entity.open) {
      return coreMessage(this.registry, 'alreadyOpen');
    }
    if (entity.boarding) {
      return coreMessage(this.registry, 'boardedUp');
    }
    if (entity.bar && from) {
      return this.sideOf(entity, from) === entity.bar.side
        ? coreMessage(this.registry, 'liftBarFirst')
        : coreMessage(this.registry, 'barredOtherSide');
    }
    if (door.hatch && this.lyingOn(entity)) {
      return claimed(this.registry.ui, 'interface')!.furnitureMoveMessages.hatchCovered;
    }
    return entity.lock?.locked ? coreMessage(this.registry, 'locked') : undefined;
  }

  private unbarRefusal(entity: BlockEntity, from: Vec3 | undefined): string | undefined {
    if (!entity.bar) {
      return coreMessage(this.registry, 'notBarred');
    }
    return from && this.sideOf(entity, from) === entity.bar.side
      ? undefined
      : coreMessage(this.registry, 'barredOtherSide');
  }

  /** Why a door can't hold a bar at all, open or shut: a hatch, a cabinet's front, a broken or boarded-up leaf. */
  private barRefusal(entity: BlockEntity): string | undefined {
    if (!boardableDoor(this.defOf(entity))) {
      return coreMessage(this.registry, 'cantBar');
    }
    if (entity.broken) {
      return coreMessage(this.registry, 'broken');
    }
    return entity.boarding ? coreMessage(this.registry, 'boardedUp') : undefined;
  }

  /**
   * Why a cover of a `boardings` type can't go on this piece now: not the opening it fits, broken, barred, covered
   * already, or, for a protective cover, an open window, whose sash its boards would nail open. Door boards hang on the
   * leaf, so an open door can take them and they swing with it.
   */
  boardingRefusal(entity: BlockEntity, type: string): Refusal | undefined {
    const boarding = this.registry.boardings.get(type);
    if (!boarding) {
      throw new Error(`Unknown boarding "${type}"`);
    }
    if (!boardingFits(this.defOf(entity), boarding)) {
      return coreRefusal(this.registry, 'cantBoard');
    }
    if (entity.broken) {
      return coreRefusal(this.registry, 'broken');
    }
    if (entity.boarding) {
      return coreRefusal(this.registry, 'alreadyBoarded');
    }
    if (entity.window?.open && !boarding.curtain) {
      return coreRefusal(this.registry, 'windowOpen');
    }
    return entity.bar ? coreRefusal(this.registry, 'liftBarFirst') : undefined;
  }

  /** Removes matching boarding from a door or window, keeping its host and all other state intact. */
  unboard(entity: BlockEntity, type: string): boolean {
    if (entity.boarding?.type !== type) {
      return false;
    }
    entity.boarding = undefined;
    this.version += 1;
    this.standingChanged(entity);
    return true;
  }

  /** Attaches a cover on one face of a door or window; that face controls its look, and a curtain starts closed. */
  board(entity: BlockEntity, side: DoorSide, type: string): Refusal | undefined {
    const reason = this.boardingRefusal(entity, type);
    if (reason) {
      return reason;
    }
    this.attachBoarding(entity, side, type);
    return undefined;
  }

  /** Placement has already admitted this cover; publishing must not run a second check. */
  attachBoarding(entity: BlockEntity, side: DoorSide, type: string): void {
    entity.boarding = { side, type };
    this.version += 1;
    this.standingChanged(entity);
  }

  private closeRefusal(entity: BlockEntity): string | undefined {
    if (entity.broken) {
      return coreMessage(this.registry, 'broken');
    }
    return entity.open ? undefined : coreMessage(this.registry, 'alreadyClosed');
  }

  /** Whether a piece lies on the cells just above a hatch, where its lid would swing. */
  private lyingOn(hatch: BlockEntity): boolean {
    const above: Vec3 = [hatch.pos[0], hatch.pos[1] + hatch.size[1], hatch.pos[2]];
    return this.covered(above, [hatch.size[0], 1, hatch.size[2]]);
  }

  /** Which face of a door a point is on: the facing side is the front. Placement picking asks it for the side facing the builder. */
  sideOf(entity: BlockEntity, point: Vec3): 'front' | 'back' {
    const alongX = entity.facing === 'e' || entity.facing === 'w';
    const axis = alongX ? 0 : 2;
    const offset = point[axis]! - (entity.pos[axis]! + entity.size[axis]! / 2);
    return offset * FACE_OUTWARD[entity.facing] >= 0 ? 'front' : 'back';
  }

  private lockRefusal(entity: BlockEntity, locked: boolean, keys: readonly string[]): string | undefined {
    if (!entity.lock) {
      return coreMessage(this.registry, 'noLock');
    }
    if (entity.open) {
      return coreMessage(this.registry, 'doorOpen');
    }
    if (keys.length === 0) {
      return coreMessage(this.registry, 'noKey');
    }
    if (!keys.includes(entity.lock.id)) {
      return coreMessage(this.registry, 'wrongKey');
    }
    return entity.lock.locked === locked
      ? coreMessage(this.registry, locked ? 'alreadyLocked' : 'alreadyUnlocked')
      : undefined;
  }

  /** Use closeDoor for a gameplay close, which also checks occupying bodies. */
  setOpen(entity: BlockEntity, open: boolean): string | undefined {
    const reason = open ? this.doorRefusal(entity, 'open', []) : entity.broken && this.doorRefusal(entity, 'close', []);
    if (reason) {
      return reason;
    }
    entity.open = open;
    this.version += 1;
    this.standingChanged(entity);
    return undefined;
  }

  setLocked(entity: BlockEntity, locked: boolean, keys: readonly string[]): string | undefined {
    const reason = this.doorRefusal(entity, locked ? 'lock' : 'unlock', keys);
    if (reason) {
      return reason;
    }
    entity.lock!.locked = locked;
    this.version += 1;
    return undefined;
  }

  /** Drops a bar of item type `item` across a shut door on the side `from` stands on. */
  setBar(entity: BlockEntity, from: Vec3, item: string): string | undefined {
    const reason = this.doorRefusal(entity, 'bar', [], from);
    if (reason) {
      return reason;
    }
    entity.bar = { side: this.sideOf(entity, from), item };
    this.version += 1;
    this.standingChanged(entity);
    return undefined;
  }

  /** Lifts the bar from its own side; returns the bar's item type, or why not. */
  liftBar(entity: BlockEntity, from: Vec3): { item: string } | { reason: string } {
    const reason = this.doorRefusal(entity, 'unbar', [], from);
    if (reason) {
      return { reason };
    }
    const { item } = entity.bar!;
    entity.bar = undefined;
    this.version += 1;
    this.standingChanged(entity);
    return { item };
  }

  /** Prying destroys a closed padlock; the door remains unlocked and cannot be relocked. */
  breakLock(entity: BlockEntity): string | undefined {
    if (!(this.defOf(entity).door && entity.lock?.locked)) {
      return coreMessage(this.registry, 'noPadlock');
    }
    if (entity.open) {
      return coreMessage(this.registry, 'doorOpen');
    }
    entity.lock = undefined;
    this.version += 1;
    return undefined;
  }

  /** A piece that stops movement and a body's box overlaps, such as the door or crate an actor presses against. */
  pieceTouching(body: Body): BlockEntity | undefined {
    const halfDepth = body.halfDepth ?? body.halfWidth;
    const [px, py, pz] = body.pos;
    for (let x = Math.floor(px - body.halfWidth); x <= Math.floor(px + body.halfWidth); x++) {
      for (let y = Math.floor(py); y <= Math.floor(py + body.height); y++) {
        for (let z = Math.floor(pz - halfDepth); z <= Math.floor(pz + halfDepth); z++) {
          if (this.isSolid(x, y, z) && bodyOverlapsBlock(body, [x, y, z])) {
            return this.at(x, y, z);
          }
        }
      }
    }
    return undefined;
  }

  /** A leaf that blows can break: an upright door or a hatch, not a cabinet's front, whose body stays standing. */
  breachable(entity: BlockEntity): boolean {
    const def = this.defOf(entity);
    return def.door !== undefined && !isBodyDoor(def);
  }

  /** Whether a piece stands to be damaged: a carried piece is out of the world, and an open leaf is a gap. */
  private struck(entity: BlockEntity, surface?: 'leaf'): boolean {
    return surface === 'leaf' && this.breachable(entity)
      ? !(entity.carried || entity.broken)
      : !(entity.carried || (this.breachable(entity) && entity.open));
  }

  /**
   * How many of its material's damage looks a piece has reached, 0 when none; a view redraws a piece when this
   * changes, not on every blow (`FurnitureMeshes.damageLook`).
   */
  wearOf(entity: BlockEntity): number {
    const { material, breach } = this.defOf(entity);
    const steps = this.registry.furnitureMaterials.get(material)?.damaged;
    if (!(steps && entity.damage)) {
      return 0;
    }
    const fraction = entity.damage / breach.durability;
    return steps.filter((step) => step.from <= fraction).length;
  }

  /**
   * Worldgen's way to place a piece already worn: sets its damage to a share of its durability. The share stays below
   * 1 because a ruined piece is gone, and worldgen never places one.
   */
  wear(entity: BlockEntity, share: number): void {
    if (!(Number.isFinite(share) && share >= 0 && share < 1)) {
      throw new Error('Worn share must be at least 0 and below 1');
    }
    const worn = this.wearOf(entity);
    entity.damage = share === 0 ? undefined : share * this.defOf(entity).breach.durability;
    this.version += 1;
    if (this.wearOf(entity) !== worn) {
      this.standingChanged(entity);
    }
  }

  /** The share of its durability a piece has left, from 1 intact to 0 broken; derived from damage, never stored. */
  conditionOf(entity: BlockEntity): number {
    return entity.broken ? 0 : Math.max(0, 1 - (entity.damage ?? 0) / this.defOf(entity).breach.durability);
  }

  /** The damage left after a repair of `amount` damage points, held at the repair's condition `ceiling`. */
  private repairedDamage(entity: BlockEntity, amount: number, ceiling: number): number {
    const { durability } = this.defOf(entity).breach;
    const damage = entity.damage ?? 0;
    return Math.min(damage, Math.max(damageAtCondition(ceiling, durability), damage - amount));
  }

  /** The condition a repair of `amount` damage points would leave, as `repair` applies it. */
  conditionAfterRepair(entity: BlockEntity, amount: number, ceiling: number): number {
    return entity.broken
      ? 0
      : Math.max(0, 1 - this.repairedDamage(entity, amount, ceiling) / this.defOf(entity).breach.durability);
  }

  canRepair(entity: BlockEntity, amount: number, ceiling: number): boolean {
    if (
      !(Number.isFinite(amount) && amount > 0) ||
      this.byUid(entity.uid) !== entity ||
      entity.carried ||
      entity.broken
    ) {
      return false;
    }
    const damage = entity.damage ?? 0;
    if (!(damage > 0 && damage < this.defOf(entity).breach.durability)) {
      return false;
    }
    return this.repairedDamage(entity, amount, ceiling) < damage;
  }

  repair(entity: BlockEntity, amount: number, ceiling: number): boolean {
    if (!this.canRepair(entity, amount, ceiling)) {
      return false;
    }
    const remaining = this.repairedDamage(entity, amount, ceiling);
    const worn = this.wearOf(entity);
    entity.damage = remaining === 0 ? undefined : remaining;
    this.version += 1;
    if (this.wearOf(entity) !== worn) {
      this.standingChanged(entity);
    }
    return true;
  }

  /**
   * One blow against a standing piece, an actor's bash or a player's strike alike; an open leaf is a gap, not a
   * target. Its material's resistance to the blow's kind reduces it first, as a terrain cell's does
   * (`src/core/blow.ts`, `strengthPast`). A blow below the piece's minimum strength leaves no mark, so waiting never
   * lets a weak attacker through; stronger blows add their strength until it reaches the durability, which ruins the
   * piece (`ruin`).
   */
  bash(entity: BlockEntity, blow: Blow, surface?: 'leaf'): BashOutcome | undefined {
    const { breach, material } = this.defOf(entity);
    if (!this.struck(entity, surface)) {
      return undefined;
    }
    const hit = resolveDestructibleHit(
      entity.damage ?? 0,
      { force: strengthPast(blow, this.registry.furnitureMaterials.get(material)!.resistance), continuation: 0 },
      { minimumForce: breach.minimumStrength, breakForce: breach.durability, forceTaken: breach.durability },
    );
    if (hit.outcome === 'resisted') {
      return 'resisted';
    }
    if (hit.damage >= breach.durability) {
      return this.ruin(entity, surface);
    }
    const worn = this.wearOf(entity);
    entity.damage = hit.damage;
    this.version += 1;
    if (this.wearOf(entity) !== worn) {
      this.standingChanged(entity);
    }
    return 'damaged';
  }

  /**
   * Takes a standing piece to its whole durability with no blow, for a ruin decided before any blow lands (authored
   * state, a load rule), so no resistance tuning can undo it. A broken leaf stands open and its lock and bar are gone,
   * so the breach is one-way, as forcing is. Any other piece is ruined, its damage set to its durability, and the
   * caller destroys it at once (`src/core/furnitureMove.ts`, `ruinFurniture`). Where that finds no room the piece
   * stands at full damage, and the next blow that lands ruins it again.
   */
  ruin(entity: BlockEntity, surface?: 'leaf'): 'broken' | 'ruined' | undefined {
    if (!this.struck(entity, surface)) {
      return undefined;
    }
    if (this.breachable(entity) && !this.beforeSupportLoss(entity, 'leaf')) {
      return undefined;
    }
    this.version += 1;
    if (!this.breachable(entity)) {
      // A ruined housing produces nothing, even while its drops have no room and it stands.
      this.changeParts(entity, () => {
        entity.damage = this.defOf(entity).breach.durability;
      });
      // A `standing` step even if its look holds: a ruined piece stops conducting (`src/core/fenceRun.ts`).
      this.standingChanged(entity);
      return 'ruined';
    }
    entity.damage = undefined;
    entity.broken = true;
    entity.lock = undefined;
    entity.bar = undefined;
    entity.open = true;
    this.standingChanged(entity);
    return 'broken';
  }

  /** Sets or clears the world job a standing piece holds, for the item tree's owner (`src/core/inventory.ts`, `Inventory`). */
  hostWork(entity: BlockEntity, work: Item | undefined): void {
    if (work && (this.byUid(entity.uid) !== entity || entity.carried || entity.work)) {
      throw new Error('Only a live standing block entity with no job can hold one');
    }
    // A job on a piece is its service window (`packages/deadvox/docs/holdout.md`, "Supplies and progression").
    this.changeParts(entity, () => {
      entity.work = work;
    });
    this.version += 1;
  }

  /** A fired processor stays where it stands, whole, until its batch is over. */
  firingRefusal(entity: BlockEntity): string | undefined {
    return entity.process ? claimed(this.registry.ui, 'interface')!.furnitureMoveMessages.firing : undefined;
  }

  /** Why no world job may lie on this piece: a save holds no piece with both a job and a firing. */
  jobRefusal(entity: BlockEntity, asking?: Item): string | undefined {
    return this.firingRefusal(entity) ?? this.useRefusal(entity, asking);
  }

  /**
   * Why a piece can't be used now: a world job on it, running or paused, holds it, so another use can't take the
   * target from under the job (`packages/deadvox/DESIGN.md`, "Edits persist"). Only that job's own work item may still
   * use it. Every use path that refuses a missing piece asks.
   */
  useRefusal(entity: BlockEntity, asking?: Item): string | undefined {
    return entity.work !== undefined && entity.work !== asking
      ? claimed(this.registry.ui, 'interface')!.furnitureMoveMessages.reserved
      : undefined;
  }

  markSearched(entity: BlockEntity): void {
    entity.searched = true;
    this.version += 1;
  }

  /** Blocks from a point to the nearest point of an entity's box. */
  distance(entity: BlockEntity, point: Vec3): number {
    const d = point.map((v, i) => {
      const lo = entity.pos[i]!;
      const hi = lo + entity.size[i]!;
      return v < lo ? lo - v : Math.max(0, v - hi);
    });
    return Math.hypot(...d);
  }
}
