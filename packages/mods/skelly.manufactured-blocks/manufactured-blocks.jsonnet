// Industrial surfaces. Ground-contact events are authored per block even when several blocks share a
// surface (`PILLARS.md`, "Content forward compatibility"); the compiled JSON spells each pair out.
local landings = import 'packages/mods/skelly.audio.impact/landings.libsonnet';
local footstepEvents = {
  stone: { player: 'footstep_stone' },
  wood: { player: 'footstep_wood' },
};

local materials = {
  asphalt: 'masonry', concrete: 'masonry',
  siding_red: 'timber', siding_blue: 'timber',
  galvanized: 'metal', bitumen_felt: 'masonry',
  hazard_yellow: 'metal', chain_link: 'metal', camo_woodland: 'timber',
  steel_joist: 'metal', steel_leg: 'metal', steel_post: 'metal',
  slab_floor: 'reinforced_concrete', slab_deck: 'reinforced_concrete',
};
local block(id, name, color, surface, extra={}) =
  { id: id, material: materials[id], name: name, color: color, solid: true, drops: { default: 'item_drop_wood' } + landings.forBlock(materials[id]), footsteps: footstepEvents[surface] } + extra;

local asphalt = block('asphalt', 'Asphalt', '#3b3d40', 'stone', { pattern: 'noise', weatherable: true });
local paintedAsphalt = asphalt + { id: 'painted_asphalt', name: 'Painted asphalt', color: '#b9bcba' };
// A routed road's paving: laid over the land's own rises, so it eases each one-block rise along the road as the land
// beneath it does, where asphalt in a yard or a pad keeps its built edges square. The ramp runs the mesh border's
// length, the gentlest slope a block can take. A verge above it spills its slope onto the road's edge, which reads as
// natural ground creeping over a neglected road; the tidy paving takes only its own slopes, so its verge edge stays
// square. A road profile chooses between them by its surface.
local laidAsphalt = asphalt + { id: 'laid_asphalt', name: 'Laid asphalt road', rampLength: 8, slopesFrom: 'any' };
local tidyLaidAsphalt = laidAsphalt + { id: 'tidy_laid_asphalt', name: 'Tidy asphalt road', slopesFrom: 'own' };

{
  blocks: [
    asphalt,
    paintedAsphalt,
    laidAsphalt,
    tidyLaidAsphalt,
    block('concrete', 'Concrete', '#b5b3ad', 'stone', { pattern: 'noise', weatherable: true }),
    block('siding_red', 'Painted siding (faded red)', '#8f4b4b', 'stone', { pattern: 'siding', weatherable: true }),
    block('siding_blue', 'Painted siding (faded blue-grey)', '#7a8d94', 'stone', { pattern: 'siding', weatherable: true }),
    block('galvanized', 'Galvanized sheet', '#aab4b8', 'stone', { pattern: 'corrugated', weatherable: false }),
    // The felt is laid over a slab, so a cell of it breaks and falls as the masonry it covers.
    block('bitumen_felt', 'Bitumen roofing felt', '#3a3a3c', 'stone', { pattern: 'noise', weatherable: true }),
    block('hazard_yellow', 'Hazard paint', '#c9a43a', 'stone', { weatherable: false }),
    // A rolled steel section in red-oxide primer: a beam that carries a slab across a room wider than masonry spans.
    block('steel_joist', 'Steel joist', '#6e4436', 'stone', { weatherable: false }),
    // The same section standing as a tower's leg, a block of its own because joists also carry house floors.
    // Loose scrap when it falls: rubble bears weight, so a fallen leg would stand in for the leg and hold the tower up.
    block('steel_leg', 'Steel tower leg', '#6e4436', 'stone', {
      weatherable: false,
      // Above its steel's: a horde has to work at the leg long enough for the player above to thin it.
      siegeLeg: { durability: 550 },
      fallsTo: { yields: [{ item: 'scrap_steel', count: 1 }] },
    }),
    // The corner posts of such a tower's cab. Loose scrap too: rubble from a post re-anchors the wreck in the air.
    block('steel_post', 'Steel tower post', '#6e4436', 'stone', {
      weatherable: false,
      fallsTo: { yields: [{ item: 'scrap_steel', count: 1 }] },
    }),
    // A modern storey floor is a reinforced-concrete slab spanning wall to wall; the boarded one wears
    // floorboards over it, so it looks and sounds like planks underfoot but holds as the slab.
    block('slab_floor', 'Boarded slab floor', '#a0763f', 'wood', { pattern: 'planks', weatherable: true }),
    block('slab_deck', 'Concrete slab', '#b5b3ad', 'stone', { pattern: 'noise', weatherable: true }),
    block('chain_link', 'Chain-link fence', '#89979a', 'stone', {
      weatherable: false,
      opaque: false,
      soundBlocking: false,
      meleePass: { motions: ['thrust'], minimumActorReachMetres: 1 },
      wireMesh: { cellsPerBlock: 4, wireFraction: 0.08 },
      fencePosts: { widthBlocks: 0.12, spacingBlocks: 6 },
    }),
    block('camo_woodland', 'Weathered woodland camouflage', '#777b6a', 'stone', {
      pattern: 'camo',
      weatherable: true,
      patternPalette: ['#53694d', '#78634d', '#9b8a6b', '#3b4039'],
      patternWashout: 0.42,
    }),
  ],
}
