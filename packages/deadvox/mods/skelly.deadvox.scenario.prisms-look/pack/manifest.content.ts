import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.prisms-look',
  tier: 'scenario',
  optIn: true,
  content: ['blueprints', 'items', 'layouts', 'starts', 'templates'],
  dependencies: dependencies([
    'skelly.deadvox.site-generation',
    'skelly.ground-vehicles',
    'skelly.manufactured-blocks',
    'skelly.building-blocks',
    'skelly.natural-world',
  ]),
});
