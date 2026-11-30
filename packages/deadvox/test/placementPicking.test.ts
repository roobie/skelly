import { PlacementPicking } from '@skelly/presentation/internal/presentation/placementPicking.ts';
import { describe, expect, it } from 'vitest';

describe('PlacementPicking', () => {
  it('the stop key leaves any placement picking and leaves stopping handling to the router', () => {
    const picking = new PlacementPicking(() => 'n');
    picking.enter('fixture.recipe');

    expect(picking.command('handling.stop')).toBe(false);
    expect(picking.current).toBeUndefined();
  });
});
