import { figures } from '../../../../tools/content/lib/built-pack.ts';
import leaper from '../../../skelly-assets/built/skelly.bestiary/actors/leaper.body.json' with { type: 'json' };

// The bestiary build keys a mob's row by its id alone, while a figure row is keyed by type and seed
// (`packages/engine/src/core/schema/actors.ts`, `actorFigureKey`), so the seed comes from the baked body.
const seed: number = leaper.seed;

export default {
  actorFigures: figures('skelly.bestiary')
    .filter((row) => row.id === 'leaper')
    .map((row) => ({ ...row, id: row.id + '.' + seed })),
};
