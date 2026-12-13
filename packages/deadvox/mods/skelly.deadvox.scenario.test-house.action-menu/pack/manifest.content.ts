import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// A separate start mod selects one loadout without bringing the debug scene's hostile actor into the review.
export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.action-menu',
  tier: 'scenario',
  optIn: true,
  content: ['starts'],
  dependencies: dependencies([
    'skelly.deadvox.scenario.debug',
    'skelly.deadvox.scenario.test-house',
    'skelly.body',
    'skelly.electric-power',
    'skelly.flame-tools',
    'skelly.materials',
  ]),
});
