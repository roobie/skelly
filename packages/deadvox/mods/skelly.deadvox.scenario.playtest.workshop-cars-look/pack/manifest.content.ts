import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// Its own pack because a start mod supplies exactly one start row. It depends on the packs that own the workshop
// hall, its cars and the shotgun, so the look link names this pack alone.
export default packManifest({
  id: 'skelly.deadvox.scenario.playtest.workshop-cars-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts'],
  dependencies: dependencies(['skelly.deadvox.buildings', 'skelly.ground-vehicles', 'skelly.firearms']),
});
