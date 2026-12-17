import { simTimestamp } from '@skelly/engine/internal/core/time.ts';
import { batteryCharge, batteryEnergy } from '@skelly/engine/inventory';
import { bundledModIdsFromUrl, selectBundledMods, startModFromUrl } from '@skelly/engine/packs';
import { configFromUrl, createSession, IDLE, requireStart } from '@skelly/engine/session';
import { createWorldSetup, playerStartFromWorld, toChunk } from '@skelly/engine/world';
import { ChunkMeshes } from '@skelly/presentation/render';
import { expect, it } from 'vitest';
import manifest from '../mods/skelly.deadvox.scenario.charger-instruments-look/pack/manifest.json' with {
  type: 'json',
};
import { productModIntake } from '../src/product/mods.ts';
import { ragdollSweepViewer } from '../src/product/ragdoll.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { withReusedBuilds } from './bundledContentReuse.ts';
import { quietMesherSource } from './fixtures/quietMesherSource.ts';

const WALKTHROUGH_SECONDS = 30 * 60;
/** How long the README has the player wait for a charge to finish. */
const FINISH_WINDOW_SECONDS = 60;

it('opens the charger look with each pad reading the state its template stages', () => {
  const query = new URLSearchParams({ 'start-mod': manifest.id });
  const { content: admitted } = withReusedBuilds(() =>
    selectBundledMods(productModIntake, bundledModIdsFromUrl(query), [], {
      startMod: startModFromUrl(query),
      debug: true,
    }),
  );
  expect(admitted.issues).toEqual([]);
  const config = configFromUrl(query, { debug: true }, admitted, ragdollSweepViewer);
  const { registry } = config.content;
  const source = createWorldSetup(config, new ChunkMeshes(config.scale.blockSize, registry), quietMesherSource());
  const start = playerStartFromWorld(source, config.scale);
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world: source.simulationWorld,
    entities: source.entities,
    isSolid: source.isSolid,
    isOpaque: source.isOpaque,
    scale: config.scale,
    seed: config.seed,
    start: config.start,
    spawn: start.position,
    powerDevices: source.powerDevices,
    powerRegions: source.powerRegions,
    startState: { def: requireStart(config.content, config.startId, true), debugStartKit: true },
    ready: () => true,
    controls: {
      active: () => true,
      intent: () => IDLE,
      yaw: () => start.yaw,
      pitch: () => 0,
      walking: () => true,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });
  const layout = registry.layouts.get(requireStart(config.content, config.startId, true).site)!;
  /** The blocks a building of the layout stands on, from its metre position. */
  const footprint = (template: string) => {
    const { position } = layout.buildings!.find((building) => building.template === template)!;
    const [width, , depth] = registry.templates.get(template)!.size;
    const x = position[0] / config.scale.blockSize;
    const z = position[2] / config.scale.blockSize;
    return { x0: x, x1: x + width - 1, z0: z, z1: z + depth - 1 };
  };
  // Every column a building stands in arrives, wired or not.
  const columns = new Set(
    layout.buildings!.flatMap(({ template }) => {
      const { x0, x1, z0, z1 } = footprint(template);
      return [x0, x1].flatMap((x) => [z0, z1].map((z) => `${toChunk(x)},${toChunk(z)}`));
    }),
  );
  for (const column of columns) {
    const [cx, cz] = column.split(',').map(Number) as [number, number];
    source.simulationWorld.arrive(cx, cz);
    session.onColumn(cx, cz, source);
  }
  session.sim.paused = false;
  const { power } = session;
  /** The pieces standing inside a building of the layout, by the template it was built from. */
  const within = (template: string) => {
    const { x0, x1, z0, z1 } = footprint(template);
    return [...session.entities.records].filter(
      ({ pos }) => pos[0] >= x0 && pos[0] <= x1 && pos[2] >= z0 && pos[2] <= z1,
    );
  };
  /** Whether a lit light stands in the piece's own cell, as its lamp's does. */
  const shines = ({ pos: [x, , z] }: { pos: readonly number[] & { 0: number; 2: number } }) =>
    power!
      .lights()
      .some((light) => light.pos[0] >= x && light.pos[0] < x + 1 && light.pos[2] >= z && light.pos[2] < z + 1);
  /** A building's chargers, left to right: the order its template stands them in. */
  const chargersIn = (template: string) =>
    within(template)
      .filter((entity) => registry.furniture.get(entity.type)?.charger)
      .sort((a, b) => a.pos[0] - b.pos[0]);
  const read = (entity: ReturnType<typeof chargersIn>[number]) => {
    const reading = power!.instruments(entity);
    if (reading?.kind !== 'charger') {
      throw new Error('A charger reads as no charger');
    }
    return { reading, supply: power!.control(entity)!.supply, cell: entity.pockets?.[0]?.[0]?.item };
  };
  const step = (seconds: number) => {
    for (let frame = 0; frame < seconds * 60; frame++) {
      session.frame(1 / 60);
    }
  };
  step(2);
  const pad = chargersIn('charger_look_pad');
  const before = pad.map((entity) => read(entity).cell && batteryEnergy(registry, read(entity).cell!));
  step(2);
  const gained = (index: number) => batteryEnergy(registry, read(pad[index]!).cell!) > before[index]!;
  const gridOf = (template: string) =>
    power!.gridLoad(within(template).find((entity) => entity.type === 'turbo_generator')!);

  // The plant pad's row, left to right: each state a charger can read.
  const [charging, idle, empty, paused, full] = pad.map(read);
  expect(pad).toHaveLength(5);
  expect(charging).toMatchObject({
    supply: 'powered',
    reading: { job: true, enabled: true, wired: true, charging: true },
  });
  expect(gained(0), 'the charging charger fills its cell').toBe(true);
  expect(idle).toMatchObject({ supply: 'idle', reading: { job: false, enabled: true, charging: false } });
  expect(idle!.reading.cell, 'a loaded idle charger has a part-filled cell').toBeGreaterThan(0);
  expect(idle!.reading.cell).toBeLessThan(1);
  expect(empty).toMatchObject({ reading: { job: false, charging: false, cell: undefined } });
  expect(paused).toMatchObject({ supply: 'off', reading: { job: true, enabled: false, wired: true, charging: false } });
  expect(gained(3), 'a paused job does not fill its cell').toBe(false);
  expect(full).toMatchObject({ reading: { job: false, charging: false, cell: 1 } });

  // A yard no wire reaches: the job is set and the lead is loose.
  const [yard] = chargersIn('charger_look_yard').map(read);
  expect(yard).toMatchObject({
    supply: 'unwired',
    reading: { job: true, enabled: true, wired: false, charging: false },
  });

  // A plant asked for more than it makes with nothing to carry it: the charger is shed with its job still set.
  const [shed] = chargersIn('charger_look_overload').map(read);
  expect(shed).toMatchObject({
    supply: 'overloaded',
    reading: { job: true, enabled: true, wired: true, charging: false },
  });
  expect(gridOf('charger_look_overload')).toBeGreaterThan(1);

  // Two banks use all the plant makes, so the charger and lamp are carried by storage that holds energy: the charger
  // runs, and the lamp beside it is lit, where the overload pad's charger is shed.
  const [carried] = chargersIn('charger_look_storage');
  expect(read(carried!)).toMatchObject({ supply: 'powered', reading: { job: true, wired: true, charging: true } });
  expect(gridOf('charger_look_storage')).toBeGreaterThan(1);
  expect(power!.network.load(power!.chargerId(carried!)!).stored, 'storage still holds energy').toBe(true);
  const [carriedLamp] = within('charger_look_storage').filter((entity) => entity.type === 'electric_lamp');
  expect(power!.control(carriedLamp!)).toMatchObject({ enabled: true, supply: 'powered' });
  expect(shines(carriedLamp!)).toBe(true);
  // Authored devices draw before the player arrives, so the store must last a half-hour walkthrough, not only the first
  // seconds. A frame already advances power at the game's clock, so seconds stepped here are the player's seconds.
  const storedMicrojoules = () =>
    power!.network.snapshot().devices.find(({ id }) => id.startsWith('storage_battery'))!.storedMicrojoules;
  const heldBefore = storedMicrojoules();
  const runners = [pad[0]!, carried!];
  const cellEnergy = (entity: (typeof runners)[number]) => batteryEnergy(registry, read(entity).cell!);
  const cellsBefore = runners.map(cellEnergy);
  step(10);
  const drainPerSecond = (heldBefore - storedMicrojoules()) / 10;
  expect(drainPerSecond, 'the carried load draws the store').toBeGreaterThan(0);
  expect(storedMicrojoules() / drainPerSecond, 'seconds of store left at this draw').toBeGreaterThan(
    WALKTHROUGH_SECONDS,
  );
  // Every charging job outlasts it too: a cell that fills early leaves the CHARGE lamp dark when the player arrives.
  for (const [index, entity] of runners.entries()) {
    const { capacity } = batteryCharge(registry, read(entity).cell!)!;
    const fillPerSecond = (cellEnergy(entity) - cellsBefore[index]!) / 10;
    expect(fillPerSecond, 'a running charger fills its cell').toBeGreaterThan(0);
    expect((capacity - cellEnergy(entity)) / fillPerSecond, 'seconds of charging left').toBeGreaterThan(
      WALKTHROUGH_SECONDS,
    );
  }

  // A generator nobody started: the lamp is switched on and still dark, and the charger has no power.
  const [blackout] = chargersIn('charger_look_blackout').map(read);
  expect(blackout).toMatchObject({
    supply: 'noSupply',
    reading: { job: true, enabled: true, wired: true, charging: false },
  });
  const [darkLamp] = within('charger_look_blackout').filter((entity) => entity.type === 'electric_lamp');
  expect(power!.control(darkLamp!)).toMatchObject({ enabled: true, supply: 'noSupply' });
  expect(shines(darkLamp!)).toBe(false);

  // The chargers the README has the player watch finish complete within its window once started or switched on.
  const finishesAfter = (entity: (typeof pad)[number], act: () => void) => {
    // The player stands in the open cell beside it in the row, in front of the plant, as the README has them walk
    // along the row; the cell is air with nothing placed in it.
    const [column, level, depth] = [entity.pos[0] + 1, entity.pos[1], entity.pos[2]];
    for (const height of [0, 1]) {
      expect(source.isSolid(column, level + height, depth), 'the standing cell is air').toBe(false);
      expect(session.inventory.entities.at(column, level + height, depth), 'nothing stands in it').toBeUndefined();
    }
    session.body.pos = [column + 0.5, start.position[1], depth + 0.5];
    expect(session.inventory.canReachEntity(entity), 'the player stands at the charger').toBe(true);
    act();
    for (let seconds = 0; seconds < FINISH_WINDOW_SECONDS; seconds += 1) {
      step(1);
      if (!read(entity).reading.job) {
        const { energy, capacity } = batteryCharge(registry, read(entity).cell!)!;
        return energy >= capacity;
      }
    }
    return false;
  };
  expect(
    finishesAfter(pad[1]!, () =>
      power!.chargers!.start(simTimestamp(session.sim.time), power!.chargerId(pad[1]!)!, read(pad[1]!).cell!),
    ),
    'the idle charger fills its cell within the window after START',
  ).toBe(true);
  expect(
    finishesAfter(pad[3]!, () =>
      power!.network.setEnabled(simTimestamp(session.sim.time), power!.control(pad[3]!)!.id, true),
    ),
    'the switched-off charger fills its cell within the window once switched on',
  ).toBe(true);
});
