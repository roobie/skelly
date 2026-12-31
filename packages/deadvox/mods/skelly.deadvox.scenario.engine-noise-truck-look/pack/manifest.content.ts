import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// Its own pack because a start mod supplies exactly one start row.
export default packManifest({
  id: 'skelly.deadvox.scenario.engine-noise-truck-look',
  tier: 'scenario',
  optIn: true,
  content: ['templates', 'layouts', 'starts'],
  dependencies: dependencies(['skelly.deadvox.site-generation', 'skelly.ground-vehicles', 'skelly.deadvox.actors']),
});
