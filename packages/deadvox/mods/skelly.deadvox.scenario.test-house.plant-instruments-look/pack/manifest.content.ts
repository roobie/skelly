import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.plant-instruments-look',
  tier: 'scenario',
  optIn: true,
  content: ['instruments', 'layouts', 'starts'],
  dependencies: dependencies([
    'skelly.deadvox',
    'skelly.deadvox.scenario.test-house',
    'skelly.building-blocks',
    'skelly.structures',
    'skelly.electric-power',
    'skelly.manufactured-blocks',
  ]),
});
