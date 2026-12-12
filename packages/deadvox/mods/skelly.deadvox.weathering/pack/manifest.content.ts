import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.deadvox.weathering',
  tier: 'product',
  content: ['deadvox-weathering'],
  dependencies: ['skelly.weathering'],
});
