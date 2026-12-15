import { consumed } from '../../../../tools/content/lib/built-pack.ts';
import modelsTraps from '../models-traps.content.ts';

const release = consumed('skelly.traps', [modelsTraps]);

export const releasedFiles = release.files;

export default { sources: release.sources };
