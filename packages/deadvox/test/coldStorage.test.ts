import { realSeconds } from '@skelly/engine/internal/core/time.ts';
import { advanceLiveFrame } from '@skelly/engine/internal/game/frameDriver.ts';
import { countText } from '@skelly/engine/text';
import { powerControlPanel } from '@skelly/presentation/internal/ui/powerControlPanel.ts';
import { describe, expect, it } from 'vitest';
import { COLD_FRACTION, coldAge, coldSession, OTHER_GRID_CELL } from './coldStorageFixture.ts';

/** Mid-way between two power ticks. */
const DRY_AT_MS = 90_000;

describe('food in a powered cold store', () => {
  it.each(['at normal speed', 'in compressed time'])('ages cold until its generator runs dry, %s', (pace) => {
    const f = coldSession({ fuelMs: DRY_AT_MS });
    const food = f.stock();
    const stocked = f.now();
    const until = f.simAt(DRY_AT_MS * 3);
    if (pace === 'in compressed time') {
      const { sim, frame } = f.session;
      expect(sim.compress().ok).toBe(true);
      // Food is looked at between frames, which brings power ahead of its next tick.
      while (sim.time < until) {
        advanceLiveFrame(sim, realSeconds(1 / 30), until, frame);
        f.age(food);
      }
      expect(sim.compression.c).toBeGreaterThan(1);
    }
    f.run(until);
    const passed = f.now() - stocked;
    expect(passed).toBeGreaterThan(DRY_AT_MS * 2);
    expect(f.age(food)).toBe(coldAge(DRY_AT_MS) + passed - DRY_AT_MS);
  });

  it('is cold on one grid, warm while carried, and cold again from where it is set down on another', () => {
    const f = coldSession();
    const food = f.stock();
    const stocked = f.now();
    f.run(10.5);
    const lifted = f.now();
    expect(f.session.liftFurniture(f.fridge().uid)).toBeUndefined();
    f.run(20.5);
    const placed = f.now();
    expect(f.session.placeFurniture(OTHER_GRID_CELL)).toBeUndefined();
    f.run(30.5);
    const carried = placed - lifted;
    expect(f.age(food)).toBe(coldAge(f.now() - stocked - carried) + carried);
  });

  it('goes without power before a defence does, when its generator cannot carry both', () => {
    const { powerDevices } = coldSession().session.inventory.registry;
    const watts = (id: string) => {
      const device = powerDevices.get(id)!;
      return device.kind === 'consumer' ? device.demandWatts : 0;
    };
    const f = coldSession({ load: 'floodlight', watts: watts('floodlight') + watts('house_fridge') - 1 });
    const food = f.stock();
    const stocked = f.now();
    f.run(10.5);
    const defence = [...f.session.entities.records].find(({ type }) => type === 'fixture_load')!;
    expect(f.session.power!.control(defence)?.supply).toBe('powered');
    expect(f.age(food)).toBe(f.now() - stocked);
  });

  it('tells its food rate on its status, from content', () => {
    const f = coldSession();
    const panel = powerControlPanel(f.fridge(), f.session.power, f.session.inventory)!;
    expect(panel.detail).toContain(countText(COLD_FRACTION * 100));
  });
});
