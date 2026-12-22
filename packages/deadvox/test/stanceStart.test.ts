import { bundledModIdsFromUrl, selectBundledMods } from '@skelly/engine/packs';
import { configFromUrl } from '@skelly/engine/session';
import { describe, expect, it } from 'vitest';
import movement from '../mods/skelly.deadvox.scenario.test-house.movement-look/pack/manifest.json' with {
  type: 'json',
};
import fast from '../mods/skelly.deadvox.scenario.test-house.stance-fast-look/pack/manifest.json' with { type: 'json' };
import normal from '../mods/skelly.deadvox.scenario.test-house.stance-look/pack/manifest.json' with { type: 'json' };
import crossing from '../mods/skelly.deadvox.scenario.water.crossing-look/pack/manifest.json' with { type: 'json' };
import lake from '../mods/skelly.deadvox.scenario.water.lake-look/pack/manifest.json' with { type: 'json' };
import metal from '../mods/skelly.deadvox.scenario.water.metal-load-look/pack/manifest.json' with { type: 'json' };
import pursuit from '../mods/skelly.deadvox.scenario.water.pursuit-look/pack/manifest.json' with { type: 'json' };
import wood from '../mods/skelly.deadvox.scenario.water.wood-load-look/pack/manifest.json' with { type: 'json' };
import { productModIntake } from '../src/product/mods.ts';
import { ragdollSweepViewer } from '../src/product/ragdoll.ts';
import { withReusedBuilds } from './bundledContentReuse.ts';
import { runSweeps } from './sweeps.ts';

describe('movement look links', () => {
  // Each selection rebuilds the product registry, so the water pack matrix stays in the manual sweep.
  it.each(runSweeps ? [lake, crossing, metal, wood, pursuit] : [normal, fast, movement])(
    'admits one selected start through $id and its dependency closure',
    ({ id }) => {
      const query = new URLSearchParams({ 'start-mod': id });
      const linked = withReusedBuilds(() =>
        selectBundledMods(productModIntake, bundledModIdsFromUrl(query), [], {
          startMod: { form: 'id', id },
        }),
      );
      expect(linked.issues).toEqual([]);
      const config = configFromUrl(query, { debug: true }, linked.content, ragdollSweepViewer);
      expect(config.startId).toBe(linked.content.startModStart);
      expect(linked.content.registry.starts.has(config.startId)).toBe(true);
    },
  );
});
