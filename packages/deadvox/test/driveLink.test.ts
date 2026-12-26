import { Inventory } from '@skelly/engine/inventory';
import { playerTuning } from '@skelly/engine/sim';
import { BlockEntities } from '@skelly/engine/world';
import type { DebugHooks } from '@skelly/presentation/debug';
import { DriveLook } from '@skelly/presentation/vehicles';
import { expect, it } from 'vitest';
import { createDriveDebugView } from '../src/debug/driveView/driveView.ts';
import { openDriveLink } from '../src/debug/gameDrive.ts';
import { baseRegistry } from './baseRegistry.ts';
import { registerFuelled } from './fixtures/fuelledVehicle.ts';

const registry = baseRegistry();
const radiansPerPixel = playerTuning(registry).aim.lookSensitivityRadiansPerPixel;

it.each([
  { newGame: true, seats: 1, views: ['chase'] },
  { newGame: false, seats: 0, views: [] },
])('a drive link seats the player and picks its view only in a new game ($newGame)', ({ newGame, seats, views }) => {
  const inventory = new Inventory(registry, undefined, new BlockEntities(registry, 1));
  registerFuelled(inventory, { blueprint: 'classic_4x4', placementKey: 'car', origin: [0, 0, 0], facing: 'n' });
  const sat: number[] = [];
  const shown: string[] = [];
  const hooks = {
    newGame,
    engine: { registry },
    body: { pos: [0, 0, 0] },
    inventory,
    seat: { occupied: undefined, sit: (id: number) => (sat.push(id), 'seated') },
    showNotice: () => undefined,
  } as unknown as DebugHooks;

  openDriveLink(hooks, 'chase', { show: (name) => void shown.push(name) });

  expect(sat).toHaveLength(seats);
  expect(shown).toEqual(views);
});

/** The debug view over a player sitting in a car that stands still. */
const seatedView = () => {
  const still = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };
  const session = { seated: true };
  const driveLook = new DriveLook(radiansPerPixel);
  const view = createDriveDebugView({
    engine: { registry, config: { scale: { blockSize: 0.5 } } },
    sim: { time: 0 },
    seat: {
      get occupied() {
        return session.seated ? { vehicleId: 1, fittingId: 'wheel' } : undefined;
      },
      place: { hips: [0, 0, 0] },
      driverOf: () => 'wheel',
    },
    inventory: { vehicles: { get: () => ({}) } },
    drive: { view: () => ({ from: still, pose: still, share: 1, velocity: { x: 0, y: 0, z: 0 } }) },
    driveLook,
  } as unknown as DebugHooks);
  return { view, session, driveLook };
};

it('keeps what the driver looked at when the camera changes', () => {
  const { view, driveLook } = seatedView();
  driveLook.turn(100, 0);
  view.cycle();
  view.turn(50, 0);
  view.cycle();

  // Turned right by both movements, the one made in each view.
  expect(driveLook.yaw).toBeCloseTo(-150 * radiansPerPixel);
});

it('is back at the game’s own view after the driver gets out', () => {
  const { view, session } = seatedView();
  view.cycle();
  view.advance();
  expect(view.view).toBeDefined();

  session.seated = false;
  view.advance();
  session.seated = true;
  view.advance();

  expect(view.view).toBeUndefined();
});
