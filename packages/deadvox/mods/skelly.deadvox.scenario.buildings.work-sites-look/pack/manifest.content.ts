import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// It depends on the packs that own the sites and the buildings they are judged against, so the look link names this
// pack alone.
export default packManifest({
  id: 'skelly.deadvox.scenario.buildings.work-sites-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts'],
  dependencies: dependencies([
    'skelly.deadvox.buildings',
    'skelly.deadvox.rural-sites',
    'skelly.deadvox.work-sites',
    'skelly.structures',
  ]),
});
