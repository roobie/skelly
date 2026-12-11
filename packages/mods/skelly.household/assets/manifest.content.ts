import { consumed } from '../../../../tools/content/lib/built-pack.ts';
import modelsHousehold from '../models-household.json' with { type: 'json' };

const release = consumed('skelly.household', [modelsHousehold]);

export const releasedFiles = release.files;

export default { sources: release.sources };
