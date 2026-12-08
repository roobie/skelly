// The small finds look's fixture site: every building Holdout's small-finds pool draws, in a row on bare ground, so one
// walk compares them. The lone garage stands behind the row because it is far wider than the rest.
{
  layouts: [{
    id: 'smallFindsLook',
    demo: true,
    lootContext: { usage: [], tier: 'Tier1' },
    bounds: { x0: -12, z0: -12, x1: 80, z1: 35 },
    ground: 21,
    terrain: [],
    tracks: [],
    buildings: [
      { template: 'forest_shack', position: [0, 21, 0], rotation: 0 },
      { template: 'hunting_hut', position: [10, 21, 0], rotation: 0 },
      { template: 'small_campsite', position: [20, 21, 0], rotation: 0 },
      { template: 'field_well', position: [30, 21, 0], rotation: 0 },
      { template: 'wayside_wreck', position: [40, 21, 0], rotation: 0 },
      { template: 'small_wood_lot', position: [52, 21, 0], rotation: 0 },
      { template: 'small_army_tent', position: [62, 21, 0], rotation: 0 },
      { template: 'rural_garage', style: 'rural_outbuilding', position: [0, 21, 12], rotation: 0 },
    ],
    player: { position: [3, 21.5, -4], bearing: 180 },
    actors: [],
    woodlands: [],
  }],
}
