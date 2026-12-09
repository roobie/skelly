import type { ContinuousSound, LightPlace } from './actorSense.ts';
import { BatteryChargers, type ChargerEndpoint } from './batteryChargers.ts';
import type { BlockEntity, EntitySpec } from './blockEntities.ts';
import { claimed } from './capabilities.ts';
import type { ClockSettings } from './clock.ts';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import type { DayCycle } from './dayPhase.ts';
import type { FurniturePart } from './furniturePick.ts';
import { type HousingSlotView, requirementFailures } from './housing.ts';
import type { Inventory } from './inventory.ts';
import { type ConditionBand, conditionBand } from './items.ts';
import { rotatedPoint, rotatedSize, rotationOf } from './orientation.ts';
import { POWER_SWITCH_PART } from './plantInstruments.ts';
import { PowerNetwork, type PowerState } from './power.ts';
import { exactUnits, POWER_UNITS } from './powerContent.ts';
import type { SoundId } from './soundEvents.ts';
import { type Placement, placedPieces } from './templates.ts';
import type { SimTimestamp } from './time.ts';

export interface PlacedPowerDevice {
  readonly type: string;
  readonly pos: Vec3;
  /** The grid the device is wired into; devices of different grids never share power. */
  readonly grid: string;
  readonly entitySpec?: EntitySpec;
}

/**
 * What a save keeps of site power. Authored links are part of the layout, as its pieces are, so they are derived on
 * load and never saved.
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

/** A producing source's hum, standing at its piece's footprint centre: what actors hear and what audio loops. */
export interface PoweredSound extends ContinuousSound {
  readonly sound: SoundId;
}

interface FixedLamp {
  readonly id: string;
  readonly device: PlacedPowerDevice;
  readonly light: PoweredLight;
  readonly lit: () => boolean;
}

const identity = ({ type, pos }: Pick<PlacedPowerDevice, 'type' | 'pos'>): string => `${type}:${pos.join(',')}`;

/** The one place a fixture's light position is worked out, so the renderer and the rules cannot disagree on it. */
const emitterOf = (device: PlacedPowerDevice, size: Readonly<Vec3>, [x, y, z]: Readonly<Vec3> = [0, 0, 0]): Vec3 => {
  const local: Vec3 = [x + 0.5, y + 0.5, z + 0.5];
  const turned = rotatedPoint(local, size, rotationOf(device.entitySpec ?? { facing: 'n' }));
  return turned.map((value, axis) => value + device.pos[axis]!) as Vec3;
};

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
        entitySpec: { type: furniture, pos, size, facing, ...(fixed ? { fixed } : {}) },
      })),
  );

/**
 * Fixed wiring, per grid: every source joins the grid's first source, switches follow it in series, and every consumer
 * hangs off the last switch. A grid without a source wires nothing.
 */
const authoredWires = (
  registry: Registry,
  devices: readonly { readonly id: string; readonly type: string; readonly grid: string }[],
): [string, string][] => {
  const grids = new Map<string, (typeof devices)[number][]>();
  for (const device of devices) {
    grids.set(device.grid, [...(grids.get(device.grid) ?? []), device]);
  }
  return [...grids.values()].flatMap((grid) => {
    const kind = (device: (typeof grid)[number]) => registry.powerDevices.get(device.type)!.kind;
    const [source, ...others] = grid.filter((device) => !['consumer', 'switch'].includes(kind(device)));
    if (!source) {
      return [];
    }
    const wires = others.map((device): [string, string] => [source.id, device.id]);
    let bus = source.id;
    for (const control of grid.filter((device) => kind(device) === 'switch')) {
      wires.push([bus, control.id]);
      bus = control.id;
    }
    wires.push(
      ...grid.filter((device) => kind(device) === 'consumer').map((device): [string, string] => [bus, device.id]),
    );
    return wires;
  });
};

/**
 * What a consumer receives, or why it receives nothing: switched off, moved off its wiring, on but asking for nothing
 * (a charger without a job), shed by a grid whose sources cannot carry its load, or a grid with nothing to give.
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

/**
 * Whether a piece takes part only while it stands where it was wired: a consumer that is not a charger, or a source
 * without required parts. A charger follows its endpoint and a module its housing; nothing derives a battery's or a
 * switch's availability.
 */
