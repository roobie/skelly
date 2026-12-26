import { Inventory } from '@skelly/engine/inventory';
import { BlockEntities } from '@skelly/engine/world';
import type { DebugHooks } from '@skelly/presentation/debug';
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
