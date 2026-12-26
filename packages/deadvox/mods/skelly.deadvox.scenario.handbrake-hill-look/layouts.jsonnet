// The handbrake look's fixture site: one of the vehicle track's rough hills on open ground, with a front-driven hatchback
// parked on its crown, nose down the long flank. A parked build stands on a levelled lot, so it cannot be parked on the
// grade itself; from the crown, once its engine is started, the car rolls onto the slope at the first touch of the
// throttle.
local track = import '../skelly.deadvox.scenario.vehicle-track/layouts.jsonnet';
local ground = 20.5;
local hill = track.roughHill(40);
local crown = hill.centre;
local top = ground + hill.rise + 0.5;
{
  layouts: [{
    id: 'handbrakeHillLook',
    demo: true,
    lootContext: { usage: [], tier: 'Tier1' },
    bounds: { x0: crown[0] - 40, z0: crown[1] - 30, x1: crown[0] + 40, z1: crown[1] + 30 },
    ground: ground,
    terrain: [hill],
    buildings: [],
    tracks: [],
    woodlands: [],
    // Facing north puts the nose along world +x, down the hill's longer flank.
    vehicles: [
      {
        blueprint: 'hatchback', placementKey: 'handbrakeHillLook.hatchback', position: [crown[0], top, crown[1]], facing: 'n',
        // An engine does not start on an empty tank.
        liquids: { fuel_tank: { liquid: 'gasoline', volumeMicrolitres: 20000000 } },
      },
    ],
    actors: [],
    // Beside the car on its lot, so the look link's drive view takes it.
    player: { position: [crown[0], top, crown[1] + 2.5], bearing: 0 },
  }],
}
