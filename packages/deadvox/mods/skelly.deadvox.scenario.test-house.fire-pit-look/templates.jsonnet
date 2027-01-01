// The showroom stands its slots only on a building's blocks, so the yard's ground is one, in the grass around it.
{
  templates: [{
    id: 'fire_pit_look_ground',
    lootContext: { usage: ['Residential'], tier: 'Tier1' },
    size: [32, 1, 32],
    palette: { g: 'grass' },
    layers: [[std.repeat('g', 32) for _ in std.range(1, 32)]],
  }],
}
