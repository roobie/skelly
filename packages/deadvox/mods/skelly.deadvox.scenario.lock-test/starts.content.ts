import { testStartsFromLayouts } from '../../../../tools/content/lib/start-kit.ts';
import site from './locks.json' with { type: 'json' };

export default { starts: testStartsFromLayouts(site.layouts) };
