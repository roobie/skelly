import type { ContinuousSound, LightPlace } from './actorSense.ts';
import { BatteryChargers, type ChargerEndpoint } from './batteryChargers.ts';
import type { BlockEntity, EntitySpec } from './blockEntities.ts';
import { claimed } from './capabilities.ts';
import type { ClockSettings } from './clock.ts';
import { ColumnIndex, envelopeColumns } from './columnIndex.ts';
import { batteryCharge } from './consumable.ts';
import type { Registry } from './content.ts';
import { toChunk, type Vec3 } from './coords.ts';
import { coreMessage } from './coreText.ts';
import type { DayCycle } from './dayPhase.ts';
import type { FurniturePart } from './furniturePick.ts';
import { requirementFailures } from './housing.ts';
import type { Inventory, Target } from './inventory.ts';
import { type ConditionBand, conditionBand, type Item } from './items.ts';
import { takeBackTarget } from './options.ts';
import { type Rotation, rotatedPoint, rotatedSize, rotationOf } from './orientation.ts';
import { type PowerDeviceState, type PowerLink, PowerNetwork, type PowerState } from './power.ts';
import { exactUnits, POWER_UNITS, type PowerDeviceDef } from './powerContent.ts';
import { CHARGER_START_PART, facePoint, POWER_SWITCH_PART } from './powerInstruments.ts';
import type { SoundId } from './soundEvents.ts';
import { type Placement, placedPieces, placementBounds } from './templates.ts';
import type { SimTimestamp } from './time.ts';

export interface PlacedPowerDevice {
  readonly type: string;
  readonly pos: Vec3;
  /** The originating grid, even when another placement encloses the piece. */
  readonly grid: string;
  readonly entitySpec?: EntitySpec;
  /** A battery's stored energy when a new game starts, as a share of its capacity. */
  readonly stored?: number;
  /** Its placement is not wired, so no grid reaches it while it stands as placed. */
  readonly unwired?: true;
}

interface Box {
  readonly min: Vec3;
  readonly max: Vec3;
}

/**
 * What a save keeps of site power. Links follow from where the pieces stand and which cables connect them, both saved
 * with the pieces, so they are derived on load and never saved.
 */
export type SavedSitePower = Omit<PowerState, 'links'>;

export interface PoweredLight {
  /** Stable source identity avoids retaining a separate grid for every moving pose. */
  readonly reachSource?: object;
  readonly pos: Vec3;
  readonly color: string;
  readonly intensity: number;
  readonly radius: number;
  /** Authored sense reach in metres; a light without it, such as an instrument run lamp, is no lure. */
  readonly seenFrom?: number;
  /** The cells of the fixture's own body, which never stop its light (`illumination.ts`, `reaches`). */
  readonly body?: { readonly min: Vec3; readonly max: Vec3 };
}

/** A running device's sound, standing at its piece's footprint centre: what actors hear and what audio loops. */
export interface PoweredSound extends ContinuousSound {
  readonly sound: SoundId;
}

/**
 * A powered piece the network knows: one a placement authored, which keeps its identity before its column streams in,
 * or one built in play, known by its uid.
 */
interface Member {
  readonly id: string;
  /** Furniture id. */
  readonly type: string;
  readonly authored?: PlacedPowerDevice;
  readonly uid?: number;
}

/** A lamp of a fixture or an instrument panel; where it shines from follows the piece wherever it stands. */
interface Lamp {
  readonly id: string;
  readonly member: Member;
  /** The emitter's cell in the piece's own frame. */
  readonly offset: Readonly<Vec3>;
  readonly shine: Omit<PoweredLight, 'pos' | 'body' | 'reachSource'>;
  readonly lit: () => boolean;
}

interface PlacedLamp {
  readonly lamp: Lamp;
  readonly light: PoweredLight;
}

interface Hum {
  readonly id: string;
  readonly member: Member;
  readonly radiusMetres: number;
  readonly sound: SoundId;
}

/** Where a piece stands and how it is turned. */
interface Placed {
  readonly pos: Vec3;
  readonly rotation: Rotation;
}

/** A grid's wired area: a placement box, joined by a piece moved into it. */
export interface PowerRegion extends Box {
  readonly grid: string;
}

interface Region extends PowerRegion {
  readonly volume: number;
}

/** What a housing's instruments show of a source: the switch intent apart from production, and its parts and grid. */
export interface PlantReading {
  readonly kind: 'plant';
  /** The switch intent, which a switch's pose shows; apart from whether the source produces. */
  readonly enabled: boolean;
  readonly producing: boolean;
  readonly band: ConditionBand | undefined;
  readonly failures: ReturnType<typeof requirementFailures>;
  /** The grid's load, as `gridLoad` reads it. */
  readonly load: number;
}

/** What a charger's instruments show: its switch intent, its job's progress, its wiring, its cell and its latch. */
export interface ChargerReading {
  readonly kind: 'charger';
  readonly enabled: boolean;
  /** Whether the job advances now, as `SitePower.working` answers it. */
  readonly charging: boolean;
  /** Whether wiring reaches it, whatever its switch says. */
  readonly wired: boolean;
  /** The held cell's energy as a share of its capacity; undefined with no chargeable cell. */
  readonly cell: number | undefined;
  /** Whether a job is set, which the START button latches in. */
  readonly job: boolean;
}

export type PowerReading = PlantReading | ChargerReading;

/** A cable as one of its two pieces sees it (`src/core/blockEntities.ts`, `LaidCable`). */
export interface CableView {
  readonly item: Item;
  /** The piece it was paid out from, which holds it. */
  readonly host: BlockEntity;
  /** Whether its other end was connected; the piece there may since be gone. */
  readonly connected: boolean;
  /** The piece its other end is connected at, while that piece is in the world. */
  readonly other?: BlockEntity | undefined;
  /** Whether it carries power now: both pieces stand within its length of each other. */
  readonly live: boolean;
}

