import { bundledModIdsFromUrl, selectBundledMods } from '@skelly/engine/packs';
import { expect, it } from 'vitest';
import shoveLookLayouts from '../mods/skelly.deadvox.scenario.test-house.furniture-shove-look/layouts.json' with {
  type: 'json',
};
import shoveLookManifest from '../mods/skelly.deadvox.scenario.test-house.furniture-shove-look/pack/manifest.json' with {
  type: 'json',
};
import { productModIntake } from '../src/product/mods.ts';
import { withReusedBuilds } from './bundledContentReuse.ts';

// A bash strike is optional on an actor, so validate passes an actor that cannot bash; the look would then show a
// pen that never opens instead of the shove rule.
it('places only actors whose bash resolves to a body strike in the furniture shove look', () => {
  const query = new URLSearchParams({ 'start-mod': shoveLookManifest.id });
  const { content } = withReusedBuilds(() =>
    selectBundledMods(productModIntake, bundledModIdsFromUrl(query), [], {
      startMod: { form: 'id', id: shoveLookManifest.id },
    }),
  );
  expect(content.issues).toEqual([]);
  const { actors, meleeClasses } = content.registry;
  const types = [...new Set(shoveLookLayouts.layouts.flatMap((layout) => layout.actors.map(({ type }) => type)))];

  expect(types).not.toEqual([]);
  expect(types.filter((type) => !meleeClasses.get(actors.get(type)?.bashStrike ?? '')?.body)).toEqual([]);
});
