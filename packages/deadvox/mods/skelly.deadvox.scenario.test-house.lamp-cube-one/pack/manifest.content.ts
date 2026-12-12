import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.lamp-cube-one',
  tier: 'scenario',
  optIn: true,
  content: ['templates', 'layouts', 'starts'],
  dependencies: dependencies(['skelly.building-blocks', 'skelly.deadvox.scenario.test-house']),
});