/** What the player does with a cable at a powered piece; each works at a piece the player reaches. */
export type CableOperation =
  | { readonly operation: 'payOut'; readonly entityUid: number; readonly itemUid: number }
  | { readonly operation: 'connect'; readonly entityUid: number }
  | {
      readonly operation: 'set';
      readonly entityUid: number;
      readonly itemUid: number;
      readonly farUid: number;
      readonly enabled: boolean;
    }
  | { readonly operation: 'takeUp'; readonly entityUid: number; readonly itemUid: number };

const identity = ({ type, pos }: Pick<PlacedPowerDevice, 'type' | 'pos'>): string => `${type}:${pos.join(',')}`;

/** The one place a fixture's light position is worked out, so the renderer and the rules cannot disagree on it. */
const emitterOf = ({ pos, rotation }: Placed, size: Readonly<Vec3>, [x, y, z]: Readonly<Vec3>): Vec3 => {
  const local: Vec3 = [x + 0.5, y + 0.5, z + 0.5];
  return rotatedPoint(local, size, rotation).map((value, axis) => value + pos[axis]!) as Vec3;
};

/** The gap between two boxes at their closest points, in blocks; 0 when they touch or overlap. */
const gapBetween = (a: Box, b: Box): number =>
  Math.hypot(...[0, 1, 2].map((axis) => Math.max(0, a.min[axis]! - b.max[axis]!, b.min[axis]! - a.max[axis]!)));

const contains = ({ min, max }: Box, cell: Readonly<Vec3>): boolean =>
  cell.every((value, axis) => value >= min[axis]! && value < max[axis]!);

/** An unkeyed placement's grid; it cannot match an authored key, which is an id. */
const placementGrid = (placement: Placement, index: number): string => placement.grid ?? `#${index}`;

const devicesIn = (registry: Registry, placement: Placement, grid: string): PlacedPowerDevice[] =>
  placedPieces(placement)
    .filter(({ furniture }) => registry.furniture.get(furniture)?.power !== undefined)
    .map(({ furniture, pos, size, facing, fixed, stored }) => ({
      type: furniture,
      pos,
      grid,
      entitySpec: { type: furniture, pos, size, facing, ...(fixed ? { fixed } : {}) },
      ...(stored === undefined ? {} : { stored }),
      ...(placement.wired === false ? { unwired: true as const } : {}),
    }));

export const placedPowerDevices = (registry: Registry, placements: readonly Placement[]): PlacedPowerDevice[] =>
  placements.flatMap((placement, index) => devicesIn(registry, placement, placementGrid(placement, index)));

/** Generated city furniture arrives by column, but its buildings have wiring even before they are furnished. */
export const placementPower = (registry: Registry, placements: readonly Placement[], authored = placements) => {
  const powerDevices: PlacedPowerDevice[] = [];
  const eager = authored === placements ? undefined : new Set(authored);
  const powerRegions = placements.map((placement, index) => {
    const grid = placementGrid(placement, index);
    if (!eager || eager.has(placement)) {
      powerDevices.push(...devicesIn(registry, placement, grid));
    }
    return placement.wired === false ? undefined : { grid, ...placementBounds(placement) };
  });
  return { powerRegions: powerRegions.filter((region) => region !== undefined), powerDevices };
};

/** A piece in a grid's wiring; an absent one is a placement's own switch that no longer stands in its grid. */
interface Wired {
  readonly id: string;
  readonly kind: PowerDeviceDef['kind'];
  readonly grid: string;
  readonly present: boolean;
}

/**
 * A building's wiring, per grid: every source joins the grid's first source, switches follow it in series, and every
 * consumer hangs off the last switch. A grid without a source is still wired, from its first switch or else its first
 * consumer, so a cable into any of its pieces feeds the rest. A placement's own switch that does not stand intact in its
 * grid, lifted, moved out or ruined, reads as open: what it fed stays cut off from what fed it.
 */
const buildingWires = (pieces: readonly Wired[]): PowerLink[] => {
  const wires: PowerLink[] = [];
  for (const members of groupedBy(pieces, ({ grid }) => grid).values()) {
    chainGrid(members, wires);
  }
  return wires;
};

const groupedBy = <Value, Key>(values: Iterable<Value>, keyOf: (value: Value) => Key): Map<Key, Value[]> => {
  const groups = new Map<Key, Value[]>();
  for (const value of values) {
    const key = keyOf(value);
    let group = groups.get(key);
    if (!group) {
      group = [];
      groups.set(key, group);
    }
    group.push(value);
  }
  return groups;
};

const chainGrid = (grid: readonly Wired[], wires: PowerLink[]): void => {
  const sources = grid.filter(({ kind, present }) => present && kind !== 'consumer' && kind !== 'switch');
  const consumers = grid.filter(({ kind, present }) => present && kind === 'consumer');
  let bus = sources[0]?.id;
  for (const source of sources.slice(1)) {
    wires.push({ from: bus!, to: source.id });
  }
  for (const control of grid.filter(({ kind }) => kind === 'switch')) {
    if (control.present && bus !== undefined) {
      wires.push({ from: bus, to: control.id });
    }
    bus = control.present ? control.id : undefined;
  }
  bus ??= consumers[0]?.id;
  for (const consumer of consumers.filter(({ id }) => id !== bus)) {
    wires.push({ from: bus!, to: consumer.id });
  }
};

/**
 * What a consumer receives, or why it receives nothing: switched off, standing where no wiring or live cable reaches it,
 * on but asking for nothing (a charger without a job), shed by a grid whose sources cannot carry its load, or a grid
 * with nothing to give.
 */
export type ConsumerSupply = 'powered' | 'off' | 'unwired' | 'idle' | 'overloaded' | 'noSupply';

export interface PowerControl {
  readonly id: string;
  /** The player's switch intent, kept apart from whether power arrives. */
  readonly enabled: boolean;
  /** A consumer's actual supply; a source or switch has none. */
  readonly supply?: ConsumerSupply;
}

