import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// Its own pack because a start mod supplies exactly one start row.
export default packManifest({
  id: 'skelly.deadvox.scenario.seated-entry-blocked-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts', 'vehicles'],
  dependencies: dependencies([
    'skelly.deadvox.site-generation',
    'skelly.ground-vehicles',
    'skelly.hand-tools',
    'skelly.natural-world',
  ]),
});
