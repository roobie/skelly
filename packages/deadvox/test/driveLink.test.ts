import { Inventory } from '@skelly/engine/inventory';
import { BlockEntities } from '@skelly/engine/world';
import type { DebugHooks } from '@skelly/presentation/debug';
import { FREE_LOOK_SPEED } from '@skelly/presentation/internal/vehicle/driveLook.ts';
import { Euler, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { openDriveLink } from '../src/debug/gameDrive.ts';
import { baseRegistry } from './baseRegistry.ts';
import { registerFuelled } from './fixtures/fuelledVehicle.ts';
import { seatedDriveView } from './fixtures/seatedDriveView.ts';

const registry = baseRegistry();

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
    seat: {
      occupied: undefined,
      sit: (id: number) => {
        sat.push(id);
        return 'seated';
      },
    },
    showNotice: () => undefined,
  } as unknown as DebugHooks;

  openDriveLink(hooks, 'chase', { show: (name) => void shown.push(name) });

  expect(sat).toHaveLength(seats);
  expect(shown).toEqual(views);
});

it('keeps what the driver looked at when the camera changes', () => {
  const { view, driveLook, radiansPerPixel } = seatedDriveView();
  driveLook.turn(100, 0);
  view.cycle();
  view.turn(50, 0);
  view.cycle();

  // Turned right by both movements, the one made in each view.
  expect(driveLook.yaw).toBeCloseTo(-150 * radiansPerPixel);
});

it('leaves a look turned aside in another view there, though the seat’s had been centring', () => {
  const { view, driveLook, radiansPerPixel } = seatedDriveView();
  // Out, then back to just off centre, which starts the look centring.
  driveLook.turn(200, 0);
  driveLook.turn(-190, 0);
  view.cycle();
  view.turn(300, 0);
  view.cycle();
  driveLook.settle(FREE_LOOK_SPEED * 3, 1);

  expect(driveLook.yaw).toBeCloseTo(-310 * radiansPerPixel);
});

it.each([
  { name: 'chase', fromOwnEyes: false },
  { name: 'pedals', fromOwnEyes: false },
  { name: 'wheel', fromOwnEyes: true },
  { name: 'gauges', fromOwnEyes: true },
])('lets the player act from the $name view only when it is from their eyes', ({ name, fromOwnEyes }) => {
  const { view } = seatedDriveView();
  view.show(name);
  view.advance();
  const { yaw, pitch } = view.view!;
  // The car stands unturned, so the way the camera faces is the same in the vehicle frame.
  const shown = new Vector3(0, 0, -1).applyEuler(new Euler(pitch, yaw, 0, 'YXZ'));
  const aim = view.seatAim;

  expect(aim !== undefined).toBe(fromOwnEyes);
  expect(aim ? shown.distanceTo(new Vector3(...aim.direction)) : 0).toBeCloseTo(0);
});

it('is back at the game’s own view after the driver gets out', () => {
  const { view, session } = seatedDriveView();
  view.cycle();
  view.advance();
  expect(view.view).toBeDefined();

  session.seated = false;
  view.advance();
  session.seated = true;
  view.advance();

  expect(view.view).toBeUndefined();
});
