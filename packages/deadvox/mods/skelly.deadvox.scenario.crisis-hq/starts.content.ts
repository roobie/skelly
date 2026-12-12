import { fromLayouts } from '../../../../tools/content/lib/start-kit.ts';
import site from '../skelly.deadvox.crisis-hq/crisis-hq.json' with { type: 'json' };

export default { starts: fromLayouts(site.layouts) };
