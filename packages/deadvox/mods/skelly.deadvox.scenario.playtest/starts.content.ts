import { testStartsFromLayouts } from '../../../../tools/content/lib/start-kit.ts';
import layout from './layouts-playtest.json' with { type: 'json' };

export default { starts: testStartsFromLayouts(layout.layouts) };
