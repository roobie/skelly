import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

// Deadvox with the magic pack turned on, picked through `?mods=`; the run starts where the product's default start
// puts it, and this pack's patch hands that start the wand, the spell and its mana. Depending on the product is what
// lets the patch reach the start.
export default packManifest({
  id: 'skelly.deadvox.scenario.with-magic',
  tier: 'scenario',
  optIn: true,
  content: ['start-grants'],
  dependencies: ['skelly.building-blocks', 'skelly.deadvox', 'skelly.deadvox.magic'],
});
