import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.masonry-look',
  tier: 'scenario',
  optIn: true,
  debugOnly: true,
  content: ['layouts', 'starts'],
  dependencies: dependencies(['skelly.deadvox.scenario.holdout', 'skelly.deadvox.scenario.test-house.debug']),
});
