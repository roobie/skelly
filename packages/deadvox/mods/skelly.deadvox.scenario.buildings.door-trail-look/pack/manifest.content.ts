import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.buildings.door-trail-look',
  tier: 'scenario',
  optIn: true,
  content: ['buildings', 'layouts', 'starts'],
  dependencies: dependencies(['skelly.deadvox.buildings']),
});
