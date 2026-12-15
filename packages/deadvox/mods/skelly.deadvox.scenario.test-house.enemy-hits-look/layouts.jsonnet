local strip = import '../skelly.deadvox.scenario.test-house/look-strip.libsonnet';

// Each actor waits behind a closed door and a baffle, so it neither strays nor sees out until the player opens the door
// and steps round the baffle.
local arenas = ['shambler', 'runner', 'brute_shambler', 'crawler'];
local door = 'wood_door';
local arenaSize = [7, 6, 9];
local arenaCell(x, y, z) =
  if y == 0 || x == 0 || x == arenaSize[0] - 1 || z == arenaSize[2] - 1 then 'k'
  else if z == 0 then (if strip.within(x, 1, 2) && y <= 4 then 'D' else 'k')
  else if z == 3 && x <= 3 then 'k'
  else '.';

// Arenas stand far enough apart that no actor hears another arena's fight through the walls, so an earlier fight never
// wakes a later actor; `packages/deadvox/test/furnitureShoveLook.test.ts` holds the spacing to that.
local pitch = 43.5;
local firstX = -20;
local arenaX(i) = firstX + pitch * i;

{
  templates: [
    strip.template('test_house_enemy_hits_arena', arenaSize, {
      D: { furniture: door, facing: 'n', fixed: true },
    }, arenaCell),
  ],
  layouts: [strip.site('testHouseEnemyHitsLook', {
    buildings: [
      strip.building('test_house_enemy_hits_arena', arenaX(i))
      for i in std.range(0, std.length(arenas) - 1)
    ],
    actors: [
      { type: arenas[i], position: strip.centre(arenaX(i), 3.5, 6), chance: 1 }
      for i in std.range(0, std.length(arenas) - 1)
    ],
    // On the walkway before the first arena's door, facing it, beyond the reach of a standing player's footsteps.
    player: { position: [firstX + 1, strip.floorTop, strip.front - 2], bearing: 180 },
  })],
}
