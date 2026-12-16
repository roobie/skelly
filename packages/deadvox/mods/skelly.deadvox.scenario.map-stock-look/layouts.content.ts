// The stock look's fixture site: one house on bare ground, a few steps from the start.
const ground = 20.5;
const top = ground + 0.5;

export default {
  layouts: [
    {
      id: 'mapStockLook',
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      bounds: { x0: -30, z0: -30, x1: 30, z1: 30 },
      ground,
      terrain: [],
      buildings: [{ template: 'map_stock_look_house', position: [0, ground, 0], rotation: 0 }],
      tracks: [],
      woodlands: [],
      actors: [],
      player: { position: [2, top, 6], bearing: 0 },
    },
  ],
};
