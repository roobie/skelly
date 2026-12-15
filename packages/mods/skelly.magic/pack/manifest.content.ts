import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';

// Opt-in because magic is outside some products' tone; a product brings it in through a compatibility pack
// (`packages/deadvox/docs/magic-mod.md`, "Why a mod, and which products use it").
export default packManifest({
  id: 'skelly.magic',
  tier: 'theme',
  optIn: true,
  content: ['magic-items', 'magic-pools', 'magic-spells'],
  dependencies: ['skelly.arcana', 'skelly.attributes', 'skelly.body', 'skelly.melee-classes'],
});
