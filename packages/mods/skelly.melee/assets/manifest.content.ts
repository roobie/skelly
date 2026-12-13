import { consumed } from '../../../../tools/content/lib/built-pack.ts';
import modelsMelee from '../models-melee.content.ts';

const release = consumed('skelly.melee', [modelsMelee]);

export const releasedFiles = release.files;

export default { sources: release.sources };
