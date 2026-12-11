import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

// Why a scenario is played by picking a pack that names its start: `packages/deadvox/docs/url-mods.md`, "Committed scenarios".
export default packManifest({
  id: 'skelly.deadvox.scenario.gauntlet.play',
  tier: 'scenario',
  defaultStart: 'gauntlet',
  optIn: true,
  dependencies: ['skelly.deadvox', 'skelly.deadvox.scenario.gauntlet.start'],
  overrides: [{ pack: 'skelly.deadvox', entry: 'defaultStart' }],
});
