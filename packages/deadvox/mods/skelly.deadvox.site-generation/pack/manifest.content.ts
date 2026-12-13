import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.deadvox.site-generation',
  tier: 'product',
  content: ['site-generation'],
  dependencies: ['skelly.natural-world', 'skelly.manufactured-blocks'],
});
