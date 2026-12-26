// The workshop cars look's fixture site: the playtest's own workshop hall alone on flat ground, with the start just
// inside the roller door, turned towards both cars, so the look shows them as the playtest draws them.
// The hall is the playtest's template, not a copy, so a change to its cars shows here unchanged.
{
  layouts: [{
    id: 'workshopCarsLook',
    demo: true,
    lootContext: { usage: [], tier: 'Tier1' },
    bounds: { x0: -12, z0: -12, x1: 36, z1: 32 },
    ground: 21,
    terrain: [],
    tracks: [],
    buildings: [
      { template: 'workshop_hall', position: [0, 21, 0], rotation: 0, storeys: 1 },
    ],
    // Inside the roller door, facing in and to the right: the saloon stands nearer, the stripped 4×4 beyond the empty
    // lift.
    player: { position: [9, 21.5, 1.5], bearing: 235 },
    actors: [],
    woodlands: [],
  }],
}
