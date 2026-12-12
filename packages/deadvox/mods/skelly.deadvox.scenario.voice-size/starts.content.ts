import { testStartsFromLayouts } from '../../../../tools/content/lib/start-kit.ts';
import site from './layouts-voice-size.json' with { type: 'json' };

export default { starts: testStartsFromLayouts(site.layouts) };
