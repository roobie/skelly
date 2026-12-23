import type { BlockEntity } from './blockEntities.ts';
import { batteryCapacityMicrojoules, batteryEnergy, chargerCells } from './consumable.ts';
import { coreMessage } from './coreText.ts';
import type { Inventory, Plan, Target } from './inventory.ts';
import type { Item } from './items.ts';
import { combinedWork, type PowerEnvironment, PowerNetwork, type PowerState, type PowerWork } from './power.ts';
import { exactUnits, POWER_UNITS } from './powerContent.ts';
import type { SimTimestamp } from './time.ts';

type StartResult = { ok: true } | { ok: false; reason: string };

export interface ChargerEndpoint {
  readonly consumerId: string;
  /** A placed endpoint resolves its stable UID only after its column furnishes the whole piece. */
  readonly entityUid: number | undefined;
}

/** Item effects belong here; dispatch and elapsed-service boundaries belong to PowerNetwork. */
export class BatteryChargers implements PowerWork {
  readonly network: PowerNetwork;
  private atGameMilliseconds: number;
  private readonly endpoints = new Map<string, ChargerEndpoint>();
  private readonly inventory: Inventory;

  constructor(
    inventory: Inventory,
    environment: PowerEnvironment & { readonly otherWork?: PowerWork },
    state: PowerState,
    endpoints: readonly ChargerEndpoint[],
  ) {
    this.inventory = inventory;
    this.atGameMilliseconds = state.atGameMilliseconds;
    const uids = new Set<number>();
    for (const endpoint of endpoints) {
      const { consumerId, entityUid } = endpoint;
      const entity = entityUid === undefined ? undefined : inventory.entities.byUid(entityUid);
      const device = state.devices.find(({ id }) => id === consumerId);
      const invalidEntity =
        entityUid !== undefined && (!this.matchesEndpoint(entity, device?.type) || uids.has(entityUid));
      if (
        !device ||
        environment.registry.powerDevices.get(device.type)?.kind !== 'consumer' ||
        invalidEntity ||
        this.endpoints.has(consumerId)
      ) {
        throw new Error('Invalid charger endpoint');
      }
      this.endpoints.set(consumerId, endpoint);
      if (entityUid !== undefined) {
        uids.add(entityUid);
      }
    }
    for (const entity of inventory.entities.records) {
      if (entity.charging && !this.activeBoundary(entity, uids)) {
        throw new Error('Saved charger and power must share an active settlement boundary');
      }
    }
    const { otherWork } = environment;
    this.network = new PowerNetwork(environment, state, otherWork ? combinedWork(this, otherWork) : this);
  }

  /** Binds a charger built in play; its device joins the network in the rewire that follows. */
  bind(endpoint: ChargerEndpoint): void {
    const entity = endpoint.entityUid === undefined ? undefined : this.inventory.entities.byUid(endpoint.entityUid);
    if (this.endpoints.has(endpoint.consumerId) || !this.matchesEndpoint(entity, entity && this.deviceType(entity))) {
      throw new Error('Invalid charger endpoint');
    }
    this.endpoints.set(endpoint.consumerId, endpoint);
  }

  /** Unbinds a charger whose piece is gone; its job stopped before the piece went (`beforeRemove`). */
  unbind(consumerId: string): void {
    this.endpoints.delete(consumerId);
  }

  private deviceType(entity: BlockEntity): string | undefined {
    return this.inventory.registry.furniture.get(entity.type)?.power?.device;
  }

  private matchesEndpoint(entity: BlockEntity | undefined, deviceType: string | undefined): boolean {
    const furniture = entity && this.inventory.registry.furniture.get(entity.type);
    return Boolean(furniture?.charger && deviceType === furniture.power?.device);
  }

  private activeBoundary(entity: BlockEntity, uids: ReadonlySet<number>): boolean {
    return (
      uids.has(entity.uid) &&
      entity.charging?.atGameMilliseconds === this.atGameMilliseconds &&
      this.remaining(entity) > 0
    );
  }

