import { bundledModIdsFromUrl, selectBundledMods } from '@skelly/engine/packs';
import { configFromUrl, createSession, IDLE } from '@skelly/engine/session';
import { driverSeatOf, seatRoute } from '@skelly/engine/vehicles';
import { createWorldSetup, registerLayoutVehicles, toChunk, type Vec3 } from '@skelly/engine/world';
import { ChunkMeshes } from '@skelly/presentation/render';
import { describe, expect, it } from 'vitest';
import { productModIntake } from '../src/product/mods.ts';
import { ragdollSweepViewer } from '../src/product/ragdoll.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { withReusedBuilds } from './bundledContentReuse.ts';
import { quietMesherSource } from './fixtures/quietMesherSource.ts';
import { ownDoorway } from './seatDoorwaySupport.ts';

const SETTLE_FRAMES = 30;
/** Frames enough for a door's handling and swing to finish. */
const SWING_FRAMES = 180;
const LOOK = 'skelly.deadvox.scenario.';

/**
 * A look as it is opened: the start mod's own link, the world setup it builds, the columns arrived around where the
 * player stands, and the parked build's driver seat as the session admits it.
 */
const openLook = (look: string) => {
  const id = `${LOOK}${look}`;
  const query = new URLSearchParams({ 'start-mod': id });
  const linked = withReusedBuilds(() =>
    selectBundledMods(productModIntake, bundledModIdsFromUrl(query), [], { startMod: { form: 'id', id } }),
  );
  if (linked.content.issues.length > 0) {
    throw new Error(JSON.stringify(linked.content.issues));
  }
  const config = configFromUrl(query, { debug: true }, linked.content, ragdollSweepViewer);
  const { registry } = linked.content;
  const { blockSize } = config.scale;
  const setup = createWorldSetup(config, new ChunkMeshes(blockSize, registry), quietMesherSource());
  const { canonicalTerrain: canonical, simulationWorld: simulation } = setup;
  const feet = setup.spawn.pos.map((value) => value / blockSize) as Vec3;
  const solid = (x: number, y: number, z: number) => registry.blocks[canonical.getBlock(x, y, z)]!.solid;
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      simulation.arrive(toChunk(Math.floor(feet[0])) + dx, toChunk(Math.floor(feet[2])) + dz);
    }
  }
  const session = createSession({
    registry,
    startState: {
      def: registry.starts.get(config.startId)!,
      loseSupport: (cell) => simulation.support.lost(registry, cell, blockSize),
    },
    actorFigureFiles: stackActorFigureFiles(registry),
    world: simulation,
    scale: config.scale,
    seed: config.seed,
    start: 43_200,
    spawn: feet,
    // As the game wires it: the layout's parked builds are registered as the session starts.
    registerVehicles: (owner) => registerLayoutVehicles(owner, setup.site?.vehicles ?? [], blockSize),
    terrainDestruction: { terrain: canonical, source: setup },
    isSolid: solid,
    isOpaque: solid,
    ready: () => true,
    controls: {
      active: () => true,
      intent: () => IDLE,
      yaw: () => 0,
      pitch: () => 0,
      walking: () => false,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });
  session.sim.paused = false;
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      session.onColumn(toChunk(Math.floor(feet[0])) + dx, toChunk(Math.floor(feet[2])) + dz, setup);
    }
  }
  const [parked] = [...session.inventory.vehicles.records];
  const [vehicleId, vehicle] = parked!;
  const seat = driverSeatOf(registry, vehicle)!.fittingId;
  const run = (frames = SETTLE_FRAMES): void => {
    for (let frame = 0; frame < frames; frame++) {
      session.frame(1 / 60);
    }
  };
  run();
  const admission = (): string => {
    const found = session.seat.admission(vehicleId!, seat);
    return found.kind === 'refused' ? found.cause : found.kind;
  };
  return { session, vehicleId: vehicleId!, seat, admission, run, registry, blockSize };
};

describe('the seated entry and exit looks, as their start links open them', () => {
  it('admits a driver seat from the start by an open door with the lane clear', () => {
    expect(openLook('seated-entry-open-look').admission()).toBe('admitted');
  });

  it('refuses a driver seat from the start by a shut door as shut', () => {
    expect(openLook('seated-entry-shut-look').admission()).toBe('doorShut');
  });

  it('admits a driver seat from the start by an open door on a fixed seat', () => {
    expect(openLook('seated-entry-fixed-seat-look').admission()).toBe('admitted');
  });

  it('refuses a driver seat from the start by an open door with a kit stowed across it, and admits it once the kit is out', () => {
    const look = openLook('seated-entry-blocked-look');
    const rack = look.session.inventory.vehicles.get(look.vehicleId)!.fittings.find(({ id }) => id === 'look_rack')!;
    const kit = rack.item.pockets![0]![0]!.item;

    expect(look.admission(), 'with the kit across the doorway').toBe('blocked');
    expect(look.session.inventory.move(kit, { kind: 'hand', side: 'right' }).ok).toBe(true);
    expect(look.admission(), 'with the kit taken out').toBe('admitted');
  });

  it('gets the player by a wall into the passenger seat, across to the wheel, and out on the clear side', () => {
    const look = openLook('seated-exit-blocked-look');
    const { session, vehicleId, seat: wheel, registry } = look;
    const vehicle = session.inventory.vehicles.get(vehicleId)!;
    // The seat that is got into from where the player starts, once its door is open.
    const front = vehicle.fittings.find(
      ({ id, wayIn }) => id !== wheel && wayIn !== undefined && session.inventory.canReachVehicle(vehicleId, id),
    )!;
    const door = seatRoute(registry, session.inventory.vehicles, look.blockSize, {
      vehicleId,
      fittingId: front.id,
      way: 0,
    });
    if (typeof door === 'string') {
      throw new Error(`No way into the passenger seat: ${door}`);
    }

    expect(look.admission(), 'the wheel from outside').not.toBe('admitted');
    expect(session.seat.enter(vehicleId, front.id), 'by a shut door').toBeDefined();
    expect(session.operateVehiclePart(vehicleId, door.openings[0]!.closures[0]!)).toBeUndefined();
    look.run(SWING_FRAMES);
    expect(session.seat.enter(vehicleId, front.id)).toBeUndefined();
    look.run();
    expect(session.seat.move(vehicleId, front.id, wheel)).toBeUndefined();
    expect(session.seat.occupied?.fittingId).toBe(wheel);
    look.run();
    const wallSide = ownDoorway(session);
    const openParts = () =>
      session.inventory.vehicles
        .get(vehicleId)!
        .fittings.filter(({ open }) => open)
        .map(({ id }) => id);
    const before = openParts();
    // A swing is judged as its handling ends, where the wall refuses this one.
    expect(session.seat.door(wallSide), 'a tap on the door by the wall').toBe('operating');
    look.run(SWING_FRAMES);
    expect(openParts(), 'the door stays shut and no other one swings').toEqual(before);
    expect(session.seat.leave(wallSide), 'a hold on it').toBe('doorShut');
    expect(session.seat.move(vehicleId, wheel, front.id)).toBeUndefined();
    look.run();
    const [, , sat] = session.body.pos;
    expect(session.seat.leave(ownDoorway(session))).toBe('left');
    // The wall is on the side of lower z.
    const [, , out] = session.body.pos;
    expect(out, 'out on the passenger side').toBeGreaterThan(sat);
  });
});
