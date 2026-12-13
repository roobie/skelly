import { consumed } from '../../../../../tools/content/lib/built-pack.ts';
import figuresBestiary from '../figures-bestiary.json' with { type: 'json' };

const release = consumed('skelly.bestiary', [figuresBestiary]);

export const releasedFiles = release.files;

export default { sources: release.sources };