/**
 * Whether a furniture type has an on/off control. Generators, modules, switches and consumers have one, so demand is
 * the player's choice; solar panels and batteries have none.
 */
export const hasSwitch = (registry: Registry, furniture: string): boolean => {
  const power = registry.furniture.get(furniture)?.power;
  const kind = power && registry.powerDevices.get(power.device)?.kind;
  return kind !== undefined && kind !== 'solar' && kind !== 'battery';
};

/** A grid with no production and no stored energy has nothing to give, so nothing it asks for is drawn. */
const nothingToGive = ({ production, stored }: ReturnType<PowerNetwork['load']>): boolean =>
  production === 0 && !stored;

/**
 * Site power wires each powered piece by where it stands: a piece standing as placed, or not yet streamed in, keeps its
 * placement's grid; one set down elsewhere, or built in play, joins the grid whose placement box it stands in; and a
 * connected cable joins its two pieces while both stand within its length. The links are derived after every change to
 * a powered piece and never saved (`packages/deadvox/docs/electricity.md`, "Wiring").
 */
export class SitePower {
  private readonly registry: Registry;
  readonly network: PowerNetwork;
  readonly chargers: BatteryChargers | undefined;
  private readonly chargerEndpoints = new Map<string, ChargerEndpoint>();
  /** Every powered piece the network knows, by device id: the authored ones first, in placement order. */
  private readonly members = new Map<string, Member>();
  /** The share of its capacity a furnished battery starts holding, by the identity of the piece about to arrive. */
  private readonly foundStored = new Map<string, number>();
  /** The id of each piece built in play, by its uid. */
  private readonly built = new Map<number, string>();
  private readonly regions: ColumnIndex<Region>;
  private readonly lamps = new Map<string, Lamp[]>();
  private readonly hums = new Map<string, Hum>();
  /** Every lamp where it shines from now, by its emitter's place, lit or not; rebuilt with the links. */
  private placedLamps = new Map<string, PlacedLamp[]>();
  private placedHums: PoweredSound[] = [];
  /** The devices some wiring or live cable reaches; rebuilt with the links. */
  private wired = new Set<string>();
  /** Every laid cable, and those at each piece by its uid; rebuilt with the links, so a frame reads them for free. */
  private cables: readonly CableView[] = [];
  private cablesByPiece = new Map<number, CableView[]>();
  private readonly inventory: Inventory | undefined;
  private readonly arrived: ((origin: Readonly<Vec3>) => boolean) | undefined;
  private readonly blockSize: number;
  /** Each source with required parts, by device id; its housing is the member's piece. */
  private readonly modules = new Set<string>();

  constructor({
    registry,
    devices,
    regions = [],
    clock,
    cycle,
    blockSize,
    saved,
    inventory,
    arrived,
  }: {
    registry: Registry;
    devices: readonly PlacedPowerDevice[];
    regions?: readonly PowerRegion[];
    clock: ClockSettings;
    cycle: DayCycle;
    /** Metres per block, which measure a cable's span. */
    blockSize: number;
    saved?: SavedSitePower;
    inventory?: Inventory;
    /** Whether the column a piece's origin belongs to has been furnished; modules need it. */
    arrived?: (origin: Readonly<Vec3>) => boolean;
  }) {
    this.registry = registry;
    this.inventory = inventory;
    this.arrived = arrived;
    this.blockSize = blockSize;
    this.regions = new ColumnIndex<Region>(
      regions.map(({ grid, min, max }) => ({
        grid,
        min,
        max,
        volume: max.reduce((product, value, axis) => product * (value - min[axis]!), 1),
      })),
      ({ min, max }) => envelopeColumns({ x0: min[0], z0: min[2], x1: max[0], z1: max[2] }),
    );
    for (const device of devices) {
      this.enrol({ id: identity(device), type: device.type, authored: device });
    }
    for (const entity of this.tracking()?.inventory.entities.records ?? []) {
      if (this.registry.furniture.get(entity.type)?.power && !this.members.has(this.authoredId(entity))) {
        this.enrol(this.builtMember(entity));
      }
    }
    const members = [...this.members.values()];
    const links = this.relink();
    const kept = new Set(saved?.devices.map(({ id }) => id));
    // A piece's record is left out of the save while loading derives it; see `SitePower.snapshot`.
    const state: PowerState = saved
      ? {
          ...saved,
          devices: [
            ...saved.devices,
            ...members
              .filter(({ id, uid }) => uid !== undefined && !kept.has(id))
              .map((member) => this.initialState(member)),
          ],
          links,
        }
      : { atGameMilliseconds: 0, devices: members.map((member) => this.initialState(member)), links };
    const endpoints = members
      .filter(({ type }) => registry.furniture.get(type)!.charger)
      .map((member) => this.bindCharger(member));
    const environment = {
      registry,
      clock,
      cycle,
      tuning: claimed(registry.powerTuning, 'power')!,
      available: (id: string) => this.available(id),
    };
    this.chargers = inventory ? new BatteryChargers(inventory, environment, state, endpoints) : undefined;
    this.network = this.chargers?.network ?? new PowerNetwork(environment, state);
    // Service follows from the wiring, so it is balanced as soon as the wiring is built, before the first tick.
    this.network.rebalance();
  }

  private authoredId(entity: Pick<BlockEntity, 'type' | 'origin'>): string {
    return identity({ type: entity.type, pos: entity.origin });
  }

  /** A piece built in play: no authored device has its origin, so it is known by its uid, which no later piece takes. */
  private builtMember(entity: BlockEntity): Member {
    return { id: `${entity.type}#${entity.uid}`, type: entity.type, uid: entity.uid };
  }

