import { testStartsFromLayouts } from '../../../../tools/content/lib/start-kit.ts';
import house from './layouts-test-house.json' with { type: 'json' };

export default { starts: testStartsFromLayouts(house.layouts) };