  private entity(consumerId: string): BlockEntity | undefined {
    const uid = this.endpoints.get(consumerId)?.entityUid;
    return uid === undefined ? undefined : this.inventory.entities.byUid(uid);
  }

  private battery(entity: BlockEntity): Item | undefined {
    const spec = this.inventory.registry.furniture.get(entity.type)!.charger!;
    const grid = entity.pockets?.[spec.pocket];
    return grid?.length === 1 && grid[0]!.item.count === 1 ? grid[0]!.item : undefined;
  }

  private rate(entity: BlockEntity): number {
    const furniture = this.inventory.registry.furniture.get(entity.type)!;
    const device = this.inventory.registry.powerDevices.get(furniture.power!.device)!;
    if (device.kind !== 'consumer') {
      throw new Error('Charger needs a consumer');
    }
    const rate = exactUnits(device.demandWatts, POWER_UNITS.rate) * furniture.charger!.efficiency;
    if (!Number.isSafeInteger(rate) || rate <= 0) {
      throw new Error('Charger needs an exact positive energy rate');
    }
    return rate;
  }

  private remaining(entity: BlockEntity): number {
    const item = this.battery(entity);
    if (!item || item.uid !== entity.charging?.batteryUid || entity.carried) {
      throw new Error('Charger lost its owned battery');
    }
    return Math.ceil(
      (batteryCapacityMicrojoules(this.inventory.registry, item.type)! - batteryEnergy(this.inventory.registry, item)) /
        this.rate(entity),
    );
  }

  remainingGameMilliseconds(consumerId: string): number | undefined {
    if (!this.endpoints.has(consumerId)) {
      return undefined;
    }
    const entity = this.entity(consumerId);
    return entity?.charging ? this.remaining(entity) : 0;
  }

  settle(elapsed: number, served: readonly string[]): void {
    this.atGameMilliseconds += elapsed;
    for (const id of [...this.endpoints.keys()].sort()) {
      const entity = this.entity(id);
      if (!entity?.charging) {
        continue;
      }
      entity.charging.atGameMilliseconds = this.atGameMilliseconds;
      if (!served.includes(id)) {
        continue;
      }
      const battery = this.battery(entity)!;
      const capacity = batteryCapacityMicrojoules(this.inventory.registry, battery.type)!;
      // BigInt bounds the intermediate product even for a safe-integer absence; only bounded energy is saved.
      battery.batteryMicrojoules = Number(
        [
          BigInt(capacity),
          BigInt(batteryEnergy(this.inventory.registry, battery)) + BigInt(elapsed) * BigInt(this.rate(entity)),
        ].reduce((a, b) => (a < b ? a : b)),
      );
      battery.charges = undefined;
      if (battery.batteryMicrojoules === capacity) {
        entity.charging = undefined;
      }
      this.inventory.version += 1;
    }
  }

  /** Why `battery` cannot begin a job on `entity`, whoever asks: a job running, a cell of the wrong kind or charge. */
  private jobRefusal(entity: BlockEntity, battery: Item): StartResult | undefined {
    const spec = this.inventory.registry.furniture.get(entity.type)!.charger!;
    if (entity.charging || (entity.pockets?.[spec.pocket]?.length && this.battery(entity) !== battery)) {
      return { ok: false, reason: coreMessage(this.inventory.registry, 'inWork') };
    }
    const wrongBattery: StartResult = { ok: false, reason: coreMessage(this.inventory.registry, 'wrongBattery') };
    if (!chargerCells(this.inventory.registry.furniture.get(entity.type)!).includes(battery.type)) {
      return wrongBattery;
    }
    const energy = batteryEnergy(this.inventory.registry, battery);
    const capacity = batteryCapacityMicrojoules(this.inventory.registry, battery.type)!;
    if (energy === capacity) {
      return { ok: false, reason: coreMessage(this.inventory.registry, 'batteryFull') };
    }
    return Number.isSafeInteger(energy) && energy >= 0 && energy < capacity ? undefined : wrongBattery;
  }

