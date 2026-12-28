/** Looking out from a seat in a running session: the view changes and nothing else about the player does. */

import { createSession, IDLE } from '@skelly/engine/session';
import type { VehicleInstance } from '@skelly/engine/vehicles';
import { CHUNK, Chunk, makeScale, type Vec3, World } from '@skelly/engine/world';
import { DriveLook, seatedAim } from '@skelly/presentation/vehicles';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { AHEAD, DRIVEN, registry } from './observationFixture.ts';

type VehicleFitting = VehicleInstance['fittings'][number];

const scale = { ...makeScale(0.5), minCy: 0, maxCy: 1 };
const SOLID = registry.blocks.findIndex((block) => block.solid);

const fixture = () => {
  const world = new World();
  for (let cx = -1; cx <= 1; cx++) {
    for (let cz = -1; cz <= 1; cz++) {
      const floor = new Chunk(cx, 0, cz);
      for (let x = 0; x < CHUNK; x++) {
        for (let z = 0; z < CHUNK; z++) {
          floor.set(x, 0, z, SOLID);
        }
      }
      world.addChunk(floor);
      world.addChunk(new Chunk(cx, 1, cz));
    }
  }
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    scale,
    seed: 3,
    start: 43_200,
    spawn: [20, 1, 20],
    isSolid: (x, y, z) => registry.blocks[world.getBlock(x, y, z)]!.solid,
    isOpaque: (x, y, z) => registry.blocks[world.getBlock(x, y, z)]!.solid,
    ready: () => true,
    controls: {
      active: () => true,
      intent: () => IDLE,
      consumeStanceToggle: () => undefined,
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
  const id = session.inventory.registerVehicle({
    blueprint: DRIVEN,
    placementKey: 'observation.driven',
    origin: [8, 1, 8],
    facing: 'n',
  });
  const run = (): void => {
    for (let frame = 0; frame < 30; frame++) {
      session.frame(1 / 60);
    }
  };
  session.seat.sit(id);
  run();
  const { eye } = seatedAim(session.seat.place!.hips, new DriveLook(1));
  /** A look from the seat straight at the middle of fitting `fittingId`'s aperture, found by trying it. */
  const at = (fittingId: string) => {
    const vehicle = session.inventory.vehicles.get(id)!;
    const fitting = vehicle.fittings.find((each) => each.id === fittingId)!;
    const direction = fitting.at.map((value, axis) => value - eye[axis]!) as Vec3;
    return { eye, direction };
  };
  const remove = (fittingId: string): void => {
    const vehicle = session.inventory.vehicles.get(id)!;
    session.inventory.vehicles.replace(registry, id, {
      ...vehicle,
      fittings: vehicle.fittings.filter((each) => each.id !== fittingId),
    });
  };
  const fittingsAsBuilt = session.inventory.vehicles.get(id)!.fittings;
  const original = (fittingId: string): VehicleFitting => fittingsAsBuilt.find((each) => each.id === fittingId)!;
  const change = (fittingId: string, as: (fitting: VehicleFitting) => VehicleFitting): void => {
    const vehicle = session.inventory.vehicles.get(id)!;
    session.inventory.vehicles.replace(registry, id, {
      ...vehicle,
      fittings: vehicle.fittings.map((each) => (each.id === fittingId ? as(each) : each)),
    });
  };
  const looks = () => fittingsAsBuilt.map(({ id: fittingId }) => at(fittingId));
  return { session, id, eye, at, looks, run, remove, change, original };
};

const [near, off] = AHEAD;

describe('looking out through an instrument from a seat', () => {
  it('leaves the body and what the seat can reach where they were', () => {
    const f = fixture();
    const body = () => [...f.session.body.pos];
    // Something the seat does reach, so that "unchanged" says something.
    const handy = f.looks().find((look) => f.session.seat.aimed(look));
    expect(handy).toBeDefined();
    const [before, reached] = [body(), f.session.seat.aimed(handy!)];
    expect(f.session.seat.observe(f.at(near))).toBe(true);
    f.run();
    expect(f.session.seat.observing?.fittingId).toBe(near);
    expect(body()).toEqual(before);
    expect(f.session.seat.aimed(handy!)).toEqual(reached);
  });

  it('steps to the neighbour on the asked side and stops at the outermost', () => {
    const f = fixture();
    expect(f.session.seat.observe(f.at(near))).toBe(true);
    // The build's near side is on the right of whoever faces forward.
    f.session.seat.observeStep(1);
    expect(f.session.seat.observing?.fittingId).toBe(near);
    f.session.seat.observeStep(-1);
    expect(f.session.seat.observing?.fittingId).toBe(off);
    f.session.seat.observeStep(-1);
    expect(f.session.seat.observing?.fittingId).toBe(off);
  });

  it('ends when the part looked through is taken off', () => {
    const f = fixture();
    expect(f.session.seat.observe(f.at(near))).toBe(true);
    expect(f.session.seat.observing?.fittingId).toBe(near);
    f.remove(near);
    expect(f.session.seat.observing).toBeUndefined();
  });

  const spoiled: readonly (readonly [string, (fitting: VehicleFitting) => VehicleFitting])[] = [
    ['is carried out of the eye’s reach', (f) => ({ ...f, at: [f.at[0], f.at[1], f.at[2] + 8] })],
    ['turns its glass away from the eye', (f) => ({ ...f, at: [f.at[0], f.at[1], f.at[2] - 1.5] })],
    ['is ruined', (f) => ({ ...f, item: { ...f.item, condition: 0 } })],
  ];
  it.each(spoiled)('ends for good when the part looked through %s', (_how, spoil) => {
    const f = fixture();
    expect(f.session.seat.observe(f.at(near))).toBe(true);
    expect(f.session.seat.observing?.fittingId).toBe(near);
    f.change(near, spoil);
    expect(f.session.seat.observing).toBeUndefined();
    f.change(near, () => f.original(near));
    expect(f.session.seat.observing).toBeUndefined();
  });

  it('does not come back by itself after leaning back', () => {
    const f = fixture();
    expect(f.session.seat.observe(f.at(near))).toBe(true);
    expect(f.session.seat.observing?.fittingId).toBe(near);
    f.session.seat.stopObserving();
    f.run();
    expect(f.session.seat.observing).toBeUndefined();
  });
});
