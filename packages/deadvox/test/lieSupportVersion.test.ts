import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import { createSession, IDLE } from '@skelly/engine/session';
import { makeScale, World } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { registry as base } from './stowedKitSupport.ts';

const scale = makeScale(0.5);
const wheel = base.items.get('wheel_205_55r16')!;
const registry = {
  ...base,
  vehicleBlueprints: new Map(base.vehicleBlueprints).set('fixture_solo', {
    id: 'fixture_solo',
    name: 'Fixture solo',
    fittings: [
      {
        id: 'only',
        part: wheel.id,
        at: [0, 0, 0] as [number, number, number],
        supportedBy: [],
        service: { mount: wheel.vehicle!.mount!, durationSimSeconds: simSeconds(1), qualities: {} },
      },
    ],
  }),
};

const sessionOver = (world: World) =>
  createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    isSolid: (x, y, z) => world.getBlock(x, y, z) !== 0,
    isOpaque: () => false,
    scale,
    seed: 73,
    start: 43_200,
    spawn: [-20, 1, -20],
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

it('moves the support version when terrain, a block entity or a vehicle under a lying body changes, and only then', () => {
  const world = new World();
  const floor = registry.blockIds.get('planks')!;
  world.setBlock(0, 0, 0, floor);
  const { lieSupportVersion: version, inventory } = sessionOver(world);
  const idle = version();
  expect(version()).toBe(idle);

  let last = idle;
  const moved = (change: () => void): boolean => {
    change();
    const now = version();
    const differs = now !== last;
    last = now;
    return differs;
  };
  expect(moved(() => world.setBlock(0, 0, 0, 0))).toBe(true);
  const crate = inventory.furnish({
    type: 'crate',
    pos: [-10, 1, -10],
    size: [...registry.furniture.get('crate')!.size],
    facing: 'n',
  })!;
  last = version();
  expect(moved(() => inventory.entities.remove(crate))).toBe(true);
  const id = inventory.registerVehicle({
    blueprint: 'fixture_solo',
    placementKey: 'lie-support',
    origin: [0, 2, 0],
    facing: 'n',
  });
  last = version();
  const [only] = inventory.vehicles.get(id)!.fittings;
  expect(
    moved(() =>
      inventory.vehicleTransfer({
        kind: 'remove',
        vehicleId: id,
        fittingId: only!.id,
        itemUid: only!.item.uid,
        placement: only!,
        output: { kind: 'pile', pos: [-6, 1, -6] },
      }),
    ),
  ).toBe(true);
  expect(moved(() => undefined)).toBe(false);
});
