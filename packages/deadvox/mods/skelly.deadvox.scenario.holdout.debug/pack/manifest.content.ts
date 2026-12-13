import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// The debug look replaces the Holdout scenario entry with the same site and its debug waves. Its one
// start row is a debug fixture, so the pack names no default start; a link reaches it through `start-mod`,
// like the test-house debug starts (`packages/deadvox/docs/url-mods.md`, "Start mod").
export default packManifest({
  id: 'skelly.deadvox.scenario.holdout.debug',
  tier: 'scenario',
  optIn: true,
  debugOnly: true,
  content: ['holdout-debug'],
  dependencies: dependencies(['skelly.deadvox.scenario.holdout']),
  overrides: [{ pack: 'skelly.deadvox.scenario.holdout', entry: 'scenarios:holdout' }],
});
