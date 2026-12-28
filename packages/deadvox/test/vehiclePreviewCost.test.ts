/**
 * Judging where a car would go is costly, so the rows of the Work on screen share a verdict
 * (`packages/deadvox/docs/vehicles.md`, "A car without wheels").
 */

import { planSettling } from '@skelly/engine/internal/core/vehicleSettling.ts';
import { copyVehicleWorkPlacement } from '@skelly/engine/vehicles';
import { beforeAll, expect, it, vi } from 'vitest';
import { carGame, takeOff, wheelSites } from './vehicleOffWheelsSupport.ts';
import { loadSolver } from './vehicleRapierSupport.ts';

vi.mock(import('@skelly/engine/internal/core/vehicleSettling.ts'), { spy: true });

beforeAll(async () => void (await loadSolver()));

it('judges a place once for wheels of one kind within a question, and keeps no answer for the next', () => {
  const game = carGame('hatchback');
  const { inventory, session, id } = game;
  const [site] = wheelSites(game);
  const wheel = takeOff(game, [site!.id]).get(site!.id)!;
  const [x, y, z] = inventory.dropFeet()!;
  // A wheel fills a pile, and the feet may hold the one just taken off.
  let spares = 0;
  for (const dx of [0, -1, -2, 1]) {
    if (spares < 2 && inventory.add(inventory.create(wheel.type), { kind: 'pile', pos: [x + dx, y, z] })) {
      spares += 1;
    }
  }
  expect(spares).toBe(2);
  const target = {
    kind: 'vehicle' as const,
    vehicleId: id,
    site: { id: site!.id, ...copyVehicleWorkPlacement(site!) },
  };
  const judged = vi.mocked(planSettling);
  const listed = () => {
    judged.mockClear();
    const { fits } = session.crafting.vehicleFitOptions(target);
    const { itemUid, refusal } = fits[0]!;
    return { rows: fits.length, verdicts: judged.mock.calls.length, itemUid: itemUid!, refusal };
  };

  const first = listed();
  expect(first.rows).toBeGreaterThan(1);
  expect(first.verdicts).toBe(1);
  const reach = session.reach();
  // As if somebody stood in the way just as the rows were read, and has walked on without reach changing.
  judged.mockReturnValueOnce({ refusal: 'Stood there' });
  expect(listed()).toMatchObject({ verdicts: 1, refusal: 'Stood there' });
  expect(listed()).toMatchObject({ verdicts: 1, refusal: first.refusal });
  expect(session.reach()).toBe(reach);
  expect(inventory.add(inventory.create('wrench'), { kind: 'pile', pos: [x, y, z + 2] })).toBeTruthy();
  expect(session.crafting.servicePart({ target, operation: 'fit', itemUid: first.itemUid })).toBeUndefined();
});
