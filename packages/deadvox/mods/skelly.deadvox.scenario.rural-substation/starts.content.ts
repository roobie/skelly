import { fromLayouts } from '../../../../tools/content/lib/start-kit.ts';
import site from '../skelly.deadvox.rural-sites/rural-substation.json' with { type: 'json' };

export default { starts: fromLayouts(site.layouts) };
