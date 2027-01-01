import {
  array,
  boolean,
  type InferOutput,
  minValue,
  nonEmpty,
  number,
  parse,
  pipe,
  safeInteger,
  strictObject,
  string,
} from 'valibot';
import { type ClockSettings, calendarAt, SECONDS_PER_DAY } from './clock.ts';
import type { Registry } from './content.ts';
import { type DayCycle, type DayPhase, dayPhaseAt } from './dayPhase.ts';
import { foodMillisecondsAt } from './food.ts';
import type { LiquidEnd } from './liquids.ts';
import {
  exactUnits,
  POWER_UNITS,
  type PowerDeviceDef,
  PowerDeviceSchema,
  type PowerTuningDef,
  PowerTuningSchema,
  unitCount,
} from './powerContent.ts';
import { PowerGraph } from './powerGraph.ts';
import { type SimTimestamp, simTimeAtElapsed, simTimestamp } from './time.ts';

const Units = pipe(number(), safeInteger(), minValue(0));
const Identity = pipe(string(), nonEmpty());
const DeviceStateSchema = strictObject({
  id: Identity,
  type: Identity,
  enabled: boolean(),
  fuelUnits: Units,
  storedMicrojoules: Units,
  powered: boolean(),
  restartBlocked: boolean(),
  /** Whether the device was last balanced as working: a consumer served, or a source with a hum producing. */
  running: boolean(),
  /** How often it has started working, so what senses it can tell a new run from the one it knows. */
  starts: Units,
});
const LinkSchema = strictObject({ from: Identity, to: Identity });
const PowerStateSchema = strictObject({
  /** Game milliseconds since simulation time 0. */
  atGameMilliseconds: Units,
  devices: array(DeviceStateSchema),
  links: array(LinkSchema),
});
export type PowerDeviceState = InferOutput<typeof DeviceStateSchema>;
export type PowerLink = InferOutput<typeof LinkSchema>;
export type PowerState = InferOutput<typeof PowerStateSchema>;

export interface PowerTransition {
  readonly at: SimTimestamp;
  readonly consumerId: string;
  readonly powered: boolean;
}

/** Appliance-owned work: zero is idle; undefined leaves an ordinary consumer unmanaged. */
export interface PowerWork {
  remainingGameMilliseconds: (consumerId: string) => number | undefined;
  /** Settle every owner over the same interval, applying tied completions together before returning. */
  settle: (elapsedGameMilliseconds: number, servedConsumerIds: readonly string[]) => void;
  /**
   * Game milliseconds from the network's time until something the work relies on besides power changes, so that no
   * interval runs past it, whether or not a consumer is served; absent with nothing to wait for. Always above 0.
   */
  boundary?: () => number | undefined;
  /** Service as it stands from the network's time on, told at every balance, even one that no time follows. */
  balanced?: (servedConsumerIds: readonly string[]) => void;
}

/** Several owners' work as one: each consumer belongs to the first that knows it, and all settle together. */
export const combinedWork = (...owners: readonly PowerWork[]): PowerWork => ({
  remainingGameMilliseconds: (consumerId) =>
    owners.map((owner) => owner.remainingGameMilliseconds(consumerId)).find((remaining) => remaining !== undefined),
  settle: (elapsed, served) => {
    for (const owner of owners) {
      owner.settle(elapsed, served);
    }
  },
  boundary: () => {
    const soonest = Math.min(...owners.map((owner) => owner.boundary?.() ?? Number.POSITIVE_INFINITY));
    return soonest === Number.POSITIVE_INFINITY ? undefined : soonest;
  },
  balanced: (served) => {
    for (const owner of owners) {
      owner.balanced?.(served);
    }
  },
});

export interface PowerEnvironment {
  readonly registry: Pick<Registry, 'powerDevices'>;
  readonly tuning: PowerTuningDef;
  readonly cycle: DayCycle;
  readonly clock: ClockSettings;
  /**
   * Whether an enabled device can take part now, producing, storing or drawing: derived by its owner and never saved,
   * so switch intent stays apart from what the device's parts and placement allow
   * (`packages/engine/src/core/sitePower.ts`, `SitePower`). Absent, every device can. Its owner settles the network at
   * a change's timestamp before the answer changes.
   */
  readonly available?: (deviceId: string) => boolean;
}