const takesPartWhereWired = (registry: Registry, furniture: string): boolean => {
  const def = registry.furniture.get(furniture)!;
  const { kind } = registry.powerDevices.get(def.power!.device)!;
  if (kind === 'consumer') {
    return !def.charger;
  }
  return ['generator', 'solar', 'inexhaustible'].includes(kind) && !def.power!.requires;
};

/** A grid with no production and no stored energy has nothing to give, so nothing it asks for is drawn. */
const nothingToGive = ({ production, stored }: ReturnType<PowerNetwork['load']>): boolean =>
  production === 0 && !stored;

/** Authored building wiring does not depend on which columns have streamed in. */
export class SitePower {
  private readonly registry: Registry;
  readonly network: PowerNetwork;
  readonly chargers: BatteryChargers | undefined;
  private readonly chargerEndpoints = new Map<string, ChargerEndpoint>();
  private readonly lamps: FixedLamp[] = [];
  private readonly runLamps: FixedLamp[] = [];
  /** Every lamp by its emitter's place, lit or not. */
  private readonly lampsByPlace = new Map<string, FixedLamp[]>();
  private readonly hums: PoweredSound[] = [];
  private readonly inventory: Inventory | undefined;
  private readonly arrived: ((origin: Readonly<Vec3>) => boolean) | undefined;
  /** Each source with required parts, by device id; its housing is the piece standing at the device's origin. */
  private readonly modules = new Map<string, PlacedPowerDevice>();
  /**
   * Each wired consumer that is not a charger, and each source without required parts, by device id; it draws or
   * produces only while it stands as placed.
   */
  private readonly standing = new Map<string, PlacedPowerDevice>();

