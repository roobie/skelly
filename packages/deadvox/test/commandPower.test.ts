// A command acts on power as it stands now, not as the last tick of the network left it.

import { claimed } from '@skelly/engine/inventory';
import { expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { createChargerSession } from './fixtures/chargerSession.ts';

const base = baseRegistry();

it('lets the player take a cell that finished charging since the last tick of the network', () => {
  const runtime = createChargerSession(base, stackActorFigureFiles(base));
  const { session, entity, batteryType } = runtime;
  const cell = session.inventory.create(batteryType);
  cell.charges = 0;
  expect(session.inventory.add(cell, { kind: 'hand', side: 'right' })).toBe(true);
  expect(session.inventory.move(cell, { kind: 'furniture', entity: entity!, pocket: 0 }).ok).toBe(true);
  const tick = claimed(base.powerTuning, 'power')!.tickSimSeconds;
  // Started between two ticks, so that the cell is also full between two.
  runtime.advance(tick / 2);
  expect(session.chargerControl(entity!.uid, 'start')).toBeUndefined();

  const spec = runtime.registry.items.get(batteryType)!.consumable!.rechargeable!;
  const load = runtime.registry.powerDevices.get('test_charger_load')!;
  if (load.kind !== 'consumer') {
    throw new Error('Not a consumer');
  }
  const watts = load.demandWatts * runtime.registry.furniture.get(entity!.type)!.charger!.efficiency;
  const fullAfter = spec.microjoulesPerCharge / 1_000_000 / watts / session.sim.clock.ratio;
  // Past full, and short of the next tick.
  runtime.advance(fullAfter + tick / 4);
  expect(entity!.charging, 'no tick has seen the cell full yet').toBeDefined();

  expect(session.queue.enqueue(cell, { kind: 'hand', side: 'right' }).ok).toBe(true);
  runtime.advance(2);
  expect(session.inventory.hands.right).toBe(cell);
});