  /** Records a member with its lamps and hum. A module's housing is furnished by its column, whole and once. */
  private enrol(member: Member): void {
    const spec = this.registry.furniture.get(member.type)!.power!;
    const { id } = member;
    this.members.set(id, member);
    if (member.uid !== undefined) {
      this.built.set(member.uid, id);
    }
    if (spec.requires) {
      if (!(this.inventory && this.arrived)) {
        throw new Error('Placed sources with required parts need inventory ownership and column arrival');
      }
      this.modules.add(id);
    }
    const lamps: Lamp[] = [];
    const look = spec.instruments;
    if (look) {
      const { position, color, intensity, radius } = look.kind === 'plant' ? look.run : look.lamp;
      lamps.push({
        id,
        member,
        offset: facePoint(look, position),
        shine: { color, intensity, radius },
        lit: () => this.working(id),
      });
    }
    if (spec.light) {
      const { offset, ...shine } = spec.light;
      lamps.push({ id, member, offset: offset ?? [0, 0, 0], shine, lit: () => this.network.isPowered(id) });
    }
    if (lamps.length > 0) {
      this.lamps.set(id, lamps);
    }
    const source = this.registry.powerDevices.get(spec.device)!;
    if ('hum' in source && source.hum) {
      this.hums.set(id, { id, member, radiusMetres: source.hum.radiusMetres, sound: source.hum.sound });
    }
  }

  private dismiss(member: Member): void {
    this.members.delete(member.id);
    this.built.delete(member.uid!);
    this.modules.delete(member.id);
    this.lamps.delete(member.id);
    this.hums.delete(member.id);
    if (this.chargerEndpoints.delete(member.id)) {
      this.chargers!.unbind(member.id);
    }
  }

  /** Every piece starts with its type's content fuel, found or built (`src/core/schema/furniture.ts`, `fuelLitres`). */
  private initialState({ id, type, authored }: Member, share = authored?.stored): PowerDeviceState {
    const spec = this.registry.furniture.get(type)!.power!;
    const device = this.registry.powerDevices.get(spec.device)!;
    const stored =
      device.kind === 'battery' && share !== undefined
        ? Math.floor(share * exactUnits(device.capacityWh, POWER_UNITS.amount))
        : 0;
    return {
      id,
      type: spec.device,
      enabled: spec.enabled,
      fuelUnits: exactUnits(spec.fuelLitres, POWER_UNITS.amount),
      storedMicrojoules: stored,
      powered: false,
      restartBlocked: false,
    };
  }

  /** A charger's endpoint is its member's piece now, wherever it stands. */
  private bindCharger(member: Member): ChargerEndpoint {
    if (!this.inventory) {
      throw new Error('Placed chargers require inventory ownership');
    }
    const piece = () => this.entityOf(member);
    const endpoint: ChargerEndpoint = {
      consumerId: member.id,
      get entityUid(): number | undefined {
        return piece()?.uid;
      },
    };
    this.chargerEndpoints.set(member.id, endpoint);
    return endpoint;
  }

  /** Pieces are tracked where an inventory owns them and columns stream in; else every device stands as placed. */
  private tracking(): { inventory: Inventory; arrived: (origin: Readonly<Vec3>) => boolean } | undefined {
    const { inventory, arrived } = this;
    return inventory && arrived ? { inventory, arrived } : undefined;
  }

  /** The device id of a powered piece: its authored device's, else its own as a piece built in play. */
  private idOf(entity: BlockEntity): string | undefined {
    const authored = this.authoredId(entity);
    if (this.members.has(authored)) {
      return authored;
    }
    return this.built.get(entity.uid);
  }

  private memberOf(entity: BlockEntity): Member | undefined {
    const id = this.idOf(entity);
    return id === undefined ? undefined : this.members.get(id);
  }

  /**
   * A member's piece, carried or standing; undefined before its column arrives and once it is gone. An authored
   * member's piece is whichever piece of its type claims its origin, so a piece of another type built where a ruined
   * one stood never revives it.
   */
  private entityOf(member: Member): BlockEntity | undefined {
    const entities = this.inventory?.entities;
    if (member.authored) {
      const entity = entities?.atOrigin(member.authored.pos);
      return entity?.type === member.type ? entity : undefined;
    }
    return entities?.byUid(member.uid!);
  }

  private standsAsPlaced(device: PlacedPowerDevice, entity: BlockEntity): boolean {
    return (
      entity.type === device.type &&
      this.inventory!.entities.stands(entity) &&
      entity.pos.every((value, axis) => value === device.pos[axis]) &&
      !entity.tip &&
      (device.entitySpec === undefined || entity.facing === device.entitySpec.facing)
    );
  }

  /**
   * Where a member's piece stands now: an authored one as placed before its column arrives or without piece tracking,
   * where its piece stands after; undefined while it is carried or gone.
   */
  private placed(member: Member): Placed | undefined {
    const tracking = this.tracking();
    const entity = this.entityOf(member);
    if (!entity) {
      const { authored } = member;
      return authored && !tracking?.arrived(authored.pos)
        ? { pos: authored.pos, rotation: rotationOf(authored.entitySpec ?? { facing: 'n' }) }
        : undefined;
    }
    return tracking!.inventory.entities.stands(entity) ? { pos: entity.pos, rotation: rotationOf(entity) } : undefined;
  }

  private boxOf(type: string, { pos, rotation }: Placed): Box {
    const size = rotatedSize(this.registry.furniture.get(type)!.size, rotation);
    return { min: pos, max: pos.map((value, axis) => value + size[axis]!) as Vec3 };
  }

