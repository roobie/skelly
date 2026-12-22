export const numbered = (stem: string, numbers: number[]) =>
  numbers.map((n) => `assets/audio/${stem}-${String(n).padStart(2, '0')}.ogg`);

export const grassSand = numbered('footstep-grass-sand', [1, 2, 3, 4, 5, 6]);
export const stone = numbered('footstep-stone', [1, 2, 3, 4, 5, 6]);
export const wood = numbered('footstep-wood', [1, 2, 3]);
export const leaves = numbered('footstep-leaves', [1]);
export const dirt = numbered('footstep-mud', [1, 2, 3, 4]);

export type Variants = (string | { recipe: string; jfxr: object })[];
export const quietSound = (
  id: string,
  description: string,
  variants: Variants,
  settings: {
    gain: number;
    pitch: number[];
    gainJitter: number[];
    interval: number;
    category?: 'body' | 'world';
  },
) => ({
  id,
  description,
  variants,
  gain: settings.gain,
  pitchJitter: settings.pitch,
  gainJitter: settings.gainJitter,
  minIntervalSimSeconds: settings.interval,
  category: settings.category ?? 'world',
  noise: { enabled: false, radiusMetres: 1 },
});
