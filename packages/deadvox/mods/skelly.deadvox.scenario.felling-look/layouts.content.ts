// The felling look's fixture site, planted as any site's woodland is. Each patch is small enough to hold one cell of
// the scatter, so it grows one tree; the start's seed sets how each stands off its patch's middle. `README.md` maps it.
const patch = (profile: string, x: number, z: number) => ({
  profile,
  polygon: [
    [x - 1, z - 1],
    [x + 1, z - 1],
    [x + 1, z + 1],
    [x - 1, z + 1],
  ],
});

export default {
  layouts: [
    {
      id: 'fellingLook',
      demo: true,
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      bounds: { x0: 0, z0: 0, x1: 64, z1: 64 },
      ground: 21,
      terrain: [],
      buildings: [],
      // Trees stand well apart: taking one is refused while a neighbour's overhang hangs within a beam's span.
      woodlands: [
        patch('look_broadleaf', 36, 44),
        patch('look_conifer', 52, 44),
        patch('look_young', 20, 44),
        patch('look_young', 52, 28),
        patch('look_broadleaf', 28, 28),
        patch('look_broadleaf', 36, 28),
      ],
      tracks: [],
      actors: [],
      // A site keeps a few metres clear of the spawn, so the nearest crown stands a short walk ahead.
      player: { position: [36.25, 21.5, 50], bearing: 0 },
    },
  ],
};