/** A device definition in integer units: power per game millisecond, stored amounts, parts per million. */
type Spec = { readonly priority: number; readonly hums: boolean } & (
  | {
      readonly kind: 'generator';
      readonly output: number;
      readonly burn: number;
      readonly capacity: number | undefined;
      readonly liquid: string | undefined;
    }
  | { readonly kind: 'inexhaustible'; readonly output: number }
  | { readonly kind: 'solar'; readonly output: Readonly<Record<DayPhase, number>> }
  | { readonly kind: 'battery'; readonly capacity: number; readonly charge: number; readonly discharge: number }
  | { readonly kind: 'consumer'; readonly demand: number }
  | { readonly kind: 'switch' }
);
type Device = PowerDeviceState & { readonly spec: Spec };
interface Store {
  readonly device: Device;
  readonly spec: Extract<Spec, { kind: 'battery' }>;
}
interface Transfer {
  readonly device: Device;
  readonly perGameMillisecond: number;
  readonly limit: number;
}

const DAY_MILLISECONDS = SECONDS_PER_DAY * POWER_UNITS.gameMillisecondsPerGameSecond;

/**
 * Game milliseconds since simulation time 0, taken on the food clock: the start plus this is the food timestamp of the
 * same instant. Rounding the elapsed time by itself can differ from that by one at a half millisecond, which would let
 * food be settled later than the power change that follows it.
 */
export const gameMillisecondsAt = (clock: ClockSettings, at: number): number =>
  foodMillisecondsAt(calendarAt(clock, at)) - foodMillisecondsAt(clock.start);

const specOf = (def: PowerDeviceDef): Spec => {
  const { rate, amount, efficiency } = POWER_UNITS;
  const hums = 'hum' in def && def.hum !== undefined;
  switch (def.kind) {
    case 'generator':
      return {
        kind: def.kind,
        hums,
        priority: def.priority,
        output: exactUnits(def.outputWatts, rate),
        burn: exactUnits(def.burnLitresPerGameHour, rate),
        capacity: def.tank && exactUnits(def.tank.capacityLitres, amount),
        liquid: def.tank?.liquid,
      };
    case 'inexhaustible':
      return { kind: def.kind, hums, priority: def.priority, output: exactUnits(def.outputWatts, rate) };
    case 'solar': {
      const { night, dawn, day, dusk } = def.outputWatts;
      const output = { night, dawn, day, dusk };
      for (const phase of Object.keys(output) as DayPhase[]) {
        output[phase] = exactUnits(output[phase], rate);
      }
      return { kind: def.kind, hums, priority: def.priority, output };
    }
    case 'battery':
      return {
        kind: def.kind,
        hums,
        priority: def.priority,
        capacity: exactUnits(def.capacityWh, amount),
        charge: exactUnits(def.chargeEfficiency, efficiency),
        discharge: exactUnits(def.dischargeEfficiency, efficiency),
      };
    case 'consumer':
      return { kind: def.kind, hums, priority: def.priority, demand: exactUnits(def.demandWatts, rate) };
    case 'switch':
      return { kind: def.kind, hums, priority: def.priority };
    default:
      throw new Error('Unknown power device kind');
  }
};

const safe = (value: number): number => {
  if (!Number.isSafeInteger(value)) {
    throw new Error('Power units out of range');
  }
  return value;
};
// Float division can land one off the exact quotient of large integers.
const floorDiv = (dividend: number, divisor: number): number => {
  const quotient = Math.floor(dividend / divisor);
  if (quotient * divisor > dividend) {
    return quotient - 1;
  }
  return (quotient + 1) * divisor <= dividend ? quotient + 1 : quotient;
};
const ceilDiv = (dividend: number, divisor: number): number => -floorDiv(-dividend, divisor);

