import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// Its own pack because a start mod supplies exactly one start row; the leaper's pack is named so the look link
// pulls it in.
export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.leaper-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts'],
  dependencies: dependencies(['skelly.deadvox.scenario.test-house', 'skelly.bestiary', 'skelly.firearms']),
});
