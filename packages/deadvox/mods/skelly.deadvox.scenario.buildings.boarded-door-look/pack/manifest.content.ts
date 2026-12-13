import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.buildings.boarded-door-look',
  tier: 'scenario',
  optIn: true,
  content: ['kits', 'layouts', 'starts'],
  dependencies: dependencies(['skelly.deadvox.scenario.gauntlet.city']),
});
