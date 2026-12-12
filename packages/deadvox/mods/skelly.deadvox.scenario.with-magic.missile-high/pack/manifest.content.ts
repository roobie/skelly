import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { missileDependencies } from '../../skelly.deadvox.scenario.with-magic/missile-dependencies.ts';

// Its own pack because a start mod supplies exactly one start row; depending on the magic scenario lets the look
// link name this pack alone.
export default packManifest({
  id: 'skelly.deadvox.scenario.with-magic.missile-high',
  tier: 'scenario',
  optIn: true,
  content: ['missile-look'],
  dependencies: missileDependencies,
});
