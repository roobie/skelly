// Ground-contact events are authored per block even when several blocks share a surface
// (`PILLARS.md`, "Content forward compatibility"); the compiled JSON spells each pair out.
local landings = import 'packages/mods/skelly.audio.impact/landings.libsonnet';
local footstepEvents = {
  grass: { player: 'footstep_grass' },
  dirt: { player: 'footstep_mud' },
  heather: { player: 'footstep_heather' },
  mud: { player: 'footstep_wet_mud' },
  sand: { player: 'footstep_sand' },
  stone: { player: 'footstep_stone' },
  // Wading borrows the mud events until the wading round gives water a sound of its own.
  wade: { player: 'footstep_mud' },
};
// Loose ground eases its one-block rises into slopes, and takes the slopes of any raised ground that eases; rock keeps
// its edges.
local rampLengths = { soil: 8 };
local hardBlock(id, name, color, material, surface, extra={}) =
  { id: id, material: material, name: name, color: color, solid: true, drops: { default: 'item_drop_wood' } + landings.forBlock(material), footsteps: footstepEvents[surface] }
  + extra;
local block(id, name, color, material, surface, extra={}) =
  hardBlock(id, name, color, material, surface, extra)
  + (if std.objectHas(rampLengths, material) then { rampLength: rampLengths[material], slopesFrom: 'any' } else {});
// The look of heather, which the block of the same look on rock repeats (`PATTERN_SETTINGS`).
local heatherLook = {
  pattern: 'heather',
  weatherable: false,
  softEdge: true,
  patternColors: { stem: '#4c4634', green: '#5a6438', bloom: '#86607c', gap: '#2c2820' },
  patternValues: { bloom: 0.55 },
};
// Rock and its loose stone share one palette, so a scree patch reads as the rock's own litter. The pattern draws these
// colours itself; the block colour only anchors the corner shading it reads back (`PATTERN_SETTINGS`).
local rockColors = {
  cool: '#7f8488',
  warm: '#948a7c',
};
{
  blocks: [
    block('grass', 'Grass', '#5b8c3a', 'soil', 'grass', { pattern: 'noise', weatherable: false, softEdge: true }),
    block('dirt', 'Dirt', '#7a5a3a', 'soil', 'dirt', { pattern: 'noise', weatherable: false }),
    // Dark olive and brown stems, with the purple bloom only as a speckle over part of the sward.
    block('heather', 'Heather', '#4c4634', 'soil', 'heather', heatherLook),
    // The surfaces a rock class mixes in keep the rock's hard edges, so the mosaic never reshapes the ground.
    hardBlock('rock_heather', 'Heather on rock', '#4c4634', 'soil', 'heather', heatherLook),
    hardBlock('rock_grass', 'Grass on rock', '#5b8c3a', 'soil', 'grass', { pattern: 'noise', weatherable: false, softEdge: true }),
    block('mud', 'Mud', '#514134', 'soil', 'mud', { pattern: 'noise', weatherable: false, softEdge: true }),
    block('stone', 'Stone', '#8a8d91', 'masonry', 'stone', { pattern: 'rough', weatherable: true }),
    block('rock', 'Natural stone', '#7f8488', 'masonry', 'stone', {
      pattern: 'rock',
      weatherable: false,
      softEdge: true,
      patternColors: rockColors + { lichen: '#aeb294', lichen_warm: '#b39a62', moss: '#566b3a' },
      patternValues: { lichen: 0.45, joints: 0.85 },
    }),
    block('scree', 'Loose stone', '#7f8488', 'masonry', 'stone', {
      pattern: 'scree',
      weatherable: false,
      softEdge: true,
      patternColors: rockColors,
    }),
    block('sand', 'Sand', '#d6c68f', 'soil', 'sand', { pattern: 'noise', weatherable: false }),
    block('gravel', 'Gravel', '#9a9388', 'soil', 'stone', { pattern: 'noise', weatherable: false }),
    block('water', 'Water', '#3b6e8f', 'liquid', 'wade', {
      collectsLiquid: 'water',
      solid: false,
      opaque: false,
      weatherable: false,
      liquid: {
        pace: [0.7, 0.5, 0.32],
        verticalMetresPerSimSecond: 1,
        eyeClearanceMetres: 0.25,
        surface: {
          shelf: { brightness: 1.35, pattern: 'noise' },
          deep: { brightness: 0.72, pattern: 'none' },
        },
      },
    }),
  ],
}
