import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.fridge-look',
  tier: 'scenario',
  optIn: true,
  content: ['starts'],
  dependencies: dependencies([
    'skelly.basic-foods',
    'skelly.building-blocks',
    'skelly.deadvox.work-sites',
    'skelly.electric-power',
    'skelly.electronics',
    'skelly.ground-vehicles',
    'skelly.hand-tools',
    'skelly.household-electrical',
    'skelly.materials',
    'skelly.packaged-foods',
    'skelly.structures',
  ]),
});
