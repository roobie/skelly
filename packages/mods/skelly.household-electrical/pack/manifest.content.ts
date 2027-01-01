import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.household-electrical',
  tier: 'theme',
  content: ['household-electrical-furniture'],
  dependencies: ['skelly.electric-power', 'skelly.electronics', 'skelly.materials', 'skelly.natural-world'],
});
