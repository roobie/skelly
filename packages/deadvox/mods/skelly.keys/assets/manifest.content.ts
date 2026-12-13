import { consumed } from '../../../../../tools/content/lib/built-pack.ts';
import modelsKeys from '../models-keys.json' with { type: 'json' };

const release = consumed('skelly.keys', [modelsKeys]);

export const releasedFiles = release.files;

export default { sources: release.sources };