  /**
   * The grid a member's piece is wired into where it stands: its placement's while it stands as placed or has not
   * streamed in; else that of the smallest placement box holding the cell under its footprint's centre, so a piece
   * set down in a building on a larger site joins the building; none while it is carried, gone or outside them all.
   */
  private gridOf(member: Member): string | undefined {
    const placed = this.placed(member);
    if (!placed) {
      return undefined;
    }
    const { authored } = member;
    const entity = this.entityOf(member);
    if (authored && (!entity || this.standsAsPlaced(authored, entity))) {
      return authored.unwired ? undefined : authored.grid;
    }
    const { min, max } = this.boxOf(member.type, placed);
    const cell = [Math.floor((min[0] + max[0]) / 2), min[1], Math.floor((min[2] + max[2]) / 2)] as Vec3;
    let best: Region | undefined;
    for (const region of this.regions.in(toChunk(cell[0]), toChunk(cell[2]))) {
      if (contains(region, cell) && (!best || region.volume < best.volume)) {
        best = region;
      }
    }
    return best?.grid;
  }

  /** The metres a cable spans between two pieces at the closest points of their boxes. */
  private spanMetres(a: BlockEntity, b: BlockEntity): number | undefined {
    const [first, second] = [a, b].map((entity) => {
      const member = this.memberOf(entity);
      const placed = member && this.placed(member);
      return placed && this.boxOf(member.type, placed);
    });
    return first && second ? gapBetween(first, second) * this.blockSize : undefined;
  }

  private reaches(item: Item, a: BlockEntity, b: BlockEntity): boolean {
    const span = this.spanMetres(a, b);
    return span !== undefined && span <= this.registry.items.get(item.type)!.cable!.lengthMetres;
  }

  /** Every cable paid out from a powered piece, with the pieces at its ends. */
  private laidCables(): CableView[] {
    const entities = this.inventory?.entities;
    const views: CableView[] = [];
    for (const member of entities ? this.members.values() : []) {
      const host = this.entityOf(member);
      for (const { item, to } of host?.cables ?? []) {
        const other = to === undefined ? undefined : entities!.byUid(to);
        const live = other !== undefined && this.reaches(item, host!, other);
        views.push({ item, host: host!, connected: to !== undefined, other, live });
      }
    }
    return views;
  }

  /**
   * Derives the links from where the pieces stand and the live cables between them, and places the lamps, hums and
   * cables that follow the pieces. Every change to a powered piece rebuilds them, so a moved piece never carries its
   * old wiring. A piece that is not `intact` is wired to nothing, while its switch keeps the player's setting.
   */
  private relink(): PowerLink[] {
    const pieces = this.wiredPieces();
    const cableLinks = this.indexCables().filter(({ from, to }) =>
      [from, to].every((id) => this.intact(this.members.get(id)!)),
    );
    this.wired = new Set(pieces.filter(({ present }) => present).map(({ id }) => id));
    for (const { from, to } of cableLinks) {
      this.wired.add(from).add(to);
    }
    this.placeLamps();
    this.placedHums = [...this.hums.values()].flatMap(({ id, member, radiusMetres, sound }) => {
      const placed = this.placed(member);
      if (!placed) {
        return [];
      }
      const { min, max } = this.boxOf(member.type, placed);
      return [{ key: id, pos: [(min[0] + max[0]) / 2, min[1], (min[2] + max[2]) / 2] as Vec3, radiusMetres, sound }];
    });
    return [...buildingWires(pieces), ...cableLinks];
  }

  /**
   * Each `intact` member in the grid it stands in, and each placement's own switch that does not stand intact in its
   * grid. A cable-only switch is in neither: its cable links alone join it (`indexCables`).
   */
  private wiredPieces(): Wired[] {
    const pieces: Wired[] = [];
    for (const member of this.members.values()) {
      const device = this.registry.powerDevices.get(this.registry.furniture.get(member.type)!.power!.device)!;
      if (device.kind === 'switch' && device.cableOnly) {
        continue;
      }
      const { kind } = device;
      const grid = this.intact(member) ? this.gridOf(member) : undefined;
      if (grid !== undefined) {
        pieces.push({ id: member.id, kind, grid, present: true });
      }
      if (kind === 'switch' && member.authored && !member.authored.unwired && grid !== member.authored.grid) {
        pieces.push({ id: member.id, kind, grid: member.authored.grid, present: false });
      }
    }
    return pieces;
  }

  /** Lays out the cables by the pieces at their ends, and returns the live ones' links. */
  private indexCables(): PowerLink[] {
    this.cables = this.laidCables();
    const ends = this.cables.flatMap((cable) =>
      [cable.host, ...(cable.other ? [cable.other] : [])].map((piece) => ({ uid: piece.uid, cable })),
    );
    this.cablesByPiece = new Map(
      [...groupedBy(ends, ({ uid }) => uid)].map(([uid, atPiece]) => [uid, atPiece.map(({ cable }) => cable)]),
    );
    return this.cables
      .filter(({ live }) => live)
      .map(({ host, other }) => ({ from: this.idOf(host)!, to: this.idOf(other!)! }));
  }

  private placeLamps(): void {
    this.placedLamps = groupedBy(
      [...this.lamps.values()].flat().flatMap((lamp) => {
        const placed = this.placed(lamp.member);
        if (!placed) {
          return [];
        }
        const { size } = this.registry.furniture.get(lamp.member.type)!;
        const body = this.boxOf(lamp.member.type, placed);
        return [{ lamp, light: { pos: emitterOf(placed, size, lamp.offset), body, ...lamp.shine } }];
      }),
      ({ light }) => light.pos.join(),
    );
  }

  /**
   * Whether a member's piece is there to take part: standing unruined, or, authored, not streamed in yet. A carried,
   * gone or ruined piece is wired to nothing and neither produces, stores nor draws, even a ruined one still standing
   * because its drops have no room. Before its column arrives, an authored piece is still the untouched baseline it will
   * arrive as; after, a missing piece is gone. Every change to it runs through `aroundChange`, which rewires.
   */
  private intact(member: Member): boolean {
    const tracking = this.tracking();
    if (!tracking) {
      return true;
    }
    const { entities } = tracking.inventory;
    const entity = this.entityOf(member);
    if (!entity) {
      return member.authored !== undefined && !tracking.arrived(member.authored.pos);
    }
    return entities.stands(entity) && (entity.damage ?? 0) < entities.defOf(entity).breach.durability;
  }

