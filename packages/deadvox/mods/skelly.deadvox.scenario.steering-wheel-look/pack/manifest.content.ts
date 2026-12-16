import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.steering-wheel-look',
  tier: 'scenario',
  optIn: true,
  content: ['starts'],
  dependencies: dependencies(['skelly.deadvox.scenario.vehicle-yard-look']),
});
