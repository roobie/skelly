import { heather, mud } from '../../../tools/content/lib/ground-steps.ts';
import {
  dirt,
  grassSand,
  leaves,
  numbered,
  quietSound,
  stone,
  type Variants,
  wood,
} from '../../../tools/content/lib/sounds.ts';

const footstep = (
  id: string,
  surface: string,
  variants: Variants,
  { gain, pitch = [0.96, 1.04] }: { gain: number; pitch?: number[] },
) =>
  quietSound(id, `Walk, jog or sprint over ${surface}.`, variants, {
    gain,
    pitch,
    gainJitter: [0.86, 1.12],
    interval: 0.2,
    category: 'body',
  });

export default {
  sounds: [
    footstep('footstep_grass', 'grass', grassSand, { gain: 0.2 }),
    footstep('footstep_sand', 'sand', grassSand, { gain: 0.22 }),
    footstep('footstep_heather', 'heather', heather(false), { gain: 0.18 }),
    footstep('footstep_wet_mud', 'wet mud', mud(false), { gain: 0.22 }),
    footstep('footstep_mud', 'dirt or shallow water', dirt, { gain: 0.24, pitch: [0.94, 1.05] }),
    footstep('footstep_stone', 'a hard surface such as stone, concrete, brick or tile', stone, { gain: 0.24 }),
    footstep('footstep_wood', 'planks', wood, { gain: 0.22 }),
    footstep('footstep_leaves', 'fabric or carpet', leaves, { gain: 0.18 }),
    quietSound(
      'item_drop_wood',
      'Drop an item into a pile, or spill it onto the ground.',
      numbered('item_drop_wood', [1, 2]),
      {
        gain: 0.55,
        pitch: [0.96, 1.04],
        gainJitter: [0.9, 1.1],
        interval: 0.08,
      },
    ),
  ],
};
