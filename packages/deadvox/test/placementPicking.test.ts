import { PlacementPicking } from '@skelly/presentation/internal/presentation/placementPicking.ts';
import { describe, expect, it } from 'vitest';

const refusal = (reason: string) => ({ ok: false as const, key: 'handsFull' as const, reason, slots: {}, cells: [] });

describe('PlacementPicking', () => {
  it('refused entry and live admission both leave no active pick and emit one reason', () => {
    const reasons: string[] = [];
    const picking = new PlacementPicking(
      () => 'n',
      (reason) => reasons.push(reason),
    );
    expect(picking.enter('fixture.recipe', { refusal: refusal('fixture denial') })).toBe(false);
    expect(picking.current).toBeUndefined();
    expect(reasons).toEqual(['fixture denial']);
    expect(picking.enter('fixture.recipe', { refusal: undefined }, 12)).toBe(true);
    expect(picking.current?.chosenUid).toBe(12);
    picking.admit({ refusal: refusal('changed admission') });
    expect(picking.current).toBeUndefined();
    expect(reasons).toEqual(['fixture denial', 'changed admission']);
  });

  it('turn commands only change the pick when the engine permits a turn', () => {
    const picking = new PlacementPicking(
      () => 'n',
      (reason) => {
        throw new Error(reason);
      },
    );
    picking.enter('fixture.recipe', { refusal: undefined });
    expect(picking.command('carry.turn')).toBe(true);
    expect(picking.current?.turns).toBe(0);
    picking.canTurn = true;
    picking.command('carry.turn');
    expect(picking.current?.turns).toBe(1);
  });
  it('the stop key leaves any placement picking and leaves stopping handling to the router', () => {
    const picking = new PlacementPicking(
      () => 'n',
      (reason) => {
        throw new Error(reason);
      },
    );
    picking.enter('fixture.recipe', { refusal: undefined });

    expect(picking.command('handling.stop')).toBe(false);
    expect(picking.current).toBeUndefined();
  });
});
