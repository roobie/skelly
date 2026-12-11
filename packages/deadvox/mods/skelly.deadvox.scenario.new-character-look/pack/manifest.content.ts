import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// Its own pack because a start mod supplies exactly one start row, and the site that blocks the default spawn
// ships with it.
export default packManifest({
  id: 'skelly.deadvox.scenario.new-character-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts', 'templates'],
  dependencies: dependencies([
    'skelly.body',
    'skelly.deadvox.actors',
    'skelly.deadvox.scenario.test-house',
    'skelly.deadvox.site-generation',
  ]),
});
