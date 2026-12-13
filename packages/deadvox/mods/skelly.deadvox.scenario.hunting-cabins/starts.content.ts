import { fromLayouts } from '../../../../tools/content/lib/start-kit.ts';
import site from './hunting-cabins.json' with { type: 'json' };

export default { starts: fromLayouts(site.layouts) };
