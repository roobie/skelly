import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

// Why a scenario is played by picking a pack that names its start: `packages/deadvox/docs/url-mods.md`, "Committed scenarios".
export default packManifest({
  id: 'skelly.deadvox.scenario.playtest.play',
  tier: 'scenario',
  defaultStart: 'playtest',
  optIn: true,
  dependencies: ['skelly.deadvox', 'skelly.deadvox.scenario.playtest'],
  overrides: [{ pack: 'skelly.deadvox', entry: 'defaultStart' }],
});
