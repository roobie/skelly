import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.liquid-look',
  tier: 'scenario',
  optIn: true,
  content: ['starts'],
  dependencies: dependencies([
    'skelly.electric-power',
    'skelly.building-blocks',
    'skelly.materials',
    'skelly.structures',
    'skelly.natural-world',
    'skelly.containers',
    'skelly.fuel',
  ]),
});
