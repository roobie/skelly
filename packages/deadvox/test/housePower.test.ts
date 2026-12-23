import { refusalText } from '@skelly/engine/internal/core/coreText.ts';
import { POWER_UNITS } from '@skelly/engine/internal/core/powerContent.ts';
import type { PlacedPowerDevice } from '@skelly/engine/internal/core/sitePower.ts';
import { simTimestamp } from '@skelly/engine/internal/core/time.ts';
import {
  applyReplayActionPayload,
  isReplayActionPayload,
  type ReplayCommandOwners,
} from '@skelly/engine/internal/game/replayCommands.ts';
import { chargerCells, Inventory } from '@skelly/engine/inventory';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { createSession, IDLE, makeConfig } from '@skelly/engine/session';
import { CHUNK, Chunk, createWorldSetup, makeScale, SitePower, toChunk, type Vec3, World } from '@skelly/engine/world';
import { ChunkMeshes } from '@skelly/presentation/render';
import { describe, expect, it, vi } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { startupContent } from './baseRegistry.ts';
import { BASE_CLOCK, BASE_DAY_CYCLE } from './dayPhaseFixture.ts';
import { quietMesherSource } from './fixtures/quietMesherSource.ts';
import { bluntBlowLanding } from './pieceBlows.ts';
import { contentLookup, encodeFixture, formatVersion } from './snapshotTestSupport.ts';

vi.mock('@skelly/engine/internal/game/streamer.ts', () => {
  class Streamer {}
  // biome-ignore lint/style/useNamingConvention: the mocked module exports this class name.
  return { Streamer };
});

const content = startupContent();
const base = content.registry;
const config = { ...makeConfig(7, 16, content), site: 'testHouse' };
const setup = createWorldSetup(config, new ChunkMeshes(config.scale.blockSize, base), quietMesherSource());
const house = setup.powerDevices;
const kind = (device: PlacedPowerDevice) => base.powerDevices.get(base.furniture.get(device.type)!.power!.device)!.kind;
const loads = house.filter((device) => kind(device) === 'consumer');

// Keep the house's electrical content but put the controls and appliance in reach together: each device takes the
// nearest free cell around the spawn, clear of the player's own, so the house may gain devices. Lamps and the generator
// stand loose, so the player can move one off its wiring.
const around = Array.from({ length: 81 }, (_, i): [number, number] => [(i % 9) - 4, Math.floor(i / 9) - 4])
  .filter(([x, z]) => Math.abs(x) > 1 || Math.abs(z) > 1)
  .sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
const devices = house.map((device, index): PlacedPowerDevice => {
  const [x, z] = around[index]!;
  const pos: Vec3 = [x, 1, z];
  return {
    type: device.type,
    pos,
    grid: device.grid,
    entitySpec: {
      type: device.type,
      pos,
      size: [1, 1, 1],
      facing: 'n',
      ...(base.furniture.get(device.type)!.power!.light || kind(device) === 'generator' ? {} : { fixed: true }),
    },
  };
});
const registry = {
  ...base,
  furniture: new Map(
    [...base.furniture].map(([id, def]) => [id, { ...def, size: [1, 1, 1] as Vec3, shape: undefined }]),
  ),
};
// The pieces arrive with their columns, as a streamed site's do, so a destroyed piece reads gone rather than not yet
// streamed in.
const inColumn = (cx: number, cz: number) =>
  devices.filter(({ pos }) => toChunk(pos[0]) === cx && toChunk(pos[2]) === cz);
