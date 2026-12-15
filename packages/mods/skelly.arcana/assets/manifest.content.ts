import { consumed } from '../../../../tools/content/lib/built-pack.ts';
import modelsArcana from '../models-arcana.content.ts';

const release = consumed('skelly.arcana', [modelsArcana]);

export const releasedFiles = release.files;

export default { sources: release.sources };
