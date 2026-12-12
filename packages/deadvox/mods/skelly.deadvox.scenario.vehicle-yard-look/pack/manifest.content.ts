import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// Its own pack because a start mod supplies exactly one start row.
export default packManifest({
  id: 'skelly.deadvox.scenario.vehicle-yard-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts'],
  dependencies: dependencies([
    'skelly.deadvox.buildings',
    'skelly.deadvox.site-generation',
    'skelly.deadvox.work-sites',
    'skelly.ground-vehicles',
  ]),
});
