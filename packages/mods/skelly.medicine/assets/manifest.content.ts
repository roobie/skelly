import { consumed } from '../../../../tools/content/lib/built-pack.ts';
import modelsMedicine from '../models-medicine.json' with { type: 'json' };

const release = consumed('skelly.medicine', [modelsMedicine]);

export const releasedFiles = release.files;

export default { sources: release.sources };
