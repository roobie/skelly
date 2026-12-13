import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// Its own pack because a start mod supplies exactly one start row.
export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.severed-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts', 'templates'],
  dependencies: dependencies([
    'skelly.building-blocks',
    'skelly.deadvox.scenario.test-house',
    'skelly.deadvox.actors',
    'skelly.structures',
  ]),
});
