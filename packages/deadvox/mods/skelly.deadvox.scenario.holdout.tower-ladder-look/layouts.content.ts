import house from '../skelly.deadvox.scenario.test-house/layouts-test-house.json' with { type: 'json' };

const base = house.layouts[0]!;

/** One guard tower alone on flat ground with nothing to fight, with the player at `player`. */
export const towerYard = (id: string, player: { position: number[]; bearing: number }) => ({
  templates: [],
  layouts: [
    {
      id,
      demo: true,
      attemptPolicy: base.attemptPolicy,
      lootContext: base.lootContext,
      bounds: base.bounds,
      ground: 20.5,
      terrain: [],
      tracks: [],
      woodlands: [],
      actors: [],
      buildings: [{ template: 'military_guard_tower', position: [-2, 20.5, -2], rotation: 0 }],
      player,
    },
  ],
});

// Under the deck, west of the ladder and looking at it; the other face is a walk round it.
export default towerYard('towerLadderFoot', { position: [-1.6, 21, 0], bearing: 90 });
