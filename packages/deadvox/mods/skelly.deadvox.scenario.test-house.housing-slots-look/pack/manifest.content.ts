import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.housing-slots-look',
  tier: 'scenario',
  optIn: true,
  content: ['housing-slots', 'layouts', 'starts'],
  dependencies: dependencies(['skelly.deadvox', 'skelly.deadvox.scenario.test-house', 'skelly.structures']),
});
