import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// Its own pack because a start mod supplies exactly one start row; depending on the magic scenario lets the look
// link name this pack alone.
export default packManifest({
  id: 'skelly.deadvox.scenario.with-magic.melee-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts'],
  dependencies: dependencies(['skelly.deadvox.scenario.test-house', 'skelly.deadvox.scenario.with-magic']),
});