  /**
   * What working a charger's START does: stop the job it is running, start the job its one cell can begin, or nothing
   * when it can do neither. The prompt, the world press and the command all read this answer.
   */
  pressAdmission(entity: BlockEntity): 'start' | 'stop' | undefined {
    if (entity.charging) {
      return 'stop';
    }
    const battery = this.battery(entity);
    return battery && !this.jobRefusal(entity, battery) ? 'start' : undefined;
  }

  /**
   * Starts the job a furnished charger was authored with: its one cell, already in the cradle, is charging from the
   * moment the piece stands. Reach does not apply, since no player does this.
   */
  preload(at: SimTimestamp, consumerId: string): StartResult {
    this.network.advance(at);
    const entity = this.entity(consumerId);
    const battery = entity && this.battery(entity);
    if (!(entity && battery)) {
      return { ok: false, reason: coreMessage(this.inventory.registry, 'wrongBattery') };
    }
    const refusal = this.jobRefusal(entity, battery);
    if (refusal) {
      return refusal;
    }
    entity.charging = { batteryUid: battery.uid, atGameMilliseconds: this.atGameMilliseconds };
    this.inventory.version += 1;
    this.network.advance(at);
    return { ok: true };
  }

  /** Loading uses the ordinary move admission, including reach and stack splitting. */
  start(at: SimTimestamp, consumerId: string, battery: Item): StartResult {
    this.network.advance(at);
    const entity = this.entity(consumerId);
    if (!entity || entity.carried || !this.inventory.canReachEntity(entity)) {
      return { ok: false, reason: coreMessage(this.inventory.registry, 'tooFar') };
    }
    const spec = this.inventory.registry.furniture.get(entity.type)!.charger!;
    const refusal = this.jobRefusal(entity, battery);
    if (refusal) {
      return refusal;
    }
    const energy = batteryEnergy(this.inventory.registry, battery);
    const plan: StartResult =
      this.battery(entity) === battery
        ? { ok: true }
        : this.inventory.move(battery, { kind: 'furniture', entity, pocket: spec.pocket }, 1);
    if (!plan.ok) {
      return plan;
    }
    const owned = this.battery(entity)!;
    owned.batteryMicrojoules = energy;
    owned.charges = undefined;
    entity.charging = { batteryUid: owned.uid, atGameMilliseconds: this.atGameMilliseconds };
    this.inventory.version += 1;
    this.network.advance(at);
    return { ok: true };
  }

  stop(at: SimTimestamp, consumerId: string): boolean {
    this.network.advance(at);
    const entity = this.entity(consumerId);
    if (!(entity && this.inventory.canReachEntity(entity))) {
      return false;
    }
    entity.charging = undefined;
    this.inventory.version += 1;
    this.network.advance(at);
    return true;
  }

  collect(at: SimTimestamp, consumerId: string, target: Target): Plan {
    this.network.advance(at);
    const entity = this.entity(consumerId);
    const battery = entity && this.battery(entity);
    if (!entity || entity.charging || !battery) {
      return { ok: false, reason: coreMessage(this.inventory.registry, 'inWork') };
    }
    return this.inventory.move(battery, target);
  }

  /**
   * Stops a charger's job before its piece moves, falls or is destroyed; what its pocket holds stays with the piece's
   * ordinary ruin or drop path. The charger stays a consumer, drawing again wherever it stands
   * (`src/core/sitePower.ts`, `SitePower.available`).
   */
  beforeRemove(at: SimTimestamp, consumerId: string): void {
    this.network.advance(at);
    const entity = this.entity(consumerId);
    if (entity?.charging) {
      entity.charging = undefined;
      this.inventory.version += 1;
      this.network.advance(at);
    }
  }
}
