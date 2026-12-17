import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.water.metal-load-look',
  tier: 'scenario',
  optIn: true,
  content: ['starts'],
  dependencies: dependencies(['skelly.deadvox.scenario.water', 'skelly.containers', 'skelly.materials']),
});
