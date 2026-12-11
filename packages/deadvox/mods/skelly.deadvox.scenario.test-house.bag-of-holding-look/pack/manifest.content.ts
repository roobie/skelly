import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// The start wears the debug stockpile bag before placing this kit's mixed contents.
export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.bag-of-holding-look',
  tier: 'scenario',
  optIn: true,
  content: ['starts'],
  dependencies: dependencies([
    'skelly.deadvox.scenario.debug',
    'skelly.deadvox.scenario.test-house',
    'skelly.firearms',
    'skelly.materials',
  ]),
});