const compareId = (a: string, b: string): number => {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
};
const priorityOrder = (a: Device, b: Device): number => a.spec.priority - b.spec.priority || compareId(a.id, b.id);
const resource = (device: Device): number =>
  device.spec.kind === 'generator' ? device.fuelUnits : device.storedMicrojoules;
const transferDuration = (transfer: Transfer): number =>
  ceilDiv(Math.abs(transfer.limit - resource(transfer.device)), Math.abs(transfer.perGameMillisecond));
const storesOf = (devices: readonly Device[], available: (deviceId: string) => boolean): Store[] =>
  devices.flatMap((device) =>
    device.enabled && available(device.id) && device.spec.kind === 'battery' ? [{ device, spec: device.spec }] : [],
  );

const validateResources = (entry: PowerDeviceState, spec: Spec): void => {
  if (
    (spec.kind !== 'generator' && entry.fuelUnits !== 0) ||
    (spec.kind === 'generator' && spec.capacity !== undefined && entry.fuelUnits > spec.capacity) ||
    (spec.kind !== 'battery' && entry.storedMicrojoules !== 0) ||
    (spec.kind === 'battery' && entry.storedMicrojoules > spec.capacity) ||
    (spec.kind !== 'consumer' && (entry.powered || entry.restartBlocked))
  ) {
    throw new Error('Invalid power device resources');
  }
};

const production = (device: Device, phase: DayPhase, available: (deviceId: string) => boolean): number => {
  const { spec } = device;
  if (!(device.enabled && available(device.id))) {
    return 0;
  }
  if ((spec.kind === 'generator' && device.fuelUnits > 0) || spec.kind === 'inexhaustible') {
    return spec.output;
  }
  return spec.kind === 'solar' ? spec.output[phase] : 0;
};

// Rates round once per balance, always the same way, so a split at a tick cannot change them.
const storageTransfer = (stores: readonly Store[], remaining: number): Transfer[] => {
  const { efficiency } = POWER_UNITS;
  for (const { device, spec } of stores) {
    if (remaining > 0 && device.storedMicrojoules < spec.capacity) {
      const perGameMillisecond = floorDiv(safe(remaining * spec.charge), efficiency);
      return perGameMillisecond > 0 ? [{ device, perGameMillisecond, limit: spec.capacity }] : [];
    }
    if (remaining < 0 && device.storedMicrojoules > 0) {
      return [{ device, perGameMillisecond: -ceilDiv(safe(-remaining * efficiency), spec.discharge), limit: 0 }];
    }
  }
  return [];
};

export class PowerNetwork {
  private readonly devices = new Map<string, Device>();
  private links: PowerLink[];
  private readonly graph: PowerGraph;
  private atGameMilliseconds: number;
  private readonly phases: readonly { readonly gameMilliseconds: number; readonly phase: DayPhase }[];
  private readonly tickGameMilliseconds: number;
  private readonly startGameMilliseconds: number;
  private readonly clock: ClockSettings;
  private readonly work: PowerWork | undefined;
  private readonly available: (deviceId: string) => boolean;
  private readonly registry: PowerEnvironment['registry'];

  constructor(environment: PowerEnvironment, state: unknown, work?: PowerWork) {
    this.work = work;
    this.available = environment.available ?? (() => true);
    const { registry, tuning, cycle, clock } = environment;
    const start = unitCount(clock.start, POWER_UNITS.gameMillisecondsPerGameSecond);
    if (!(Number.isFinite(clock.ratio) && clock.ratio > 0 && start !== undefined && start >= 0)) {
      throw new Error('Invalid power clock');
    }
    this.clock = { ...clock };
    this.startGameMilliseconds = start;
    const tick = unitCount(
      parse(PowerTuningSchema, tuning).tickSimSeconds,
      clock.ratio * POWER_UNITS.gameMillisecondsPerGameSecond,
    );
    if (!tick) {
      throw new Error('Invalid power tuning');
    }
    this.tickGameMilliseconds = tick;
    const saved = parse(PowerStateSchema, state);
    this.atGameMilliseconds = saved.atGameMilliseconds;
    this.registry = registry;
    for (const entry of saved.devices) {
      this.addDevice(entry);
    }
    this.links = this.orderedLinks(saved.links);
    this.graph = new PowerGraph(this.wiring(this.links));
    const day = dayPhaseAt(cycle, 0);
    const boundaries = new Map<number, DayPhase>();
    for (const timeOfDay of [0, day.dawn, day.sunrise, day.sunset, day.nightfall].sort((a, b) => a - b)) {
      boundaries.set(
        Math.round(timeOfDay * POWER_UNITS.gameMillisecondsPerGameSecond),
        dayPhaseAt(cycle, timeOfDay).phase,
      );
    }
    this.phases = [...boundaries].map(([gameMilliseconds, phase]) => ({ gameMilliseconds, phase }));
  }

