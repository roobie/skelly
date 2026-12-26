// @vitest-environment happy-dom
// The Work on screen of a car with no battery and two to choose from, on the screen's own DOM.

import { batteryCapacityMicrojoules } from '@skelly/engine/internal/core/consumable.ts';
import { mountCraftPanel } from '@skelly/presentation/internal/ui/craftController.ts';
import { vehicleSiteSource, vehicleSites } from '@skelly/presentation/internal/ui/vehicleSites.ts';
import { expect, it, vi } from 'vitest';
import { scale } from './snapshotTestSupport.ts';
import { registry } from './vehicleDriveReplaySupport.ts';
import { parkedHatchback, type Stage } from './vehicleLyingSupport.ts';

const CAPACITY = batteryCapacityMicrojoules(registry, 'car_battery')!;

const screenOf = ({ runtime: { session }, id }: Stage) => ({
  sites: vehicleSites(vehicleSiteSource(session, { blockSize: scale.blockSize })),
  target: { kind: 'vehicle' as const, id },
});

/** What the row of a fitted battery holding `microjoules` says. */
const fittedRow = (microjoules: number): string => {
  const stage = parkedHatchback();
  stage.inventory.vehicles.get(stage.id)!.fittings.find(({ id }) => id === 'battery')!.item.batteryMicrojoules =
    microjoules;
  const { sites, target } = screenOf(stage);
  return sites.sites(target).find(({ id }) => id === 'battery')!.holds!;
};

it('says on each spare battery what it holds, as a fitted one does', () => {
  const stage = parkedHatchback(['battery']);
  const { inventory, runtime } = stage;
  // Alike in all but charge.
  const spares = [CAPACITY / 2, 0].map((microjoules) => {
    const item = inventory.create('car_battery');
    item.batteryMicrojoules = microjoules;
    return item;
  });
  expect(inventory.add(spares[0]!, { kind: 'pile', pos: inventory.dropFeet()! })).toBe(true);
  expect(inventory.add(spares[1]!, { kind: 'hand', side: 'right' })).toBe(true);

  const { sites, target } = screenOf(stage);
  const root = document.createElement('section');
  document.body.append(root);
  const controller = mountCraftPanel(root, runtime.session, {
    dispatch: vi.fn(),
    notice: vi.fn(),
    sites,
    details: vi.fn(),
    pickSpot: vi.fn(),
  });
  try {
    controller.update(true, { target, operation: 'take_apart', site: 'battery' });
    const shown = spares.map(
      ({ uid }) => root.querySelector(`[data-craft-service$=":${uid}"] .craft-holds`)?.textContent,
    );
    expect(shown).toEqual([fittedRow(CAPACITY / 2), fittedRow(0)]);
    expect(shown[1]).not.toBe(shown[0]);
  } finally {
    controller.update(false);
    root.remove();
  }
});
