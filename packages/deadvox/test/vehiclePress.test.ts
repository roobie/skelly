import { vehiclePartHintLine, vehiclePress } from '@skelly/presentation/internal/ui/vehicleActions.ts';
import { describe, expect, it } from 'vitest';

/** A hold on a part with nothing else to it, which each case changes. */
const plain = { menuOpen: false, stowed: false, mode: 'wield', opens: false, held: false } as const;
/** A press on a part with every other use, so only the line before it in the order can win. */
const busy = { ...plain, stowed: true, opens: true, held: true } as const;

describe('a press on a vehicle part', () => {
  it('confirms the open menu before anything else the part has', () => {
    expect(vehiclePress({ ...busy, menuOpen: true })).toBe('confirm');
  });

  it.each(['pocket', 'wield'] as const)('opens the inventory on stowed kit at a %s press', (mode) => {
    expect(vehiclePress({ ...busy, mode })).toBe('inventory');
  });

  it('names the inventory on stowed kit, as its presses open it, whatever else the part has', () => {
    const verbs = { open: 'Open', close: 'Close' };
    const held = [{ id: 'get_in' }] as never;
    expect(vehiclePress({ ...busy, mode: 'pocket' })).toBe('inventory');
    expect(vehiclePartHintLine({ stowed: true, verbs, open: false, held }).line).toBe('stowed');
  });

  it('works a part that opens at a tap, ahead of what a hold offers', () => {
    expect(vehiclePress({ ...busy, stowed: false, mode: 'pocket' })).toBe('operate');
  });

  it('offers the held actions at a hold, on a part that opens too', () => {
    expect(vehiclePress({ ...busy, stowed: false })).toBe('menu');
  });

  it.each([
    ['a tap on a part that does not open, whatever a hold offers', { mode: 'pocket', held: true }],
    ['a hold on a part with no held actions, though it opens', { opens: true }],
  ] as const)('opens the Work on screen at %s', (_case, press) => {
    expect(vehiclePress({ ...plain, ...press })).toBe('work');
  });
});
