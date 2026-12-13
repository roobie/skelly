import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// Its own pack because a start mod supplies exactly one start row. Depending on the site's pack and any debug
// mods the scene needs lets the look link name this pack alone.
export default packManifest({
  id: 'skelly.deadvox.scenario.look-template',
  tier: 'scenario',
  optIn: true,
  content: ['starts'],
  dependencies: dependencies(['skelly.deadvox.scenario.test-house.debug', 'skelly.firearms']),
});
