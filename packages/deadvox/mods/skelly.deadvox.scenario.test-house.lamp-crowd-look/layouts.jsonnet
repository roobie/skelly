local layout = (import '../skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet').layouts[0];
local stations = [0, 16, 32];
local front = [[-1, -2], [0, -2], [1, -2], [-1, -3], [0, -3], [1, -3]];
local around = [[-2, -2], [0, -2], [2, -2], [-2, 0], [2, 0], [-2, 2], [0, 2], [2, 2]];
local behind = [[-1, 2], [0, 2], [1, 2], [-1, 3], [0, 3], [1, 3]];
{
  layouts: [layout + {
    id: 'testHouseLampCrowdLook',
    terrain: [], water: [], woodlands: [],
    buildings: layout.buildings + [
      { template: 'lamp_crowd_room', position: [x, 20.5, -23], rotation: 0 }
      for x in stations
    ] + [{ template: 'lamp_crowd_ceiling_rooms', position: [-38, 20.5, -40], rotation: 0 }],
    player: { position: [3, 21, -15], bearing: 0 },
    showroom: layout.showroom + { slots: [] },
    actors: std.flattenArrays([
      [{ type: 'lamp_crowd_shambler', position: [stations[i] + 3 + p[0], 21, -15 + p[1]], chance: 1 }
       for p in [front, around, behind][i]]
      for i in std.range(0, 2)
    ]) + [
      { type: 'lamp_crowd_shambler', position: [1, 21, -22], chance: 1 },
      { type: 'lamp_crowd_crawler', position: [4, 21, -22], chance: 1 },
    ] + [
      { type: 'lamp_crowd_shambler', position: [-30 + p[0], 21, -34 + p[1]], chance: 1 }
      for p in front
    ],
  }],
}
