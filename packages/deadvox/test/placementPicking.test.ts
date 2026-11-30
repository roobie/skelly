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
    expect(picking.enter({ kind: 'recipe', recipeId: 'fixture.recipe' }, { refusal: refusal('fixture denial') })).toBe(
      false,
    );
    expect(picking.current).toBeUndefined();
    expect(reasons).toEqual(['fixture denial']);
    expect(picking.enter({ kind: 'recipe', recipeId: 'fixture.recipe', chosenUid: 12 }, { refusal: undefined })).toBe(
      true,
    );
    expect(picking.current).toMatchObject({ kind: 'recipe', chosenUid: 12 });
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
    picking.enter({ kind: 'recipe', recipeId: 'fixture.recipe' }, { refusal: undefined });
    expect(picking.command('carry.turn')).toBe(true);
    expect(picking.current?.turns).toBe(0);
    picking.canTurn = true;
    picking.command('carry.turn');
    expect(picking.current?.turns).toBe(1);
  });
  it('held subjects share entry and denial without gaining recipe turn commands', () => {
    const reasons: string[] = [];
    const picking = new PlacementPicking(
      () => 'n',
      (reason) => reasons.push(reason),
    );
    expect(picking.enter({ kind: 'item', itemUid: 1 }, { refusal: undefined })).toBe(true);
    picking.command('carry.turn');
    expect(picking.current).toMatchObject({ kind: 'item', itemUid: 1, turns: 0 });
    picking.admit({ refusal: refusal('fixture item lost') });
    expect(picking.current).toBeUndefined();
    expect(reasons).toEqual(['fixture item lost']);
  });

  it('the stop key leaves any placement picking and leaves stopping handling to the router', () => {
    const picking = new PlacementPicking(
      () => 'n',
      (reason) => {
        throw new Error(reason);
      },
    );
    picking.enter({ kind: 'recipe', recipeId: 'fixture.recipe' }, { refusal: undefined });

    expect(picking.command('handling.stop')).toBe(false);
    expect(picking.current).toBeUndefined();
  });
});
