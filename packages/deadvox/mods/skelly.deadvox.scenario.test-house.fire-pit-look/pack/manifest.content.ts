import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.fire-pit-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts'],
  dependencies: dependencies([
    'skelly.deadvox.scenario.test-house',
    'skelly.deadvox.actors',
    'skelly.basic-recipes',
    'skelly.deadvox.labs.underground',
    'skelly.flame-tools',
    'skelly.household-electrical',
    'skelly.light-sources',
    'skelly.manufactured-blocks',
    'skelly.materials',
    'skelly.structures',
  ]),
});
