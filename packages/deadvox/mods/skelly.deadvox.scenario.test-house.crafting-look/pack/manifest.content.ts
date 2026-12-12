import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.crafting-look',
  tier: 'scenario',
  optIn: true,
  content: ['starts', 'catalogue', 'housing'],
  dependencies: dependencies(['skelly.deadvox', 'skelly.deadvox.scenario.test-house', 'skelly.containers']),
});
