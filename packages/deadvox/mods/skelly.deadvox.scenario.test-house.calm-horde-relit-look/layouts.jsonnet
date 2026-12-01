local layout = (import '../skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet').layouts[0];
// A chain-link pen holds the group, so it sees the lamps and never reaches them or the player. A plank room stands
// opposite, past night sight of the pen: its west wall has an open gap before one lamp and a curtained window before
// the other. Each lamp stands on a one-cell plinth, so a lamp put back lands on the same spot.
local width = 52;
local depth = 19;
local pen = { x0: 1, x1: 17, z0: 1, z1: 17 };
local room = { x0: 44, x1: 51, z0: 0, z1: 18 };
local gap = { z0: 3, z1: 5 };
local window = { z0: 13, z1: 15 };
local plinths = [[46, 4], [46, 14]];
local onRing(box, x, z) =
  x >= box.x0 && x <= box.x1 && z >= box.z0 && z <= box.z1
  && (x == box.x0 || x == box.x1 || z == box.z0 || z == box.z1);
local opening(y) = y >= 2 && y <= 4;
local within(span, z) = z >= span.z0 && z <= span.z1;
local cell(x, y, z) =
  if y == 0 then 'k'
  else if y == 6 && x >= room.x0 then 'p'
  else if onRing(pen, x, z) then 'f'
  else if x == room.x0 && opening(y) && within(gap, z) then '.'
  else if x == room.x0 && opening(y) && within(window, z) then 'G'
  else if onRing(room, x, z) then 'p'
  else if y <= 2 && std.member(plinths, [x, z]) then 'p'
  else '.';
local layer(y) = [
  std.join('', [cell(x, y, z) for x in std.range(0, width - 1)])
  for z in std.range(0, depth - 1)
];
{
  templates: [{
    id: 'test_house_calm_relit',
    lootContext: { usage: ['Residential'], tier: 'Tier1' },
    size: [width, 7, depth],
    palette: {
      '.': 'air',
      k: 'concrete',
      f: 'chain_link',
      p: 'plank_wall',
      // A west-facing window's back is the room, where its curtain hangs.
      G: {
        furniture: 'clear_casement_window',
        facing: 'w',
        fixed: true,
        boarding: { type: 'window_curtain', side: 'back' },
      },
    },
    layers: [layer(y) for y in std.range(0, 6)],
  }],
  layouts: [layout + {
    id: 'testHouseCalmHordeRelitLook',
    buildings: layout.buildings + [{ template: 'test_house_calm_relit', position: [-30, 20.5, 25], rotation: 0 }],
    hordes: [{ id: 'penned', position: [-25.5, 21, 29.5] }],
    actors: [],
    player: { position: [-5.75, 21, 29.75], bearing: 90 },
    showroom: layout.showroom + { slots: [] },
  }],
}