  private addDevice(entry: PowerDeviceState): void {
    const definition = this.registry.powerDevices.get(entry.type);
    if (!definition || this.devices.has(entry.id)) {
      throw new Error('Unknown power device type or duplicate identity');
    }
    const spec = specOf(parse(PowerDeviceSchema, definition));
    validateResources(entry, spec);
    this.devices.set(entry.id, { ...entry, spec });
  }

  private orderedLinks(
    links: readonly PowerLink[],
    exists: (id: string) => boolean = (id) => this.devices.has(id),
  ): PowerLink[] {
    // Identity order, so the state does not depend on the order wiring was derived in.
    return links
      .map((link) => {
        if (!(exists(link.from) && exists(link.to))) {
          throw new Error('Invalid power link endpoint');
        }
        return { ...link };
      })
      .sort((a, b) => compareId(a.from, b.from) || compareId(a.to, b.to));
  }

  private wiring(links: readonly PowerLink[]) {
    const connected = (id: string): boolean => {
      const device = this.device(id);
      return device.spec.kind !== 'switch' || device.enabled;
    };
    return {
      nodes: [...this.devices.keys()],
      wires: links
        .filter(({ from, to }) => connected(from) && connected(to))
        .map(({ from, to }) => [from, to] as const),
    };
  }

  snapshot(): PowerState {
    return {
      atGameMilliseconds: this.atGameMilliseconds,
      devices: [...this.devices.values()]
        .sort((a, b) => compareId(a.id, b.id))
        .map(({ spec: _, ...entry }) => ({ ...entry })),
      links: this.links.map((link) => ({ ...link })),
    };
  }

  enabled(id: string): boolean | undefined {
    return this.devices.get(id)?.enabled;
  }

  /** Whether a generator has nothing to burn, so it cannot be switched on. */
  isDry(id: string): boolean {
    const device = this.device(id);
    return device.spec.kind === 'generator' && device.fuelUnits === 0;
  }

  isPowered(id: string): boolean {
    return this.device(id).powered;
  }

  /** How often a device has started working; 0 for one that never did. */
  starts(id: string): number {
    return this.device(id).starts;
  }

  isProducing(id: string): boolean {
    return production(this.device(id), this.solar().phase, this.available) > 0;
  }

  /** Whether a consumer asks for power now, by the answer the balance admits it by. */
  requests(id: string): boolean {
    const device = this.device(id);
    return device.spec.kind === 'consumer' && this.requesting(device);
  }

  /**
   * What the grid a device is wired into asks of its sources and what they produce now, in rate units, so a gauge reads
   * the same requests and production the balance admits by. Demand counts every requesting consumer, served or shed,
   * so a load the sources cannot carry shows as more than their output; `stored` is whether any battery holds energy.
   */
  load(id: string): { readonly demand: number; readonly production: number; readonly stored: boolean } {
    this.device(id);
    const { phase } = this.solar();
    const devices = this.graph.components.find((members) => members.includes(id))!.map((member) => this.device(member));
    let demand = 0;
    let output = 0;
    for (const device of devices) {
      output += production(device, phase, this.available);
      demand += device.spec.kind === 'consumer' && this.requesting(device) ? device.spec.demand : 0;
    }
    const stored = storesOf(devices, this.available).some(({ device }) => device.storedMicrojoules > 0);
    return { demand, production: output, stored };
  }

  /** `time` in game milliseconds since simulation time 0, as the work it moves counts it. */
  get gameMilliseconds(): number {
    return this.atGameMilliseconds;
  }

