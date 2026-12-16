import { batteryEnergy } from '@skelly/engine/inventory';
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

it('opens the charger look with every found job reading as its cell does: lit and charging, or dark and still', () => {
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
  const columns = new Set(source.powerDevices.map(({ pos }) => `${toChunk(pos[0])},${toChunk(pos[2])}`));
  for (const column of columns) {
    const [cx, cz] = column.split(',').map(Number) as [number, number];
    source.simulationWorld.arrive(cx, cz);
    session.onColumn(cx, cz, source);
  }
  session.sim.paused = false;
  const chargers = [...session.entities.records].filter((entity) => registry.furniture.get(entity.type)?.charger);
  const readings = () =>
    chargers.map((entity) => {
      const reading = session.power!.instruments(entity);
      if (reading?.kind !== 'charger') {
        throw new Error('A charger reads as no charger');
      }
      return { entity, reading, cell: entity.pockets?.[0]?.[0]?.item };
    });
  for (let frame = 0; frame < 120; frame++) {
    session.frame(1 / 60);
  }
  const before = readings().map(({ cell }) => cell && batteryEnergy(registry, cell));
  for (let frame = 0; frame < 120; frame++) {
    session.frame(1 / 60);
  }
  const rows = readings();
  // Each look the fixture stages has a charger: one charging, one with a job that is switched off and one with a job
  // and no wiring.
  expect(rows.some(({ reading }) => reading.charging)).toBe(true);
  expect(rows.some(({ reading }) => reading.job && !reading.enabled)).toBe(true);
  expect(rows.some(({ reading }) => reading.job && !reading.wired)).toBe(true);
  for (const [index, { reading, cell }] of rows.entries()) {
    const advanced = cell !== undefined && batteryEnergy(registry, cell) > before[index]!;
    expect(reading.charging, 'a lit lamp is a cell that charges').toBe(advanced);
  }
});
