import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// `start-mod` takes a pack with exactly one start, so the survey office has a pack apart from the work sites street.
export default packManifest({
  id: 'skelly.deadvox.scenario.buildings.survey-office-look',
  tier: 'scenario',
  optIn: true,
  content: ['outfits', 'layouts', 'starts'],
  dependencies: dependencies(['skelly.deadvox.actors', 'skelly.deadvox.buildings', 'skelly.deadvox.work-sites']),
});