  /** The time the network's state, and the work it moves, stands at. */
  get time(): SimTimestamp {
    return this.simAt(this.atGameMilliseconds);
  }

  tick(): readonly PowerTransition[] {
    return this.run(safe(this.atGameMilliseconds + this.tickGameMilliseconds));
  }

  setEnabled(at: SimTimestamp, id: string, enabled: boolean): readonly PowerTransition[] {
    const device = this.device(id);
    const changes = [...this.advance(at)];
    device.enabled = enabled;
    this.graph.replaceWiring(this.wiring(this.links));
    changes.push(...this.advance(at));
    return changes;
  }

  /**
   * A generator's tank as one end of a pour; undefined for a device that takes no fuel. Its volume rounds up, so the
   * room left never overstates what fits: a generator burns in finer units than a vessel holds.
   */
  tank(id: string): LiquidEnd | undefined {
    const device = this.device(id);
    if (device.spec.kind !== 'generator' || device.spec.capacity === undefined) {
      return undefined;
    }
    const { capacity, liquid } = device.spec;
    const { fuelUnitsPerMicrolitre } = POWER_UNITS;
    const volumeMicrolitres = ceilDiv(device.fuelUnits, fuelUnitsPerMicrolitre);
    return {
      accepts: [liquid!],
      capacityMicrolitres: floorDiv(capacity, fuelUnitsPerMicrolitre),
      contents: volumeMicrolitres === 0 ? { kind: 'empty' } : { kind: 'filled', liquid: liquid!, volumeMicrolitres },
    };
  }

  /** Pours fuel into a generator's tank at `at`, and returns how much of the offer it had room for. */
  refuel(
    at: SimTimestamp,
    id: string,
    microlitres: number,
  ): { readonly microlitres: number; readonly transitions: readonly PowerTransition[] } {
    const device = this.device(id);
    if (
      device.spec.kind !== 'generator' ||
      device.spec.capacity === undefined ||
      !Number.isSafeInteger(microlitres) ||
      microlitres < 0
    ) {
      throw new Error('Invalid generator refuelling');
    }
    const transitions = [...this.advance(at)];
    const { fuelUnitsPerMicrolitre } = POWER_UNITS;
    // Room rounds down, as `tank` rounds the volume up, so a generator never passes its capacity.
    const taken = Math.min(microlitres, floorDiv(device.spec.capacity - device.fuelUnits, fuelUnitsPerMicrolitre));
    device.fuelUnits += taken * fuelUnitsPerMicrolitre;
    transitions.push(...this.advance(at));
    return { microlitres: taken, transitions };
  }

  /**
   * Replaces the links at `at`, after the earlier interval settles under the old ones. `devices` changes which devices
   * exist with it: `join` adds new ones in their starting state and `leave` takes ids away, so a piece built or destroyed
   * in play is wired from the same instant.
   */
  rewire(
    at: SimTimestamp,
    links: readonly PowerLink[],
    devices: { readonly join?: readonly PowerDeviceState[]; readonly leave?: readonly string[] } = {},
  ): readonly PowerTransition[] {
    const leave = new Set(devices.leave);
    const join = (devices.join ?? []).map((entry) => parse(DeviceStateSchema, entry));
    if (
      [...leave].some((id) => !this.devices.has(id)) ||
      join.some(({ id }, i) => (this.devices.has(id) && !leave.has(id)) || join.findIndex((e) => e.id === id) !== i)
    ) {
      throw new Error('Unknown power device or duplicate identity');
    }
    const next = this.orderedLinks(
      links.map((link) => parse(LinkSchema, link)),
      (id) => (this.devices.has(id) && !leave.has(id)) || join.some((entry) => entry.id === id),
    );
    const changes = [...this.advance(at)];
    for (const id of leave) {
      this.devices.delete(id);
    }
    for (const entry of join) {
      this.addDevice(entry);
    }
    this.graph.replaceWiring(this.wiring(next));
    this.links = next;
    changes.push(...this.advance(at));
    return changes;
  }

