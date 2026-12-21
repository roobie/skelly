import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.outfit-fit-look',
  tier: 'scenario',
  optIn: true,
  content: ['lineup', 'starts'],
  dependencies: dependencies(['skelly.deadvox.actors', 'skelly.bestiary', 'skelly.wearables', 'skelly.containers']),
});
