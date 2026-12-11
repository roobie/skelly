import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.voice-size',
  tier: 'scenario',
  content: ['layouts-voice-size', 'starts'],
  dependencies: [
    'skelly.basic-recipes',
    'skelly.deadvox.actors',
    'skelly.deadvox.site-generation',
    'skelly.light-sources',
    'skelly.medicine',
    'skelly.melee',
    'skelly.packaged-foods',
    'skelly.wearables',
  ],
});