  /** Balances at the settled time without letting any pass, so service follows the wiring from that instant. */
  rebalance(): readonly PowerTransition[] {
    return this.run(this.atGameMilliseconds);
  }

  /** `advance`, but nothing at all where no time would pass, so it is safe while the wiring is being changed. */
  catchUp(to: SimTimestamp): readonly PowerTransition[] {
    return gameMillisecondsAt(this.clock, to) > this.atGameMilliseconds ? this.advance(to) : [];
  }

  advance(to: SimTimestamp): readonly PowerTransition[] {
    const target = gameMillisecondsAt(this.clock, to);
    if (!Number.isSafeInteger(target) || target < this.atGameMilliseconds) {
      throw new Error('Power time must be finite and monotonic');
    }
    return this.run(target);
  }

  private device(id: string): Device {
    const device = this.devices.get(id);
    if (!device) {
      throw new Error('Unknown power device');
    }
    return device;
  }

  private simAt(gameMilliseconds: number): SimTimestamp {
    return simTimestamp(simTimeAtElapsed(this.clock, gameMilliseconds / POWER_UNITS.gameMillisecondsPerGameSecond));
  }

  private solar(): { phase: DayPhase; next: number } {
    const start = this.startGameMilliseconds;
    const day = floorDiv(start + this.atGameMilliseconds, DAY_MILLISECONDS);
    let phase: DayPhase = 'night';
    let previous = Number.NEGATIVE_INFINITY;
    let next = Number.POSITIVE_INFINITY;
    for (let offset = -1; offset <= 1; offset++) {
      for (const event of this.phases) {
        const at = (day + offset) * DAY_MILLISECONDS + event.gameMilliseconds - start;
        if (at <= this.atGameMilliseconds && at > previous) {
          previous = at;
          ({ phase } = event);
        } else if (at > this.atGameMilliseconds) {
          next = Math.min(next, at);
        }
      }
    }
    return { phase, next };
  }

  private storageAllowed(consumer: Device, stores: readonly Store[]): boolean {
    if (!stores.some(({ device }) => device.storedMicrojoules > 0)) {
      return false;
    }
    return !consumer.restartBlocked || stores.every(({ device, spec }) => device.storedMicrojoules === spec.capacity);
  }

  private remainingWork(id: string): number | undefined {
    const remaining = this.work?.remainingGameMilliseconds(id);
    if (remaining !== undefined && (!Number.isSafeInteger(remaining) || remaining < 0)) {
      throw new Error('Power work must have a nonnegative safe integer remaining duration');
    }
    return remaining;
  }

  /** Whether a consumer asks for power now: switched on, able to draw where it stands, and not idle. */
  private requesting(consumer: Device): boolean {
    return consumer.enabled && this.available(consumer.id) && this.remainingWork(consumer.id) !== 0;
  }

  /**
   * Whether a consumer would be served if it asked now. Equal priorities go by identity, so it answers no where asking
   * would take the place of one that is served.
   */
  wouldServe(id: string): boolean {
    const asked = this.device(id);
    if (!(asked.spec.kind === 'consumer' && asked.enabled && this.available(id))) {
      return false;
    }
    const devices = this.graph.components
      .find((members) => members.includes(id))!
      .map((member) => this.device(member))
      .sort(priorityOrder);
    const { phase } = this.solar();
    const supply = devices.reduce((sum, device) => sum + production(device, phase, this.available), 0);
    const { served } = this.admission(
      devices,
      storesOf(devices, this.available),
      supply,
      (consumer) => consumer === asked || this.requesting(consumer),
    );
    return (
      served.has(asked) && devices.every((other) => !(other.powered && this.requesting(other)) || served.has(other))
    );
  }

  /** The admission rule: which asking consumers are served, in order, by the supply and then by storage. */
  private admission(
    devices: readonly Device[],
    stores: readonly Store[],
    supply: number,
    asks: (consumer: Device) => boolean,
  ): { readonly served: ReadonlySet<Device>; readonly remaining: number } {
    let remaining = supply;
    const served = new Set<Device>();
    for (const consumer of devices) {
      if (consumer.spec.kind !== 'consumer' || !asks(consumer)) {
        continue;
      }
      const { demand } = consumer.spec;
      if (demand <= remaining || this.storageAllowed(consumer, stores)) {
        remaining -= demand;
        served.add(consumer);
      }
    }
    return { served, remaining };
  }

