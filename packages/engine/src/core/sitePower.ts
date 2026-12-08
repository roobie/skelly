import type { ContinuousSound, LightPlace } from './actorSense.ts';
import { BatteryChargers, type ChargerEndpoint } from './batteryChargers.ts';
import type { BlockEntity, EntitySpec } from './blockEntities.ts';
import { claimed } from './capabilities.ts';
import { coreMessage } from './coreText.ts';
import type { ClockSettings } from './clock.ts';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import type { DayCycle } from './dayPhase.ts';
import type { FurniturePart } from './furniturePick.ts';
import { type HousingSlotView, requirementFailures } from './housing.ts';
import type { Inventory, Target } from './inventory.ts';
import { type ConditionBand, conditionBand, type Item } from './items.ts';
import { type Rotation, rotatedPoint, rotatedSize, rotationOf } from './orientation.ts';
import { POWER_SWITCH_PART } from './plantInstruments.ts';
import { type PowerLink, PowerNetwork, type PowerState } from './power.ts';
import { exactUnits, POWER_UNITS } from './powerContent.ts';
import type { SoundId } from './soundEvents.ts';
import { type Placement, placedPieces, placementBounds } from './templates.ts';
import type { SimTimestamp } from './time.ts';

export interface PlacedPowerDevice {
  readonly type: string;
  readonly pos: Vec3;
  /** The grid the device is wired into; devices of different grids never share power. */
  readonly grid: string;
  /**
   * The box of the placement whose wiring the device belongs to, in blocks. A powered piece moved into it joins
   * `grid`; a device without one wires no building beyond itself.
   */
  readonly site?: Box;
  readonly entitySpec?: EntitySpec;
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

/** A producing module's hum, standing at its housing's footprint centre: what actors hear and what audio loops. */
export interface PoweredSound extends ContinuousSound {
  readonly sound: SoundId;
}

/** A lamp of a fixture or an instrument panel; where it shines from follows the piece wherever it stands. */
interface Lamp {
  readonly id: string;
  readonly device: PlacedPowerDevice;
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
  readonly device: PlacedPowerDevice;
  readonly radiusMetres: number;
  readonly sound: SoundId;
}

/** Where a piece stands and how it is turned. */
interface Placed {
  readonly pos: Vec3;
  readonly rotation: Rotation;
}

/** A grid's wired area: a placement box, joined by a piece moved into it. */
interface Region extends Box {
  readonly grid: string;
  readonly volume: number;
}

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
  | { readonly operation: 'takeUp'; readonly entityUid: number; readonly itemUid: number };

const identity = ({ type, pos }: Pick<PlacedPowerDevice, 'type' | 'pos'>): string => `${type}:${pos.join(',')}`;

/** The one place a fixture's light position is worked out, so the renderer and the rules cannot disagree on it. */
const emitterOf = ({ pos, rotation }: Placed, size: Readonly<Vec3>, [x, y, z]: Readonly<Vec3>): Vec3 => {
  const local: Vec3 = [x + 0.5, y + 0.5, z + 0.5];
  return rotatedPoint(local, size, rotation).map((value, axis) => value + pos[axis]!) as Vec3;
};

/** The gap between two boxes at their closest points, in blocks; 0 when they touch or overlap. */
const gapBetween = (a: Box, b: Box): number =>
  Math.hypot(
    ...[0, 1, 2].map((axis) => Math.max(0, a.min[axis]! - b.max[axis]!, b.min[axis]! - a.max[axis]!)),
  );

const contains = ({ min, max }: Box, cell: Readonly<Vec3>): boolean =>
  cell.every((value, axis) => value >= min[axis]! && value < max[axis]!);

/** An unkeyed placement's grid; it cannot match an authored key, which is an id. */
const placementGrid = (placement: Placement, index: number): string => placement.grid ?? `#${index}`;

/** Each placement is its own grid unless it names a key that other placements share. */
export const placedPowerDevices = (registry: Registry, placements: readonly Placement[]): PlacedPowerDevice[] =>
  placements.flatMap((placement, index) =>
    placedPieces(placement)
      .filter(({ furniture }) => registry.furniture.get(furniture)?.power !== undefined)
      .map(({ furniture, pos, size, facing, fixed }) => ({
        type: furniture,
        pos,
        grid: placementGrid(placement, index),
        site: placementBounds(placement),
        entitySpec: { type: furniture, pos, size, facing, ...(fixed ? { fixed } : {}) },
      })),
  );

/**
 * A building's wiring, per grid: every source joins the grid's first source, switches follow it in series, and every
 * consumer hangs off the last switch. A grid without a source is still wired, from its first switch or else its first
 * consumer, so a cable into any of its pieces feeds the rest.
 */
const buildingWires = (
  registry: Registry,
  devices: readonly { readonly id: string; readonly type: string; readonly grid: string }[],
): PowerLink[] => {
  const grids = new Map<string, (typeof devices)[number][]>();
  for (const device of devices) {
    grids.set(device.grid, [...(grids.get(device.grid) ?? []), device]);
  }
  return [...grids.values()].flatMap((grid) => {
    const kind = (device: (typeof grid)[number]) => registry.powerDevices.get(device.type)!.kind;
    const sources = grid.filter((device) => !['consumer', 'switch'].includes(kind(device)));
    const switches = grid.filter((device) => kind(device) === 'switch');
    const consumers = grid.filter((device) => kind(device) === 'consumer');
    const head = sources[0] ?? switches[0] ?? consumers[0]!;
    const wires = sources.slice(1).map((device) => ({ from: head.id, to: device.id }));
    let bus = head.id;
    for (const control of switches.filter((device) => device !== head)) {
      wires.push({ from: bus, to: control.id });
      bus = control.id;
    }
    wires.push(...consumers.filter((device) => device !== head).map((device) => ({ from: bus, to: device.id })));
    return wires;
  });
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

/** A grid with no production and no stored energy has nothing to give, so nothing it asks for is drawn. */
const nothingToGive = ({ production, stored }: ReturnType<PowerNetwork['load']>): boolean =>
  production === 0 && !stored;

/**
 * Site power wires each powered piece by where it stands: a piece standing as placed, or not yet streamed in, keeps its
 * placement's grid; one set down elsewhere joins the grid whose placement box it stands in; and a connected cable joins
 * its two pieces while both stand within its length. The links are derived after every change to a powered piece and
 * never saved (`packages/deadvox/docs/electricity.md`, "Wiring").
 */
export class SitePower {
  private readonly registry: Registry;
  readonly network: PowerNetwork;
  readonly chargers: BatteryChargers | undefined;
  private readonly chargerEndpoints = new Map<string, ChargerEndpoint>();
  private readonly devices: readonly PlacedPowerDevice[];
  private readonly byId = new Map<string, PlacedPowerDevice>();
  private readonly regions: readonly Region[];
  private readonly lamps: Lamp[] = [];
  private readonly hums: Hum[] = [];
  /** Every lamp where it shines from now, by its emitter's place, lit or not; rebuilt with the links. */
  private placedLamps = new Map<string, PlacedLamp[]>();
  private placedHums: PoweredSound[] = [];
  /** The devices some wiring or live cable reaches; rebuilt with the links. */
  private wired = new Set<string>();
  private readonly inventory: Inventory | undefined;
  private readonly arrived: ((origin: Readonly<Vec3>) => boolean) | undefined;
  private readonly blockSize: number;
  /** Each source with required parts, by device id; its housing is the piece standing at the device's origin. */
  private readonly modules = new Map<string, PlacedPowerDevice>();

  constructor({
    registry,
    devices,
    clock,
    cycle,
    blockSize,
    saved,
    inventory,
    arrived,
  }: {
    registry: Registry;
    devices: readonly PlacedPowerDevice[];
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
    this.devices = devices;
    const regions = new Map<string, Region>();
    for (const { grid, site } of devices) {
      if (site) {
        const volume = site.max.reduce((product, value, axis) => product * (value - site.min[axis]!), 1);
        regions.set(`${grid}|${site.min.join()}|${site.max.join()}`, { grid, ...site, volume });
      }
    }
    this.regions = [...regions.values()];
    const states = devices.map((device) => {
      const def = registry.furniture.get(device.type)!;
      const spec = def.power!;
      const id = identity(device);
      this.byId.set(id, device);
      if (spec.requires) {
        this.bindModule(device);
      }
      if (spec.instruments) {
        const { position, color, intensity, radius } = spec.instruments.run;
        const offset = position.map((value, axis) => value + spec.instruments!.offset[axis]!) as Vec3;
        this.lamps.push({
          id,
          device,
          offset,
          shine: { color, intensity, radius },
          lit: () => this.network.isProducing(id),
        });
      }
      if (spec.light) {
        const { offset, ...shine } = spec.light;
        this.lamps.push({ id, device, offset: offset ?? [0, 0, 0], shine, lit: () => this.network.isPowered(id) });
      }
      const source = registry.powerDevices.get(spec.device)!;
      if (source.kind === 'inexhaustible' && source.hum) {
        this.hums.push({ id, device, radiusMetres: source.hum.radiusMetres, sound: source.hum.sound });
      }
      return {
        id,
        type: spec.device,
        enabled: spec.enabled,
        fuelUnits: exactUnits(spec.fuelLitres, POWER_UNITS.amount),
        storedMicrojoules: 0,
        powered: false,
        restartBlocked: false,
      };
    });
    const links = this.relink();
    const state: PowerState = saved ? { ...saved, links } : { atGameMilliseconds: 0, devices: states, links };
    const endpoints = devices
      .filter((device) => registry.furniture.get(device.type)!.charger)
      .map((device) => this.bindCharger(device, inventory));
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

  /** A charger's endpoint is whichever piece claims its origin now, wherever it stands. */
  private bindCharger(device: PlacedPowerDevice, inventory: Inventory | undefined): ChargerEndpoint {
    if (!inventory) {
      throw new Error('Placed chargers require inventory ownership');
    }
    const endpoint: ChargerEndpoint = {
      consumerId: identity(device),
      get entityUid() {
        return inventory.entities.atOrigin(device.pos)?.uid;
      },
    };
    this.chargerEndpoints.set(endpoint.consumerId, endpoint);
    return endpoint;
  }

  /**
   * Records a module without adding its housing: its column's arrival furnishes the piece, whole and once
   * (`src/core/columnSupply.ts`, `createColumnSupply`).
   */
  private bindModule(device: PlacedPowerDevice): void {
    if (!(this.inventory && this.arrived)) {
      throw new Error('Placed sources with required parts need inventory ownership and column arrival');
    }
    this.modules.set(identity(device), device);
  }

  /** Pieces are tracked where an inventory owns them and columns stream in; else every device stands as placed. */
  private tracking(): { inventory: Inventory; arrived: (origin: Readonly<Vec3>) => boolean } | undefined {
    const { inventory, arrived } = this;
    return inventory && arrived ? { inventory, arrived } : undefined;
  }

  private deviceOf(entity: BlockEntity): PlacedPowerDevice | undefined {
    return this.byId.get(identity({ type: entity.type, pos: entity.origin }));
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
   * Where a device's piece stands now: as placed before its column arrives or without piece tracking, where its
   * piece stands after; undefined while it is carried or gone.
   */
  private placed(device: PlacedPowerDevice): Placed | undefined {
    const tracking = this.tracking();
    const entity = tracking?.inventory.entities.atOrigin(device.pos);
    if (!entity) {
      return tracking?.arrived(device.pos)
        ? undefined
        : { pos: device.pos, rotation: rotationOf(device.entitySpec ?? { facing: 'n' }) };
    }
    return tracking!.inventory.entities.stands(entity) ? { pos: entity.pos, rotation: rotationOf(entity) } : undefined;
  }

  private boxOf(device: PlacedPowerDevice, { pos, rotation }: Placed): Box {
    const size = rotatedSize(this.registry.furniture.get(device.type)!.size, rotation);
    return { min: pos, max: pos.map((value, axis) => value + size[axis]!) as Vec3 };
  }

  /**
   * The grid a device's piece is wired into where it stands: its placement's while it stands as placed or has not
   * streamed in; else that of the smallest placement box holding the cell under its footprint's centre, so a piece
   * set down in a building on a larger site joins the building; none while it is carried, gone or outside them all.
   */
  private gridOf(device: PlacedPowerDevice): string | undefined {
    const placed = this.placed(device);
    if (!placed) {
      return undefined;
    }
    const entity = this.inventory?.entities.atOrigin(device.pos);
    if (!entity || this.standsAsPlaced(device, entity)) {
      return device.grid;
    }
    const { min, max } = this.boxOf(device, placed);
    const cell = [Math.floor((min[0] + max[0]) / 2), min[1], Math.floor((min[2] + max[2]) / 2)] as Vec3;
    let best: Region | undefined;
    for (const region of this.regions) {
      if (contains(region, cell) && (!best || region.volume < best.volume)) {
        best = region;
      }
    }
    return best?.grid;
  }

  /** The metres a cable spans between two pieces at the closest points of their boxes. */
  private spanMetres(a: BlockEntity, b: BlockEntity): number | undefined {
    const [first, second] = [a, b].map((entity) => {
      const device = this.deviceOf(entity);
      const placed = device && this.placed(device);
      return placed && this.boxOf(device, placed);
    });
    return first && second ? gapBetween(first, second) * this.blockSize : undefined;
  }

  private reaches(item: Item, a: BlockEntity, b: BlockEntity): boolean {
    const span = this.spanMetres(a, b);
    return span !== undefined && span <= this.registry.items.get(item.type)!.cable!.lengthMetres;
  }

  /** Every cable paid out from a powered piece, with the pieces at its ends. */
  private *laidCables(): Generator<CableView> {
    const entities = this.inventory?.entities;
    if (!entities) {
      return;
    }
    for (const device of this.devices) {
      const host = entities.atOrigin(device.pos);
      for (const { item, to } of host?.cables ?? []) {
        const other = to && entities.atOrigin(to);
        const live = other !== undefined && this.reaches(item, host!, other);
        yield { item, host: host!, connected: to !== undefined, other, live };
      }
    }
  }

  /**
   * Derives the links from where the pieces stand and the live cables between them, and places the lamps and hums
   * that follow the pieces. Every change to a powered piece rebuilds them, so a moved piece never carries its old wiring.
   */
  private relink(): PowerLink[] {
    const memberships = this.devices.flatMap((device) => {
      const grid = this.gridOf(device);
      const type = this.registry.furniture.get(device.type)!.power!.device;
      return grid === undefined ? [] : [{ id: identity(device), type, grid }];
    });
    const cables = [...this.laidCables()]
      .filter(({ live }) => live)
      .map(({ host, other }) => ({
        from: identity({ type: host.type, pos: host.origin }),
        to: identity({ type: other!.type, pos: other!.origin }),
      }));
    this.wired = new Set([...memberships.map(({ id }) => id), ...cables.flatMap(({ from, to }) => [from, to])]);
    this.placedLamps = new Map();
    for (const lamp of this.lamps) {
      const placed = this.placed(lamp.device);
      if (placed) {
        const size = this.registry.furniture.get(lamp.device.type)!.size;
        const light = { pos: emitterOf(placed, size, lamp.offset), body: this.boxOf(lamp.device, placed), ...lamp.shine };
        const place = light.pos.join();
        this.placedLamps.set(place, [...(this.placedLamps.get(place) ?? []), { lamp, light }]);
      }
    }
    this.placedHums = this.hums.flatMap(({ id, device, radiusMetres, sound }) => {
      const placed = this.placed(device);
      if (!placed) {
        return [];
      }
      const { min, max } = this.boxOf(device, placed);
      return [{ key: id, pos: [(min[0] + max[0]) / 2, min[1], (min[2] + max[2]) / 2] as Vec3, radiusMetres, sound }];
    });
    return [...buildingWires(this.registry, memberships), ...cables];
  }

  /**
   * Whether a device can take part now. Every piece must stand, or not have streamed in yet: a carried or gone piece
   * neither produces, stores nor draws. A source with required parts produces only while its housing stands where
   * and as it was placed, unruined, holds no service job, and fails no requirement. A housing that fell, slid or was
   * set down elsewhere keeps its origin index, so its current position is what shows it moved. A ruined housing still
   * standing because its drops have no room is failed. Before its column arrives, its piece is still the untouched
   * baseline it will arrive as, so a plant beyond the streamed columns produces by those parts; after, a missing piece
   * is gone. Derived on every balance and never saved, so reload cannot disagree with the parts.
   */
  private available(id: string): boolean {
    const device = this.byId.get(id);
    const tracking = this.tracking();
    if (!(device && tracking)) {
      return true;
    }
    const { entities } = tracking.inventory;
    const entity = entities.atOrigin(device.pos);
    if (!this.modules.has(id)) {
      return entity ? entities.stands(entity) : !tracking.arrived(device.pos);
    }
    let view: readonly HousingSlotView[];
    if (entity) {
      const ruined = (entity.damage ?? 0) >= entities.defOf(entity).breach.durability;
      if (!this.standsAsPlaced(device, entity) || entity.work || ruined) {
        return false;
      }
      view = entities.housingView(entity);
    } else if (tracking.arrived(device.pos)) {
      return false;
    } else {
      view = entities.housingView({ type: device.type, origin: device.pos });
    }
    const { requires } = this.registry.furniture.get(device.type)!.power!;
    return requirementFailures(view, requires!).length === 0;
  }

  /**
   * Runs a change to a powered piece at `at`: where it stands, its parts, its job or its cables. It settles the
   * earlier interval under the wiring it had and rewires under the new one, so a repair cannot supply the past, a
   * service window produces nothing, and a piece carried off its wiring stops from the move's own timestamp.
   */
  aroundChange(at: SimTimestamp, entity: BlockEntity, change: () => void): void {
    if (!this.deviceOf(entity)) {
      change();
      return;
    }
    this.network.advance(at);
    change();
    this.network.rewire(at, this.relink());
  }

  /**
   * A piece's on/off control. Generators, modules, switches and consumers have one, so demand is the player's choice;
   * solar panels and batteries have none.
   */
  control(entity: BlockEntity): PowerControl | undefined {
    if (entity.carried) {
      return undefined;
    }
    const id = identity({ type: entity.type, pos: entity.origin });
    const power = this.registry.furniture.get(entity.type)?.power;
    const kind = power && this.registry.powerDevices.get(power.device)!.kind;
    const enabled = this.network.enabled(id);
    if (enabled === undefined || !(kind && kind !== 'solar' && kind !== 'battery')) {
      return undefined;
    }
    return kind === 'consumer' ? { id, enabled, supply: this.supply(id, enabled) } : { id, enabled };
  }

  private supply(id: string, enabled: boolean): ConsumerSupply {
    if (this.network.isPowered(id)) {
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
    const id = identity({ type: entity.type, pos: entity.origin });
    if (this.network.enabled(id) === undefined) {
      return undefined;
    }
    const load = this.network.load(id);
    if (load.demand === 0 || nothingToGive(load)) {
      return 0;
    }
    return load.production === 0 ? Number.POSITIVE_INFINITY : load.demand / load.production;
  }

  /**
   * The control a use aimed at `part` of a piece works. A piece whose instruments carry a switch is worked only at the
   * switch, because the switch is the thing the player operates (`packages/deadvox/docs/holdout.md`, "Plant instruments").
   * A consumer with pockets is opened by a use, and switched on its opened surface instead.
   */
  controlAt(entity: BlockEntity, part: FurniturePart | undefined): PowerControl | undefined {
    const switched = this.registry.furniture.get(entity.type)?.power?.instruments?.switch !== undefined;
    const control = this.control(entity);
    if ((control?.supply !== undefined && entity.pockets) || (switched && part !== POWER_SWITCH_PART)) {
      return undefined;
    }
    return control;
  }

  instruments(entity: BlockEntity):
    | {
        /** The switch intent, which a switch's pose shows; apart from whether the source produces. */
        readonly enabled: boolean;
        readonly producing: boolean;
        readonly band: ConditionBand | undefined;
        readonly failures: ReturnType<typeof requirementFailures>;
        /** The grid's load, as `gridLoad` reads it. */
        readonly load: number;
      }
    | undefined {
    const id = identity({ type: entity.type, pos: entity.origin });
    const enabled = this.network.enabled(id);
    if (enabled === undefined) {
      return undefined;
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
    return { enabled, producing, band, failures, load: this.gridLoad(entity)! };
  }

  chargerId(entity: BlockEntity): string | undefined {
    const endpoint = this.chargerEndpoints.get(identity({ type: entity.type, pos: entity.origin }));
    return endpoint?.entityUid === entity.uid ? endpoint.consumerId : undefined;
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
  cablesAt(entity: BlockEntity): CableView[] {
    return [...this.laidCables()].filter(({ host, other }) => host === entity || other === entity);
  }

  /** The cable being paid out, whose free end is with the player; one at a time. */
  payingOut(): CableView | undefined {
    return [...this.laidCables()].find(({ connected }) => !connected);
  }

  /** Why a piece can't be one end of a cable: it is not in the world, or takes no power. */
  private endRefusal(entity: BlockEntity): string | undefined {
    if (!this.inventory?.entities.stands(entity)) {
      return coreMessage(this.registry, 'gone');
    }
    return this.deviceOf(entity) ? undefined : coreMessage(this.registry, 'notPowered');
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
    this.inventory!.entities.connectCable(host, item.uid, entity.origin);
    return undefined;
  }

  /** Takes a cable up at either of its ends into `output`; it comes back as the same item. */
  takeUpCable(entity: BlockEntity, uid: number, output: Target): string | undefined {
    const cable = this.cablesAt(entity).find(({ item }) => item.uid === uid);
    if (!cable) {
      return coreMessage(this.registry, 'gone');
    }
    return this.inventory!.unplugCable(cable.host, uid, output);
  }

  advance(at: SimTimestamp): void {
    this.network.advance(at);
  }

  snapshot(): SavedSitePower {
    const { links: _, ...saved } = this.network.snapshot();
    return saved;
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
    if (lamps.some(({ lamp }) => !this.arrived?.(lamp.device.pos))) {
      return { kind: 'unknown' };
    }
    return { kind: 'dark', body: lamps[0]?.light.body };
  }

  /** One hum per module that produces now, so a switched-off, serviced or failed module is silent at that boundary. */
  sounds(): PoweredSound[] {
    return this.placedHums.filter(({ key }) => this.network.isProducing(key));
  }
}