  /**
   * Whether a device can take part now: its piece is `intact`, and a source with required parts also has a housing
   * that holds no service job and fails no requirement; an authored housing must also stand where and as it was placed.
   * A housing that fell, slid or was set down elsewhere keeps its origin index, so its current position is what shows it
   * moved. A housing not streamed in yet produces by its baseline parts, so a plant beyond the streamed columns runs.
   * Derived on every balance and never saved, so reload cannot disagree with the parts.
   */
  private available(id: string): boolean {
    const member = this.members.get(id);
    if (!(member && this.tracking())) {
      return true;
    }
    if (!this.intact(member)) {
      return false;
    }
    if (!this.modules.has(id)) {
      return true;
    }
    const { entities } = this.tracking()!.inventory;
    const { authored } = member;
    const entity = this.entityOf(member);
    if (entity && ((authored && !this.standsAsPlaced(authored, entity)) || entity.work)) {
      return false;
    }
    const view = entities.housingView(entity ?? { type: authored!.type, origin: authored!.pos });
    const { requires } = this.registry.furniture.get(member.type)!.power!;
    return requirementFailures(view, requires!).length === 0;
  }

  /**
   * Runs a change to a powered piece at `at`: its arrival or building, where it stands, its parts, its job, its cables
   * or its end. It settles the earlier interval under the wiring it had and rewires under the new one, so a repair
   * cannot supply the past, a service window produces nothing, a piece carried off its wiring stops from the move's own
   * timestamp, and a piece built in play joins the network from the instant it stands.
   */
  aroundChange(at: SimTimestamp, entity: BlockEntity, change: () => void): void {
    const powered =
      this.idOf(entity) !== undefined || (this.tracking() && this.registry.furniture.get(entity.type)?.power);
    if (!powered) {
      change();
      return;
    }
    this.network.advance(at);
    change();
    const devices = this.rejoin(entity);
    this.network.rewire(at, this.relink(), devices);
  }

  /** Enrols a piece built in play once it is in the world and dismisses one once it is gone. */
  private rejoin(entity: BlockEntity): { join?: PowerDeviceState[]; leave?: string[] } {
    const live = this.inventory!.entities.byUid(entity.uid) === entity;
    const id = this.idOf(entity);
    if (id === undefined && live) {
      const member = this.builtMember(entity);
      this.enrol(member);
      if (this.registry.furniture.get(entity.type)!.charger) {
        this.chargers!.bind(this.bindCharger(member));
      }
      const share = this.foundStored.get(this.authoredId(entity));
      this.foundStored.delete(this.authoredId(entity));
      return { join: [this.initialState(member, share)] };
    }
    const member = id === undefined ? undefined : this.members.get(id)!;
    if (member?.uid !== undefined && !live) {
      this.dismiss(member);
      return { leave: [member.id] };
    }
    return {};
  }

  /** A standing piece's on/off control, if its type has one (`hasSwitch`). */
  control(entity: BlockEntity): PowerControl | undefined {
    const id = entity.carried ? undefined : this.idOf(entity);
    return id === undefined ? undefined : this.controlOf(id, entity.type);
  }

  /** The control of the piece placed at `pos`, whether or not its column has arrived; a start switches by it. */
  placedControl(piece: Pick<PlacedPowerDevice, 'type' | 'pos'>): PowerControl | undefined {
    return this.controlOf(identity(piece), piece.type);
  }

  private controlOf(id: string, type: string): PowerControl | undefined {
    const enabled = this.network.enabled(id);
    if (enabled === undefined || !hasSwitch(this.registry, type)) {
      return undefined;
    }
    const { kind } = this.registry.powerDevices.get(this.registry.furniture.get(type)!.power!.device)!;
    return kind === 'consumer' ? { id, enabled, supply: this.supply(id, enabled) } : { id, enabled };
  }

  private supply(id: string, enabled: boolean): ConsumerSupply {
    if (this.working(id)) {
      return 'powered';
    }
    if (!enabled) {
      return 'off';
    }
    if (!(this.wired.has(id) && this.available(id))) {
      return 'unwired';
    }
    if (!this.network.requests(id)) {
      return 'idle';
    }
    return nothingToGive(this.network.load(id)) ? 'noSupply' : 'overloaded';
  }

  /**
   * The load gauge's reading for a piece's grid: what its consumers ask for against what its sources produce, where 1
   * is all of it; undefined for a piece that is not wired. Load beyond production is drawn from storage or shed. A grid
   * with nothing to give reads 0, as its consumers read no power: nothing is drawn.
   */
  gridLoad(entity: BlockEntity): number | undefined {
    const id = this.idOf(entity);
    if (id === undefined || this.network.enabled(id) === undefined) {
      return undefined;
    }
    const load = this.network.load(id);
    if (load.demand === 0 || nothingToGive(load)) {
      return 0;
    }
    return load.production === 0 ? Number.POSITIVE_INFINITY : load.demand / load.production;
  }

  /**
   * Whether a device does its work now, from the one answer the simulation advances by: a source produces, and a
   * consumer is served, which is exactly the set `PowerWork.settle` advances (`src/core/power.ts`, `PowerNetwork.run`).
   * Every lamp and reading that says "working" reads it, so none rebuilds a predicate from switch, wiring and job.
   */
  private working(id: string): boolean {
    const { type } = this.members.get(id)!;
    const { kind } = this.registry.powerDevices.get(this.registry.furniture.get(type)!.power!.device)!;
    return kind === 'consumer' ? this.network.isPowered(id) : this.network.isProducing(id);
  }