const source = {
  furnitureIn: (cx: number, cz: number) => inColumn(cx, cz).map(({ entitySpec }) => ({ spec: entitySpec!, loot: [] })),
  lootPointsIn: () => [],
  supplySourcesIn: () => [],
  actorsIn: () => [],
};
const columns = [
  [-1, -1],
  [-1, 0],
  [0, -1],
  [0, 0],
] as const;
/** A fresh fixture switches its generator on as the player would, unless `asFound` leaves it as found. */
const fixture = (
  start = 0,
  restore?: SaveSnapshot,
  { far = false, pace = 1, asFound = far }: { far?: boolean; pace?: number; asFound?: boolean } = {},
) => {
  const world = new World();
  // Generated ground at the floor the session's `isSolid` stands the player on, across the columns around the spawn,
  // so a piece set down in reach lands on it as it would in a streamed world.
  const floor = registry.blockIds.get('stone')!;
  for (const [cx, cz] of columns) {
    const chunk = new Chunk(cx, 0, cz);
    for (let x = 0; x < CHUNK; x++) {
      for (let z = 0; z < CHUNK; z++) {
        chunk.set(x, 0, z, floor);
      }
    }
    world.addChunk(chunk);
  }
  const session = createSession({
    registry: { ...registry, dayCycle: { ...BASE_DAY_CYCLE, clockRatio: BASE_DAY_CYCLE.clockRatio * pace } },
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    scale: makeScale(0.5),
    seed: 7,
    start,
    ...(restore ? { restore } : {}),
    spawn: far ? [50, 1, 50] : [0, 1, 0],
    ready: () => true,
    isSolid: (_x, y) => y === 0,
    isOpaque: () => false,
    powerDevices: devices,
    controls: {
      active: () => true,
      intent: () => IDLE,
      yaw: () => 0,
      pitch: () => 0,
      walking: () => true,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });
  if (!restore) {
    for (const [cx, cz] of columns) {
      session.onColumn(cx, cz, source);
    }
  }
  session.sim.paused = false;
  const control = (role: 'generator' | 'switch' | 'consumer') => {
    const device = devices.find(
      (entry) =>
        kind(entry) === role &&
        (role !== 'consumer' ||
          (base.furniture.get(entry.type)!.container && !base.furniture.get(entry.type)!.charger)),
    )!;
    return [...session.entities.records].find((entity) => entity.type === device.type)!;
  };
  const powered = () =>
    devices.filter((device) => kind(device) === 'consumer').map((device) => session.power!.isPowered(device));
  const command = (role: 'generator' | 'switch' | 'consumer', enabled: boolean) => {
    const payload = { kind: 'power.set' as const, entityUid: control(role).uid, enabled };
    if (!isReplayActionPayload(payload)) {
      throw new Error('Invalid fixture command');
    }
    return applyReplayActionPayload(payload, { power: session.powerControl } as ReplayCommandOwners);
  };
  if (!(restore || asFound)) {
    const refusal = command('generator', true);
    if (refusal) {
      throw new Error(refusalText(refusal));
    }
  }
  const loadCharger = () => {
    const entity = [...session.entities.records].find((piece) => base.furniture.get(piece.type)!.charger)!;
    session.entities.markSearched(entity);
    const def = base.furniture.get(entity.type)!;
    const spec = def.charger!;
    const cell = session.inventory.create(chargerCells(def)[0]!);
    cell.charges = 0;
    if (!session.inventory.add(cell, { kind: 'hand', side: 'right' })) {
      throw new Error('Could not hold fixture cell');
    }
    const moved = session.inventory.move(cell, { kind: 'furniture', entity, pocket: spec.pocket });
    if (!moved.ok) {
      throw new Error(moved.reason);
    }
    const refusal = session.chargerControl(entity.uid, 'start');
    if (refusal) {
      throw new Error(refusal);
    }
  };
  return {
    session,
    command,
    control,
    powered,
    loadCharger,
    snapshot: () => session.snapshot({ worldId: 'power-fixture', characterId: 'survivor' }),
  };
};

describe('house supply and player controls', () => {
  it('supplies authored layouts without streaming, including the house mixed sources and appliances', () => {
    expect(house.length).toBeGreaterThan(0);
    for (const role of ['generator', 'battery', 'solar', 'switch']) {
      expect(house.some((device) => kind(device) === role)).toBe(true);
    }
    expect(loads.some((device) => base.furniture.get(device.type)!.power!.light)).toBe(true);
    expect(loads.some((device) => base.furniture.get(device.type)!.charger)).toBe(true);
    expect(
      loads.some((device) => base.furniture.get(device.type)!.container && !base.furniture.get(device.type)!.charger),
    ).toBe(true);
    const grid = new SitePower({
      registry: base,
      devices: house,
      inventory: new Inventory(base),
      clock: BASE_CLOCK,
      cycle: BASE_DAY_CYCLE,
      blockSize: 0.5,
    });
    const ordinaryLoads = loads.filter((device) => !base.furniture.get(device.type)!.charger);
    expect(ordinaryLoads.length).toBeGreaterThan(0);
    expect(ordinaryLoads.every((device) => grid.isPowered(device))).toBe(true);
  });

  it('finds the generator off, so at night with empty storage the house has no supply until the player starts it', () => {
    const f = fixture(0, undefined, { asFound: true });
    const generator = f.control('generator');
    expect(f.session.power!.control(generator)?.enabled).toBe(false);
    expect(f.session.power!.control(f.control('consumer'))?.supply).toBe('noSupply');
    expect(f.command('generator', true)).toBeUndefined();
    expect(f.session.power!.control(f.control('consumer'))?.supply).toBe('powered');
  });

  it('switches one consumer independently and preserves its requested state through a save', async () => {
    const f = fixture(43_200);
    const consumer = f.control('consumer');
    const device = devices.find(({ type }) => type === consumer.type)!;
    const otherLoads = devices.filter((entry) => kind(entry) === 'consumer' && entry !== device);
    expect(otherLoads.length).toBeGreaterThan(0);
    const before = otherLoads.map((entry) => f.session.power!.isPowered(entry));
    expect(consumer.pockets).toBeDefined();
    expect(f.session.power!.controlAt(consumer, undefined)).toBeUndefined();
    expect(f.session.power!.isPowered(device)).toBe(true);
    expect(f.command('consumer', false)).toBeUndefined();
    expect(f.session.power!.control(consumer)?.enabled).toBe(false);
    expect(f.session.power!.isPowered(device)).toBe(false);
    expect(otherLoads.map((entry) => f.session.power!.isPowered(entry))).toEqual(before);
    const decoded = await decodeSave(await encodeFixture(f.snapshot()), { version: formatVersion, contentLookup });
    const restored = fixture(43_200, decoded.snapshot);
    expect(restored.session.power!.control(restored.control('consumer'))?.enabled).toBe(false);
    expect(restored.session.power!.isPowered(device)).toBe(false);
    expect(restored.command('consumer', true)).toBeUndefined();
    expect(restored.session.power!.isPowered(device)).toBe(true);
  });

  it('reads a consumer moved out of every building as not wired in, keeping its switch on through a save', async () => {
    const f = fixture(43_200);
    const lamp = [...f.session.entities.records].find((entity) => base.furniture.get(entity.type)!.power?.light)!;
    const device = devices.find(({ type, pos }) => type === lamp.type && pos.every((v, axis) => v === lamp.pos[axis]))!;
    const home: Vec3 = [...device.pos];
    const [x, z] = around[devices.length]!;
    expect(f.session.power!.isPowered(device)).toBe(true);
    expect(f.session.liftFurniture(lamp.uid)).toBeUndefined();
    expect(f.session.power!.isPowered(device)).toBe(false);
    expect(f.session.placeFurniture([x, 1, z])).toBeUndefined();
    expect(f.session.power!.control(lamp)).toEqual({ id: expect.any(String), enabled: true, supply: 'unwired' });
    expect(f.session.power!.isPowered(device)).toBe(false);
    const decoded = await decodeSave(await encodeFixture(f.snapshot()), { version: formatVersion, contentLookup });
    const restored = fixture(43_200, decoded.snapshot);
    const moved = restored.session.entities.byUid(lamp.uid)!;
    expect(restored.session.power!.control(moved)).toEqual({
      id: expect.any(String),
      enabled: true,
      supply: 'unwired',
    });
    expect(restored.session.power!.isPowered(device)).toBe(false);
    expect(restored.session.liftFurniture(moved.uid)).toBeUndefined();
    expect(restored.session.placeFurniture(home)).toBeUndefined();
    expect(restored.session.power!.isPowered(device)).toBe(true);
  });

  it('hums a running generator where it stands, wired in or not, and powers the house only from its wiring', () => {
    const f = fixture(0);
    const generator = f.control('generator');
    const home: Vec3 = [...devices.find(({ type }) => type === generator.type)!.pos];
    const [x, z] = around[devices.length]!;
    const hum = () => f.session.power!.sounds().map(({ pos: [hx, , hz] }) => [Math.floor(hx), Math.floor(hz)]);
    expect(hum()).toEqual([[home[0], home[2]]]);
    expect(f.powered().some(Boolean)).toBe(true);
    expect(f.session.liftFurniture(generator.uid)).toBeUndefined();
    expect(hum()).toEqual([]);
    expect(f.powered().some(Boolean)).toBe(false);
    // Out of every building it still runs, on its kept switch, so it hums there but feeds nothing.
    expect(f.session.placeFurniture([x, 1, z])).toBeUndefined();
    expect(f.session.power!.control(generator)?.enabled).toBe(true);
    expect(hum()).toEqual([[x, z]]);
    expect(f.powered().some(Boolean)).toBe(false);
    expect(f.command('generator', false)).toBeUndefined();
    expect(hum()).toEqual([]);
    expect(f.command('generator', true)).toBeUndefined();
    expect(f.session.liftFurniture(generator.uid)).toBeUndefined();
    expect(f.session.placeFurniture(home)).toBeUndefined();
    expect(hum()).toEqual([[home[0], home[2]]]);
    expect(f.powered().some(Boolean)).toBe(true);
  });

  it('reads an idle charger as idle, not shed, while its grid has power to give', () => {
    const f = fixture(43_200);
    const charger = [...f.session.entities.records].find((piece) => base.furniture.get(piece.type)!.charger)!;
    expect(f.session.power!.control(charger)).toEqual({ id: expect.any(String), enabled: true, supply: 'idle' });
    f.loadCharger();
    f.session.frame(0.1);
    expect(f.session.power!.control(charger)?.supply).toBe('powered');
  });

  it('reads a grid with nothing to give as no load and its consumers as without power', () => {
    const f = fixture();
    const generator = f.control('generator');
    expect(f.command('generator', false)).toBeUndefined();
    expect(f.session.power!.control(f.control('consumer'))?.supply).toBe('noSupply');
    const charger = [...f.session.entities.records].find((piece) => base.furniture.get(piece.type)!.charger)!;
    expect(f.session.power!.control(charger)?.supply, 'an idle charger too').toBe('noSupply');
    expect(f.session.power!.gridLoad(generator)).toBe(0);
  });

  it('cuts and restores every active house consumer with the generator at night and empty storage', () => {
    const f = fixture();
    f.loadCharger();
    expect(f.powered().length).toBeGreaterThan(0);
    expect(f.powered().every(Boolean)).toBe(true);
    expect(
      f.session
        .power!.network.snapshot()
        .devices.filter((device) => base.powerDevices.get(device.type)!.kind === 'battery')
        .every((device) => device.storedMicrojoules === 0),
    ).toBe(true);
    expect(f.command('generator', false)).toBeUndefined();
    expect(f.powered().every((powered) => !powered)).toBe(true);
    expect(f.command('generator', true)).toBeUndefined();
    expect(f.powered().every(Boolean)).toBe(true);
  });

  it.each([0, 43_200])('leaves solar and storage independent when the generator stops at start %s', (start) => {
    const f = fixture(start);
    f.loadCharger();
    f.session.frame(0.1);
    expect(f.command('generator', false)).toBeUndefined();
    const sources = f.session
      .power!.network.snapshot()
      .devices.filter((device) => ['solar', 'battery'].includes(base.powerDevices.get(device.type)!.kind));
    expect(sources.length).toBeGreaterThan(0);
    expect(sources.every((device) => device.enabled)).toBe(true);
    expect(sources.some((device) => device.storedMicrojoules > 0)).toBe(true);
    expect(f.powered().every(Boolean)).toBe(true);
  });

  it('cuts and restores every consumer with the breaker while all sources remain available', () => {
    const f = fixture(43_200);
    f.loadCharger();
    f.session.frame(1.5);
    expect(f.powered().every(Boolean)).toBe(true);
    expect(f.snapshot().world.power!.devices.some((device) => device.storedMicrojoules > 0)).toBe(true);
    expect(f.command('switch', false)).toBeUndefined();
    expect(f.powered().every((powered) => !powered)).toBe(true);
    const sources = f.session
      .power!.network.snapshot()
      .devices.filter((device) => ['generator', 'solar', 'battery'].includes(base.powerDevices.get(device.type)!.kind));
    expect(sources.every((device) => device.enabled)).toBe(true);
    expect(f.command('switch', true)).toBeUndefined();
    expect(f.powered().every(Boolean)).toBe(true);
  });

  it('settles and disconnects a destroyed generator instead of leaving phantom supply', () => {
    const f = fixture();
    f.loadCharger();
    const generator = f.control('generator');
    expect(f.powered().every(Boolean)).toBe(true);
    const { durability } = registry.furniture.get(generator.type)!.breach;
    expect(f.session.bashFurniture(generator, bluntBlowLanding(registry, generator.type, durability))).toBe('ruined');
    expect(f.session.entities.byUid(generator.uid)).toBeUndefined();
    expect(f.powered().every((powered) => !powered)).toBe(true);
  });

  it('runs and hums nothing from a ruined generator still standing because its drops have no room', () => {
    const f = fixture();
    const generator = f.control('generator');
    expect(f.session.power!.sounds()).not.toEqual([]);
    // What a refused ruin leaves: the piece at full damage, still standing where it was wired.
    expect(f.session.entities.ruin(generator)).toBe('ruined');
    expect(f.session.entities.byUid(generator.uid)).toBe(generator);
    expect(f.powered().every((powered) => !powered)).toBe(true);
    expect(f.session.power!.sounds()).toEqual([]);
  });

  it('cuts what a ruined breaker still standing fed, keeping its switch closed', () => {
    const f = fixture();
    const breaker = f.control('switch');
    expect(f.powered().some(Boolean)).toBe(true);
    expect(f.session.entities.ruin(breaker)).toBe('ruined');
    expect(f.session.entities.byUid(breaker.uid)).toBe(breaker);
    expect(f.powered().some(Boolean)).toBe(false);
    expect(f.session.power!.control(breaker)?.enabled).toBe(true);
  });

  it('neither charges nor reports stored energy from a ruined battery still standing', () => {
    const f = fixture(43_200);
    const batteryDevice = devices.find((device) => kind(device) === 'battery')!;
    const battery = [...f.session.entities.records].find((entity) => entity.type === batteryDevice.type)!;
    const stored = () =>
      f.session.power!.network.snapshot().devices.find((device) => device.type === batteryDevice.type)!
        .storedMicrojoules;
    f.session.frame(1);
    expect(stored()).toBeGreaterThan(0);
    expect(f.session.entities.ruin(battery)).toBe('ruined');
    expect(f.session.entities.byUid(battery.uid)).toBe(battery);
    const left = stored();
    f.session.frame(1);
    expect(stored()).toBe(left);
    const { id } = f.session.power!.network.snapshot().devices.find((device) => device.type === batteryDevice.type)!;
    expect(f.session.power!.network.load(id).stored).toBe(false);
  });

  // Each row commands the opposite of the piece's found state, so an accepted command would change power.
  it.each([
    ['generator', true],
    ['switch', false],
  ] as const)('refuses the %s action out of reach without changing power', (role, enabled) => {
    const f = fixture(0, undefined, { far: true });
    const before = f.session.power!.network.snapshot();
    expect(f.command(role, enabled)).toBeTypeOf('string');
    expect(f.session.power!.network.snapshot()).toEqual(before);
  });

  it('round-trips an open breaker, stopped generator and stored energy through save/load', async () => {
    const f = fixture(43_200);
    f.loadCharger();
    f.session.frame(0.1);
    expect(f.command('switch', false)).toBeUndefined();
    expect(f.command('generator', false)).toBeUndefined();
    const saved = f.snapshot();
    const decoded = await decodeSave(await encodeFixture(saved), { version: formatVersion, contentLookup });
    const restored = fixture(43_200, decoded.snapshot);
    expect(restored.session.power!.snapshot()).toEqual(saved.world.power);
    expect(restored.powered().every((powered) => !powered)).toBe(true);
    expect(restored.command('switch', true)).toBeUndefined();
    expect(restored.powered().every(Boolean)).toBe(true);
  });

  it('neither drains nor supplies when the day length changes across a save, and settles the open tick before it saves', async () => {
    const pace = 3;
    const f = fixture();
    f.loadCharger();
    // Between two power ticks, so the save has an open interval to settle, at the pace it was played at.
    f.session.frame(0.13);
    const { atGameMilliseconds: ticked } = f.session.power!.network.snapshot();
    const saved = f.snapshot();
    const decoded = await decodeSave(await encodeFixture(saved), { version: formatVersion, contentLookup });
    const restored = fixture(0, decoded.snapshot, { pace });
    const { network } = restored.session.power!;
    expect(restored.session.power!.snapshot()).toEqual(saved.world.power);
    const boundary = simTimestamp(restored.session.sim.time);
    f.session.power!.network.advance(boundary);
    network.advance(boundary);
    const settled = network.snapshot();
    expect(settled).toEqual(f.session.power!.network.snapshot());
    expect(saved.world.power!.atGameMilliseconds).toBeGreaterThan(ticked);
    expect(settled.atGameMilliseconds).toBe(saved.world.power!.atGameMilliseconds);
    const simSpan = 3;
    network.advance(simTimestamp(boundary + simSpan));
    const later = network.snapshot();
    expect(later.atGameMilliseconds - settled.atGameMilliseconds).toBeCloseTo(
      simSpan * BASE_CLOCK.ratio * pace * POWER_UNITS.gameMillisecondsPerGameSecond,
      -1,
    );
    const fuel = ({ devices: states }: typeof later) => states.reduce((sum, { fuelUnits }) => sum + fuelUnits, 0);
    expect(fuel(later)).toBeLessThan(fuel(settled));
  });
});
