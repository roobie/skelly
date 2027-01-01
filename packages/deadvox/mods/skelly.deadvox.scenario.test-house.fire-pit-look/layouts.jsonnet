// A bare yard of the look's own: flat open ground under the sky, so nothing shades what is judged.
local piece(furniture, position) = { furniture: furniture, placement: { position: position, facing: 'n' } };
{
  layouts: [{
    id: 'firePitLookYard',
    demo: true,
    attemptPolicy: (import 'tools/jsonnet/lib/attempt-policy.libsonnet').persistent,
    lootContext: { usage: ['Residential'], tier: 'Tier1' },
    bounds: { x0: -40, z0: -40, x1: 40, z1: 40 },
    ground: 20.5,
    terrain: [],
    buildings: [{ template: 'fire_pit_look_ground', position: [-8, 20.5, -4], rotation: 0 }],
    // Looking towards positive z at the pieces' fronts, with the noon sun behind. The fire pit is the newest slot, so spawn
    // faces it, with the log pile to its left and the stove to its right.
    player: { position: [0, 21, 0], bearing: 180 },
    showroom: {
      row: [0, 21, 4],
      facing: 'n',
      spacing: 1,
      capacity: 3,
      slots: [
        piece('log_pile', [1, 21, 3.5]),
        piece('wood_stove', [-2, 21, 3.5]),
        piece('fire_pit', [-0.5, 21, 3.5]),
      ],
      focusDistance: 1,
    },
    actors: [],
    woodlands: [],
    tracks: [],
  }],
}