  /**
   * The control a use aimed at `part` of a piece works. A piece whose instruments carry a switch is worked only at the
   * switch, because the switch is the thing the player operates (`packages/deadvox/docs/electricity.md`,
   * "Instruments"); any other part of it, a charger's body included, keeps the ordinary use, which opens what holds
   * pockets. A switchless consumer with pockets is switched on its opened surface instead.
   */
  controlAt(entity: BlockEntity, part: FurniturePart | undefined): PowerControl | undefined {
    const control = this.control(entity);
    if (this.registry.furniture.get(entity.type)?.power?.instruments?.switch !== undefined) {
      return part === POWER_SWITCH_PART ? control : undefined;
    }
    return control?.supply !== undefined && entity.pockets ? undefined : control;
  }

  /**
   * What a use aimed at a charger's START button does: `stop` while a job is set, so the latching button is worked like
   * it sits, `start` when its cell can begin one, and undefined when it can do neither or the aim is elsewhere.
   */
  startAt(entity: BlockEntity, part: FurniturePart | undefined): 'start' | 'stop' | undefined {
    if (part !== CHARGER_START_PART || this.chargerId(entity) === undefined) {
      return undefined;
    }
    return this.chargers!.pressAdmission(entity);
  }

  /** Reads what a power piece's instruments draw; the kind of the piece's look picks the reading. */
  instruments(entity: BlockEntity): PowerReading | undefined {
    const id = this.idOf(entity);
    const enabled = id === undefined ? undefined : this.network.enabled(id);
    if (id === undefined || enabled === undefined) {
      return undefined;
    }
    const look = this.registry.furniture.get(entity.type)?.power?.instruments;
    if (look?.kind === 'charger') {
      return this.chargerReading(entity, id, enabled);
    }
    const requires = this.registry.furniture.get(entity.type)?.power?.requires ?? [];
    const view = this.inventory?.entities.housingView(entity) ?? [];
    const failures = requirementFailures(view, requires);
    const producing = this.network.isProducing(id);
    const band =
      producing && requires.length > 0
        ? conditionBand(
            this.registry,
            Math.min(...requires.map(({ slot }) => view.find((entry) => entry.slot === slot)!.part!.condition)),
          )
        : undefined;
    return { kind: 'plant', enabled, producing, band, failures, load: this.gridLoad(entity)! };
  }

  private chargerReading(entity: BlockEntity, id: string, enabled: boolean): ChargerReading {
    const spec = this.registry.furniture.get(entity.type)!.charger!;
    const item = entity.pockets?.[spec.pocket]?.[0]?.item;
    const charge = item && batteryCharge(this.registry, item);
    return {
      kind: 'charger',
      enabled,
      charging: this.working(id),
      wired: this.wired.has(id) && this.available(id),
      cell: charge && charge.energy / charge.capacity,
      job: entity.charging !== undefined,
    };
  }

  chargerId(entity: BlockEntity): string | undefined {
    const id = this.idOf(entity);
    const endpoint = id === undefined ? undefined : this.chargerEndpoints.get(id);
    return endpoint?.entityUid === entity.uid ? endpoint.consumerId : undefined;
  }

  /**
   * Records what a battery of a generated placement starts holding, as a share of its capacity, for the piece that is
   * about to be furnished at that origin; authored batteries carry theirs from the start.
   */
  expectStored({ type, pos }: Pick<EntitySpec, 'type' | 'pos'>, share: number): void {
    const id = identity({ type, pos });
    if (!this.members.has(id)) {
      this.foundStored.set(id, share);
    }
  }

  /**
   * Starts the job a furnished charger was authored with. Content validation admits only a cell the job accepts, so a
   * refusal is a broken invariant and not a game state.
   */
  startFoundJob(at: SimTimestamp, entity: BlockEntity): void {
    const id = this.chargerId(entity);
    const result = id === undefined ? { ok: false as const, reason: 'not a charger' } : this.chargers!.preload(at, id);
    if (!result.ok) {
      throw new Error(`Found charger job refused: ${result.reason}`);
    }
  }

  /**
   * Runs before a piece moves, falls or is destroyed: a charger stops its job. Every piece keeps its switch intent,
   * which stays apart from its derived wiring and availability, and the move itself runs through `aroundChange`
   * (`src/core/blockEntities.ts`, `BlockEntities.aroundPartsChange`), which settles under where it stood and rewires
   * at once.
   */
  beforeRemove(at: SimTimestamp, entity: BlockEntity): void {
    const id = this.chargerId(entity);
    if (id !== undefined) {
      this.chargers!.beforeRemove(at, id);
    }
  }

  /** The cables at a piece: those paid out from it and those connected at it. */
  cablesAt(entity: BlockEntity): readonly CableView[] {
    return this.cablesByPiece.get(entity.uid) ?? [];
  }

  /** A direct cable carries switch intent even when the grid has no supply. */
  remoteControl(entity: BlockEntity, itemUid: number): { far: BlockEntity; control: PowerControl } | undefined {
    const cable = this.cablesAt(entity).find(({ item }) => item.uid === itemUid);
    if (!cable?.live) {
      return undefined;
    }
    const far = cable.host === entity ? cable.other! : cable.host;
    const device = this.registry.powerDevices.get(this.registry.furniture.get(far.type)!.power!.device)!;
    if (device.kind !== 'consumer' || !device.cableControl) {
      return undefined;
    }
    const control = this.control(far);
    return control && this.intact(this.memberOf(entity)!) && this.intact(this.memberOf(far)!)
      ? { far, control }
      : undefined;
  }

  /** The cable being paid out, whose free end is with the player; one at a time. */
  payingOut(): CableView | undefined {
    return this.cables.find(({ connected }) => !connected);
  }

  /** Why a piece can't be one end of a cable: it is not in the world, or takes no power. */
  private endRefusal(entity: BlockEntity): string | undefined {
    if (!this.inventory?.entities.stands(entity)) {
      return coreMessage(this.registry, 'gone');
    }
    return this.idOf(entity) === undefined ? coreMessage(this.registry, 'notPowered') : undefined;
  }

