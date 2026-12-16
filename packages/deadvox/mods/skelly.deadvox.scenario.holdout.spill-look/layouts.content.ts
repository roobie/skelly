const ground = 21;

export default {
  layouts: [
    {
      id: 'spillLook',
      demo: true,
      authoredMarkers: false,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds: { x0: -10, z0: -10, x1: 25, z1: 30 },
      ground,
      terrain: [],
      tracks: [],
      buildings: [{ template: 'laboratory_research_block', position: [0, ground, 0], rotation: 90 }],
      player: { position: [6, ground + 0.5, 17.5], bearing: 270 },
      actors: [],
      woodlands: [],
    },
  ],
};
