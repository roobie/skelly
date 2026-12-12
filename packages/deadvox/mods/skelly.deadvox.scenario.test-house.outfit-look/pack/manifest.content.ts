import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.outfit-look',
  tier: 'scenario',
  optIn: true,
  content: ['outfits', 'layouts', 'starts'],
  dependencies: dependencies(['skelly.deadvox.scenario.test-house', 'skelly.deadvox.actors', 'skelly.firearms']),
});
