import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.buildings.fixtures-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts', 'templates'],
  dependencies: dependencies([
    'skelly.deadvox.loot',
    'skelly.household-electrical',
    'skelly.manufactured-blocks',
    'skelly.structures',
  ]),
});
