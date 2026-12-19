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
local block(id, name, color, material, surface, extra={}) =
  { id: id, material: material, name: name, color: color, solid: true, drops: { default: 'item_drop_wood' } + landings.forBlock(material), footsteps: footstepEvents[surface] }
  + (if std.objectHas(rampLengths, material) then { rampLength: rampLengths[material], slopesFrom: 'any' } else {})
  + extra;
{
  blocks: [
    block('grass', 'Grass', '#5b8c3a', 'soil', 'grass', { pattern: 'noise', weatherable: false }),
    block('dirt', 'Dirt', '#7a5a3a', 'soil', 'dirt', { pattern: 'noise', weatherable: false }),
    block('heather', 'Heather', '#876582', 'soil', 'heather', { pattern: 'noise', weatherable: false }),
    block('mud', 'Mud', '#514134', 'soil', 'mud', { pattern: 'noise', weatherable: false }),
    block('stone', 'Stone', '#8a8d91', 'masonry', 'stone', { pattern: 'rough', weatherable: true }),
    block('rock', 'Natural stone', '#8a8d91', 'masonry', 'stone', { pattern: 'rough', weatherable: false }),
    block('sand', 'Sand', '#d6c68f', 'soil', 'sand', { pattern: 'noise', weatherable: false }),
    block('gravel', 'Gravel', '#9a9388', 'soil', 'stone', { pattern: 'noise', weatherable: false }),
    block('water', 'Water', '#3b6e8f', 'liquid', 'wade', {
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
