import { consumed } from '../../../../tools/content/lib/built-pack.ts';
import modelsElectricPower from '../models-electric-power.content.ts';

const release = consumed('skelly.electric-power', [modelsElectricPower]);

export const releasedFiles = release.files;

export default { sources: release.sources };
