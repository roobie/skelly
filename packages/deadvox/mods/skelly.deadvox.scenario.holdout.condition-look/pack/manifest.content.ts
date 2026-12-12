import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.holdout.condition-look',
  tier: 'scenario',
  optIn: true,
  content: ['condition-look'],
  dependencies: dependencies([
    'skelly.deadvox.scenario.debug',
    'skelly.deadvox.scenario.holdout',
    'skelly.containers',
    'skelly.materials',
  ]),
});
