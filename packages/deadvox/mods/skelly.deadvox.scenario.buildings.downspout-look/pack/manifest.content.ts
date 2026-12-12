import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.buildings.downspout-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts', 'templates'],
  dependencies: dependencies(['skelly.containers', 'skelly.manufactured-blocks', 'skelly.structures']),
});
