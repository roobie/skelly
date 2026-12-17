import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.holdout.farmstead-look',
  tier: 'scenario',
  debugOnly: true,
  optIn: true,
  content: ['starts', 'templates'],
  dependencies: dependencies([
    'skelly.deadvox.scenario.debug',
    'skelly.deadvox.scenario.holdout',
    'skelly.deadvox.buildings',
    'skelly.deadvox.work-sites',
    'skelly.natural-world',
    'skelly.containers',
    'skelly.readables',
  ]),
  overrides: [{ pack: 'skelly.deadvox.scenario.holdout', entry: 'scenarios:holdout' }],
});
