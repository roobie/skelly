local strip = import '../skelly.deadvox.scenario.test-house/look-strip.libsonnet';
local only(rows, id) = [row for row in rows if row.id == id][0];
local blocks = (import 'packages/mods/skelly.manufactured-blocks/manufactured-blocks.jsonnet').blocks;
local blockMaterials = (import 'packages/mods/skelly.natural-world/block-materials.jsonnet').blockMaterials;
local furniture = (import 'packages/mods/skelly.structures/structures-furniture.jsonnet').furniture;
local furnitureMaterials = (import 'packages/mods/skelly.natural-world/furniture-materials.jsonnet').furnitureMaterials;
local sounds = (import 'packages/mods/skelly.natural-world/sounds-furniture.jsonnet').sounds;
local enemies = (import '../skelly.deadvox.actors/enemies.jsonnet').actors;
local wall = [sense for sense in (import 'packages/mods/skelly.senses/senses.jsonnet').senses if sense.capability == 'player'][0].wall;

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

// The loudest sound a fight here makes is a blow on the arena itself. Arenas stand farther apart than any arena's actor
// hears that blow through its walls, as `packages/engine/src/core/agentPerception.ts`, `soundTier`, ranks it, so an
// earlier fight never wakes a later actor.
local blowRadius(sound) = only(sounds, sound).noise.radiusMetres;
local loudestBlow = std.max(
  blowRadius(only(blockMaterials, only(blocks, strip.wallBlock).material).blowSound),
  blowRadius(only(furnitureMaterials, only(furniture, door).material).blowSound),
);
local walledReach(type) =
  local agent = only(enemies, type).agent;
  loudestBlow * agent.hearing * wall.hearingRangeScale * agent.hearingModel.farMultiplier;
local reach = std.foldl(std.max, [walledReach(type) for type in arenas], 0);
local arenaWidth = arenaSize[0] * strip.blockSize;
local pitch = arenaWidth + std.ceil(reach);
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
