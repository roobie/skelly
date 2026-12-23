import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.refuel-look',
  tier: 'scenario',
  optIn: true,
  content: ['starts'],
  dependencies: dependencies([
    'skelly.electric-power',
    'skelly.household-electrical',
    'skelly.building-blocks',
    'skelly.containers',
    'skelly.deadvox.site-generation',
    'skelly.ground-vehicles',
  ]),
});
