// Ground-contact events are authored per block even when several blocks share a surface
// (`PILLARS.md`, "Content forward compatibility"); the compiled JSON spells each pair out.
import * as landings from '../skelly.audio.impact/landings.ts';

const footstepEvents = {
  grass: { player: 'footstep_grass' },
  mud: { player: 'footstep_mud' },
  sand: { player: 'footstep_sand' },
  stone: { player: 'footstep_stone' },
  // Wading borrows the mud events until the wading round gives water a sound of its own.
  wade: { player: 'footstep_mud' },
};
// Loose ground eases its one-block rises into slopes; rock keeps its edges.
const rampLengths: Record<string, number> = { soil: 8 };
const block = (
  id: string,
  name: string,
  color: string,
  material: string,
  surface: keyof typeof footstepEvents,
  extra: object = {},
) => ({
  id,
  material,
  name,
  color,
  solid: true,
  drops: { default: 'item_drop_wood', ...landings.forBlock(material) },
  footsteps: footstepEvents[surface],
  ...(Object.hasOwn(rampLengths, material) ? { rampLength: rampLengths[material] } : {}),
  ...extra,
});

export default {
  blocks: [
    block('grass', 'Grass', '#5b8c3a', 'soil', 'grass', { pattern: 'noise', weatherable: false }),
    block('dirt', 'Dirt', '#7a5a3a', 'soil', 'mud', { pattern: 'noise', weatherable: false }),
    block('stone', 'Stone', '#8a8d91', 'masonry', 'stone', { pattern: 'rough', weatherable: true }),
    block('rock', 'Natural stone', '#8a8d91', 'masonry', 'stone', { pattern: 'rough', weatherable: false }),
    block('sand', 'Sand', '#d6c68f', 'soil', 'sand', { pattern: 'noise', weatherable: false }),
    block('water', 'Water', '#3b6e8f', 'liquid', 'wade', {
      solid: false,
      opaque: false,
      liquid: true,
      weatherable: false,
    }),
  ],
};
