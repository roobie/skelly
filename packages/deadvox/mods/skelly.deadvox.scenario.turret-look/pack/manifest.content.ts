import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.turret-look',
  tier: 'scenario',
  optIn: true,
  content: ['starts'],
  dependencies: dependencies([
    'skelly.electric-power',
    'skelly.building-blocks',
    'skelly.structures',
    'skelly.deadvox.actors',
    'skelly.hand-tools',
  ]),
});
