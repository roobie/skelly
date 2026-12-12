import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.buildings.misc-support-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts'],
  dependencies: dependencies(['skelly.deadvox.buildings', 'skelly.deadvox.scenario.buildings.assembly-condition-look']),
});
