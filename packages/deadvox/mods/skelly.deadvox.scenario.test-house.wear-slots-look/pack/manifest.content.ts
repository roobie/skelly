import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.wear-slots-look',
  tier: 'scenario',
  optIn: true,
  content: ['wear-slots', 'starts'],
  dependencies: dependencies(['skelly.deadvox.scenario.test-house.debug', 'skelly.body', 'skelly.containers']),
});
