import { consumed } from '../../../../tools/content/lib/built-pack.ts';
import soundsImpact from '../sounds-impact.json' with { type: 'json' };

const release = consumed('skelly.audio.impact', [soundsImpact]);

export const releasedFiles = release.files;

export default { sources: release.sources };
