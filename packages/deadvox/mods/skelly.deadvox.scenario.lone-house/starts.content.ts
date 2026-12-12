import { fromLayouts } from '../../../../tools/content/lib/start-kit.ts';
import site from './layouts.json' with { type: 'json' };

export default { starts: fromLayouts(site.layouts) };
