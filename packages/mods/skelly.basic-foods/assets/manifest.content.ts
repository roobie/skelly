import { consumed } from '../../../../tools/content/lib/built-pack.ts';
import modelsBasicFoods from '../models-basic-foods.json' with { type: 'json' };

const release = consumed('skelly.basic-foods', [modelsBasicFoods]);

export const releasedFiles = release.files;

export default { sources: release.sources };
