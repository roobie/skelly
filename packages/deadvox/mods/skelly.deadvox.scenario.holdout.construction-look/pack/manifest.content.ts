import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.holdout.construction-look',
  tier: 'scenario',
  debugOnly: true,
  optIn: true,
  content: ['starts'],
  dependencies: dependencies([
    'skelly.deadvox.scenario.debug',
    'skelly.deadvox.scenario.holdout',
    'skelly.deadvox.buildings',
    'skelly.deadvox.work-sites',
    'skelly.containers',
    'skelly.readables',
  ]),
  overrides: [{ pack: 'skelly.deadvox.scenario.holdout', entry: 'scenarios:holdout' }],
});
