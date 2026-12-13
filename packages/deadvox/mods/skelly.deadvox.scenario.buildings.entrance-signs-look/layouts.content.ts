const ground = 21;

export default {
  layouts: [
    {
      id: 'entranceSignsLook',
      demo: true,
      authoredMarkers: false,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds: { x0: -16, z0: -16, x1: 56, z1: 24 },
      ground,
      terrain: [],
      tracks: [
        {
          points: [
            [-12, -5],
            [52, -5],
          ],
          width: 6,
          surface: 'asphalt',
        },
      ],
      buildings: [
        { template: 'village_shop', style: 'village_shop_render', position: [-5, ground, 0], rotation: 0 },
        { template: 'construction_building_site', position: [10, ground, 0], rotation: 0 },
        { template: 'industry_scrap_yard', position: [31, ground, 0], rotation: 0 },
      ],
      player: { position: [0, ground + 0.5, -5], bearing: 180 },
      actors: [],
      woodlands: [],
    },
  ],
};