  /** Why a cable can't be paid out from this piece now, before reach, which is its caller's. */
  payOutRefusal(entity: BlockEntity): string | undefined {
    return this.endRefusal(entity) ?? (this.payingOut() ? coreMessage(this.registry, 'cablePaidOut') : undefined);
  }

  /** Plugs a loose cable into a standing powered piece, its free end with the player. */
  payOutCable(entity: BlockEntity, item: Item): string | undefined {
    if (!this.registry.items.get(item.type)?.cable) {
      return coreMessage(this.registry, 'cantUse', { item: this.registry.items.get(item.type)!.name.toLowerCase() });
    }
    return this.payOutRefusal(entity) ?? this.inventory!.plugCable(entity, item);
  }

  /** Why the cable being paid out can't be connected at this piece: none is, it starts here, or it won't reach. */
  connectRefusal(entity: BlockEntity): string | undefined {
    const refusal = this.endRefusal(entity);
    if (refusal) {
      return refusal;
    }
    const cable = this.payingOut();
    if (!cable) {
      return coreMessage(this.registry, 'noCablePaidOut');
    }
    if (cable.host === entity) {
      return coreMessage(this.registry, 'cableStartsHere');
    }
    return this.reaches(cable.item, cable.host, entity) ? undefined : coreMessage(this.registry, 'cableTooShort');
  }

  /** Connects the cable being paid out at a second standing powered piece within its length. */
  connectCable(entity: BlockEntity): string | undefined {
    const refusal = this.connectRefusal(entity);
    if (refusal) {
      return refusal;
    }
    const { host, item } = this.payingOut()!;
    this.inventory!.entities.connectCable(host, item.uid, entity.uid);
    return undefined;
  }

  /**
   * A cable at this piece and where it would go on the player, or why it cannot be taken up here. At the far end the
   * cable must still stretch from its host to the piece the player reaches, so it is never pulled in from beyond its
   * length.
   */
  private takeUp(entity: BlockEntity, uid: number): { host: BlockEntity; output: Target } | { refusal: string } {
    const cable = this.cablesAt(entity).find(({ item }) => item.uid === uid);
    if (!cable) {
      return { refusal: coreMessage(this.registry, 'gone') };
    }
    if (cable.host !== entity && !this.reaches(cable.item, cable.host, entity)) {
      return { refusal: coreMessage(this.registry, 'cableTooShort') };
    }
    const output = takeBackTarget(this.inventory!, cable.item);
    return output ? { host: cable.host, output } : { refusal: coreMessage(this.registry, 'noRoomOnMe') };
  }

  /** Why a cable cannot be taken up at this end, asked before the player tries. */
  takeUpRefusal(entity: BlockEntity, uid: number): string | undefined {
    const taken = this.takeUp(entity, uid);
    return 'refusal' in taken ? taken.refusal : undefined;
  }

  /** Takes a cable up at either of its ends onto the player; it comes back as the same item. */
  takeUpCable(entity: BlockEntity, uid: number): string | undefined {
    const taken = this.takeUp(entity, uid);
    return 'refusal' in taken ? taken.refusal : this.inventory!.unplugCable(taken.host, uid, taken.output);
  }

  advance(at: SimTimestamp): void {
    this.network.advance(at);
  }

  /**
   * What a save keeps of site power. A piece without an authored device keeps a record only once it differs from what
   * loading derives for it, so exploring a city's furnished pieces adds nothing to the save until the player changes
   * one (`packages/deadvox/docs/electricity.md`, "Links and state").
   */
  snapshot(): SavedSitePower {
    const { links: _, devices, ...saved } = this.network.snapshot();
    return { ...saved, devices: devices.filter((state) => !this.derivedOnLoad(state)) };
  }

  /**
   * Whether loading derives a piece's state without its record: the state its type starts in, which load's balance may
   * only change by blocking a consumer it cannot serve. That block is reproduced only where no store on the grid holds
   * energy, since a store with energy would restart an unblocked consumer at once (`src/core/power.ts`,
   * `PowerNetwork.storageAllowed`); a blocked consumer on such a grid keeps its record.
   */
  private derivedOnLoad(state: PowerDeviceState): boolean {
    const member = this.members.get(state.id);
    if (member?.uid === undefined) {
      return false;
    }
    const reblocked = state.restartBlocked && this.network.requests(state.id) && !this.network.load(state.id).stored;
    const loaded: PowerDeviceState = { ...this.initialState(member), ...(reblocked ? { restartBlocked: true } : {}) };
    const fields = new Set([...Object.keys(state), ...Object.keys(loaded)] as (keyof PowerDeviceState)[]);
    return [...fields].every((field) => state[field] === loaded[field]);
  }

  isPowered(device: PlacedPowerDevice): boolean {
    return this.network.isPowered(identity(device));
  }

  lights(): PoweredLight[] {
    return [...this.placedLamps.values()].flat().flatMap(({ lamp, light }) => (lamp.lit() ? [light] : []));
  }

  /**
   * Whether a fixed lamp shines from a place, with or without a lure's reach, and the body of one that stands there.
   * A lamp whose column has not arrived is `unknown` unless it shines. A lamp that is carried or gone shines from no
   * place, so a wall built where it stood still blocks sight.
   */
  lampPlace(pos: Readonly<Vec3>): LightPlace {
    const lamps = this.placedLamps.get(pos.join()) ?? [];
    if (lamps.some(({ lamp }) => lamp.lit())) {
      return { kind: 'lit' };
    }
    if (lamps.some(({ lamp: { member } }) => member.authored && !this.arrived?.(member.authored.pos))) {
      return { kind: 'unknown' };
    }
    return { kind: 'dark', body: lamps[0]?.light.body };
  }

  /** Both hearing and audio follow delivered power, not switch intent. */
  sounds(): PoweredSound[] {
    return this.placedHums.filter(({ key }) => this.network.isPowered(key) || this.network.isProducing(key));
  }
}