  constructor({
    registry,
    devices,
    clock,
    cycle,
    saved,
    inventory,
    arrived,
  }: {
    registry: Registry;
    devices: readonly PlacedPowerDevice[];
    clock: ClockSettings;
    cycle: DayCycle;
    saved?: SavedSitePower;
    inventory?: Inventory;
    /** Whether the column a piece's origin belongs to has been furnished; modules need it. */
    arrived?: (origin: Readonly<Vec3>) => boolean;
  }) {
    this.registry = registry;
    this.inventory = inventory;
    this.arrived = arrived;
    const states = devices.map((device) => {
      const def = registry.furniture.get(device.type)!;
      const spec = def.power!;
      const id = identity(device);
      if (spec.requires) {
        this.bindModule(device);
      }
      if (takesPartWhereWired(registry, device.type) && this.inventory && this.arrived) {
        this.standing.set(id, device);
      }
      if (spec.instruments) {
        const { position, color, intensity, radius } = spec.instruments.run;
        const size = rotatedSize(def.size, rotationOf(device.entitySpec ?? { facing: 'n' }));
        const body = { min: device.pos, max: device.pos.map((value, axis) => value + size[axis]!) as Vec3 };
        const offset = position.map((value, axis) => value + spec.instruments!.offset[axis]!) as Vec3;
        const light = { pos: emitterOf(device, def.size, offset), body, color, intensity, radius };
        this.runLamps.push({ id, device, light, lit: () => this.network.isProducing(id) });
      }
      if (spec.light) {
        const { offset, ...shine } = spec.light;
        const size = rotatedSize(def.size, rotationOf(device.entitySpec ?? { facing: 'n' }));
        const body = { min: device.pos, max: device.pos.map((value, axis) => value + size[axis]!) as Vec3 };
        const light = { pos: emitterOf(device, def.size, offset), body, ...shine };
        this.lamps.push({ id, device, light, lit: () => this.network.isPowered(id) });
      }
      const source = registry.powerDevices.get(spec.device)!;
      if ('hum' in source && source.hum) {
        const [width, , depth] = rotatedSize(def.size, rotationOf(device.entitySpec ?? { facing: 'n' }));
        const [x, y, z] = device.pos;
        const pos: Vec3 = [x + width / 2, y, z + depth / 2];
        this.hums.push({ key: id, pos, radiusMetres: source.hum.radiusMetres, sound: source.hum.sound });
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
    for (const lamp of [...this.lamps, ...this.runLamps]) {
      const place = lamp.light.pos.join();
      this.lampsByPlace.set(place, [...(this.lampsByPlace.get(place) ?? []), lamp]);
    }
    const links = authoredWires(
      registry,
      states.map(({ id, type }, index) => ({ id, type, grid: devices[index]!.grid })),
    ).map(([from, to], index) => ({ from, to, itemUid: index + 1 }));
    // A consumer removed before the save is missing from its devices, and its wire goes with it.
    const kept = new Set(saved?.devices.map(({ id }) => id));
    const state: PowerState = saved
      ? { ...saved, links: links.filter(({ from, to }) => kept.has(from) && kept.has(to)) }
      : { atGameMilliseconds: 0, devices: states, links };
    const endpoints = devices
      .filter((device) => registry.furniture.get(device.type)!.charger)
      .flatMap((device) => this.bindCharger(device, inventory, state, saved !== undefined));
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

  private bindCharger(
    device: PlacedPowerDevice,
    inventory: Inventory | undefined,
    state: PowerState,
    restoring: boolean,
  ): ChargerEndpoint[] {
    if (!inventory) {
      throw new Error('Placed chargers require inventory ownership');
    }
    const id = identity(device);
    if (!state.devices.some((entry) => entry.id === id)) {
      return [];
    }
    if (!device.entitySpec) {
      throw new Error('Placed charger requires authored geometry');
    }
    let uid: number | undefined;
    const resolve = (): number | undefined => {
      if (uid !== undefined) {
        return uid;
      }
      const entity = inventory.entities.atOrigin(device.pos);
      if (!entity) {
        if (restoring && (!this.arrived || this.arrived(device.pos))) {
          throw new Error('Placed charger endpoint has no standing entity');
        }
        return undefined;
      }
      if (entity.type !== device.type || entity.carried) {
        throw new Error('Placed charger endpoint has no standing entity');
      }
      ({ uid } = entity);
      return uid;
    };
    const endpoint: ChargerEndpoint = {
      consumerId: id,
      get entityUid() {
        return resolve();
      },
    };
    this.chargerEndpoints.set(id, endpoint);
    return [endpoint];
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

  private standsAsPlaced(device: PlacedPowerDevice, entity: BlockEntity): boolean {
    return (
      entity.type === device.type &&
      this.inventory!.entities.stands(entity) &&
      entity.pos.every((value, axis) => value === device.pos[axis]) &&
      !entity.tip &&
      (device.entitySpec === undefined || entity.facing === device.entitySpec.facing)
    );
  }

  /** Whether a placed piece stands as placed and unruined: a ruined piece still standing because its drops have no room. */
  private serviceable(device: PlacedPowerDevice, entity: BlockEntity): boolean {
    const ruined = (entity.damage ?? 0) >= this.inventory!.entities.defOf(entity).breach.durability;
    return this.standsAsPlaced(device, entity) && !ruined;
  }

  /**
   * Whether a source's parts let it produce now: its housing stands where and as it was placed, unruined, holds no
   * service job, and fails no requirement. A housing that fell, slid or was set down elsewhere keeps its origin
   * index, so its current position is what shows it moved. A ruined housing still standing because its drops have no
   * room is failed. Before its column arrives, its piece is still the untouched baseline it will arrive as, so a
   * plant beyond the streamed columns produces by those parts; after, a missing piece is gone. Derived on every
   * balance and never saved, so reload cannot disagree with the parts. A wired consumer or a source without parts
   * draws or produces only while it stands where and as its wiring was placed, unruined, by the same rule without
   * parts, so moving it cannot carry supply, or a generator's hum, with it, and its switch keeps the player's intent.
   */
  private available(id: string): boolean {
    const piece = this.standing.get(id);
    if (piece) {
      const entity = this.inventory!.entities.atOrigin(piece.pos);
      return entity ? this.serviceable(piece, entity) : !this.arrived!(piece.pos);
    }
    const device = this.modules.get(id);
    if (!device) {
      return true;
    }
    const { entities } = this.inventory!;
    const entity = entities.atOrigin(device.pos);
    let view: readonly HousingSlotView[];
    if (entity) {
      if (!this.serviceable(device, entity) || entity.work) {
        return false;
      }
      view = entities.housingView(entity);
    } else if (this.arrived!(device.pos)) {
      return false;
    } else {
      view = entities.housingView({ type: device.type, origin: device.pos });
    }
    const { requires } = this.registry.furniture.get(device.type)!.power!;
    return requirementFailures(view, requires!).length === 0;
  }

  /**
   * Runs a change to a module housing's parts or job, or to where a standing piece stands, at `at`: settles the earlier
   * interval under the state it had and rebalances under the new one, so a repair cannot supply the past, a service
   * window produces nothing, and a piece carried off its wiring stops drawing or producing from the move's own
   * timestamp.
   */
  aroundChange(at: SimTimestamp, entity: BlockEntity, change: () => void): void {
    const id = identity({ type: entity.type, pos: entity.origin });
    if (!(this.modules.has(id) || this.standing.has(id))) {
      change();
      return;
    }
    this.network.advance(at);
    change();
    this.network.advance(at);
  }

  /** A standing piece's on/off control, if its type has one (`hasSwitch`). */
  control(entity: BlockEntity): PowerControl | undefined {
    return entity.carried ? undefined : this.placedControl({ type: entity.type, pos: entity.origin });
  }

  /** The control of the piece placed at `pos`, whether or not its column has arrived; a start switches by it. */
  placedControl(piece: Pick<PlacedPowerDevice, 'type' | 'pos'>): PowerControl | undefined {
    const id = identity(piece);
    const enabled = this.network.enabled(id);
    if (enabled === undefined || !hasSwitch(this.registry, piece.type)) {
      return undefined;
    }
    const { kind } = this.registry.powerDevices.get(this.registry.furniture.get(piece.type)!.power!.device)!;
    return kind === 'consumer' ? { id, enabled, supply: this.supply(id, enabled) } : { id, enabled };
  }

  private supply(id: string, enabled: boolean): ConsumerSupply {
    if (this.network.isPowered(id)) {
      return 'powered';
    }
    if (!enabled) {
      return 'off';
    }
    if (!this.available(id)) {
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
   * Runs before a piece moves, falls or is destroyed. A module or other standing piece is left alone: it keeps its
   * switch intent, which stays apart from its derived availability, and the move itself runs through `aroundChange`
   * (`src/core/blockEntities.ts`, `BlockEntities.aroundPartsChange`), which settles under where it stood and rebalances
   * at once, so `available` fails a piece that is carried, gone or standing anywhere but its placement from the move's
   * own timestamp. A battery or switch has no derived availability, so it is switched off instead.
   */
  beforeRemove(at: SimTimestamp, entity: BlockEntity): void {
    const id = this.chargerId(entity);
    if (id !== undefined) {
      this.chargers!.beforeRemove(at, id);
      this.chargerEndpoints.delete(id);
      return;
    }
    const deviceId = identity({ type: entity.type, pos: entity.origin });
    if (this.modules.has(deviceId) || this.standing.has(deviceId)) {
      return;
    }
    if (this.network.enabled(deviceId) !== undefined) {
      this.network.setEnabled(at, deviceId, false);
    }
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
    return [...this.lamps, ...this.runLamps].filter(({ lit }) => lit()).map(({ light }) => light);
  }

  /**
   * Whether a fixed lamp shines from a place, with or without a lure's reach, and the body of one that stands there as
   * placed. A lamp whose column has not arrived is `unknown` unless it shines. A lamp that is gone leaves no body, so a
   * wall built in its place still blocks sight.
   */
  lampPlace(pos: Readonly<Vec3>): LightPlace {
    const lamps = this.lampsByPlace.get(pos.join()) ?? [];
    if (lamps.some(({ lit }) => lit())) {
      return { kind: 'lit' };
    }
    if (lamps.some(({ device }) => !this.arrived?.(device.pos))) {
      return { kind: 'unknown' };
    }
    const standing = lamps.find(({ device }) => {
      const entity = this.inventory?.entities.atOrigin(device.pos);
      return entity !== undefined && this.standsAsPlaced(device, entity);
    });
    return { kind: 'dark', body: standing?.light.body };
  }

  /**
   * One hum per source that produces now, so a switched-off, dry, moved, serviced or failed source is silent at that
   * boundary. Only sources with a hum are listed, so the cost follows them, not the site's pieces.
   */
  sounds(): PoweredSound[] {
    return this.hums.filter(({ key }) => this.network.isProducing(key));
  }
}
