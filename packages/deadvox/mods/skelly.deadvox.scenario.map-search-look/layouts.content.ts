// The search look's fixture site: a larder near the start, a clinic farther out and a second larder farther still, so
// a requirement within a distance leaves the far larder out.
const ground = 20.5;
const top = ground + 0.5;

export default {
  layouts: [
    {
      id: 'mapSearchLook',
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      bounds: { x0: -30, z0: -30, x1: 180, z1: 30 },
      ground,
      terrain: [],
      buildings: [
        { template: 'map_search_look_larder', position: [10, ground, 0], rotation: 0 },
        { template: 'map_search_look_clinic', position: [60, ground, 0], rotation: 0 },
        { template: 'map_search_look_larder', position: [150, ground, 0], rotation: 0 },
      ],
      tracks: [],
      woodlands: [],
      actors: [],
      player: { position: [0, top, 0], bearing: 0 },
    },
  ],
};
