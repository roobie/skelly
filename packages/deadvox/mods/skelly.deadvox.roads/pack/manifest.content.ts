import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.deadvox.roads',
  tier: 'product',
  optIn: true,
  content: ['roads'],
  dependencies: ['skelly.building-blocks', 'skelly.manufactured-blocks', 'skelly.natural-world'],
});