  private admit(
    devices: readonly Device[],
    stores: readonly Store[],
    supply: number,
    changes: PowerTransition[],
  ): number {
    const { served, remaining } = this.admission(devices, stores, supply, (consumer) => this.requesting(consumer));
    for (const consumer of devices) {
      if (consumer.spec.kind !== 'consumer') {
        continue;
      }
      const powered = served.has(consumer);
      if (powered) {
        consumer.restartBlocked = false;
      } else if (this.requesting(consumer)) {
        consumer.restartBlocked = true;
      }
      if (powered !== consumer.powered) {
        consumer.powered = powered;
        changes.push({ at: this.simAt(this.atGameMilliseconds), consumerId: consumer.id, powered });
      }
    }
    return remaining;
  }

  private balance(phase: DayPhase, changes: PowerTransition[]): Transfer[] {
    const transfers: Transfer[] = [];
    for (const component of this.graph.components) {
      const devices = component.map((id) => this.device(id)).sort(priorityOrder);
      const stores = storesOf(devices, this.available);
      let supply = 0;
      for (const device of devices) {
        const output = production(device, phase, this.available);
        supply += output;
        if (output > 0 && device.spec.kind === 'generator') {
          transfers.push({ device, perGameMillisecond: -device.spec.burn, limit: 0 });
        }
      }
      const remaining = this.admit(devices, stores, supply, changes);
      transfers.push(...storageTransfer(stores, remaining));
    }
    return transfers;
  }

  private integrate(transfers: readonly Transfer[], elapsed: number): void {
    for (const transfer of transfers) {
      const { device } = transfer;
      const value =
        transferDuration(transfer) <= elapsed
          ? transfer.limit
          : resource(device) + transfer.perGameMillisecond * elapsed;
      if (device.spec.kind === 'generator') {
        device.fuelUnits = value;
      } else {
        device.storedMicrojoules = value;
      }
    }
  }

  /**
   * Counts each device that begins working at a balance. Every stop and start passes a balance, so none falls between
   * two looks of whatever senses the device.
   */
  private countStarts(phase: DayPhase): void {
    for (const device of this.devices.values()) {
      const running = device.powered || (device.spec.hums && production(device, phase, this.available) > 0);
      if (running && !device.running) {
        device.starts = safe(device.starts + 1);
      }
      device.running = running;
    }
  }

  /** A dry generator switches itself off, so fuel added later cannot restart it. */
  private switchOffDry(): void {
    for (const device of this.devices.values()) {
      if (device.spec.kind === 'generator' && device.fuelUnits === 0) {
        device.enabled = false;
      }
    }
  }

  private run(to: number): readonly PowerTransition[] {
    const changes: PowerTransition[] = [];
    for (;;) {
      // Before the return below, so a span ending on the dry instant ends switched off, as a longer one passes it.
      this.switchOffDry();
      const solar = this.solar();
      const transfers = this.balance(solar.phase, changes);
      this.countStarts(solar.phase);
      const served = [...this.devices.values()]
        .filter((device) => device.powered)
        .map((device) => device.id)
        .sort(compareId);
      this.work?.balanced?.(served);
      if (this.atGameMilliseconds === to) {
        return changes;
      }
      let elapsed = Math.min(
        Math.min(to, solar.next) - this.atGameMilliseconds,
        this.work?.boundary?.() ?? Number.POSITIVE_INFINITY,
      );
      for (const transfer of transfers) {
        elapsed = Math.min(elapsed, transferDuration(transfer));
      }
      for (const id of served) {
        const remaining = this.remainingWork(id);
        if (remaining !== undefined) {
          elapsed = Math.min(elapsed, remaining);
        }
      }
      this.integrate(transfers, elapsed);
      this.atGameMilliseconds += elapsed;
      this.work?.settle(elapsed, served);
    }
  }
}
