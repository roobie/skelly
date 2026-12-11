import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.deadvox.labs.underground',
  tier: 'product',
  content: ['furniture'],
  dependencies: ['skelly.electric-power', 'skelly.natural-world'],
});
